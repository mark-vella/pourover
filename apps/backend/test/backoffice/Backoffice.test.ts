import { safeHttpEffect } from "alchemy/Http";
import * as Array from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { assert, describe, it } from "@effect/vitest";

import { EmployeeEmail } from "@pourover/auth/BackofficeRpcs";

import { AccessAssertion } from "../../src/access/AccessAssertion.ts";
import { AuthForward } from "../../src/api/Forward.ts";
import { Backoffice } from "../../src/backoffice/Backoffice.ts";
import { BackofficeAuth } from "../../src/backoffice/BackofficeAuth.ts";
import { BackofficeRoutes } from "../../src/backoffice/BackofficeRoutes.ts";
import { withLogLines } from "../support/withLogLines.ts";

const origin = "https://backoffice.example.test";

const sentinel = "private-backoffice-defect-canary";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const owner = { userId: "owner", email: "owner@example.test" };

const employee = {
  userId: "employee",
  name: "Ada",
  // oxlint-disable-next-line effecttsgo/schema-sync -- the input is a literal in this module, decoded once into the fixture's normalized email.
  email: Schema.decodeSync(EmployeeEmail)("ada@example.test"),
  role: "client" as const,
  emailVerified: false as const,
  status: "created" as const,
};

type Fault = "none" | "verify" | "identity" | "create" | "forward";

type Operation = "me" | "create" | "auth";

const configuration = (url: string | undefined) => {
  const config = {
    ALCHEMY_PHASE: "runtime",
    BACKOFFICE_OWNER_EMAIL: owner.email,
    BACKOFFICE_ACCESS_ISSUER: "https://test.cloudflareaccess.com",
    BACKOFFICE_ACCESS_AUDIENCE: "aud",
  };

  return url === undefined ? config : { ...config, PUBLIC_BACKOFFICE_URL: url };
};

const requestFor = (operation: Operation) => {
  const paths = { auth: "/api/auth/get-session", me: "/api/backoffice/me", create: "/api/backoffice/employees" };

  return HttpServerRequest.fromWeb(
    new Request(`${origin}${paths[operation]}`, {
      method: operation === "create" ? "POST" : "GET",
      headers: { origin },
    }),
  );
};

const dependencies = (fault: Fault, calls: globalThis.Array<string>) => {
  const run = <A>(step: Exclude<Fault, "none">, value: A) =>
    Effect.suspend(() => {
      calls.push(step);

      return fault === step ? Effect.die(new Error(sentinel)) : Effect.succeed(value);
    });

  const response = new Response(null, {
    status: 302,
    headers: [
      ["location", `${origin}/done`],
      ["set-cookie", "session=one; Path=/; HttpOnly"],
      ["set-cookie", "csrf=two; Path=/"],
    ],
  });

  return Layer.mergeAll(
    Layer.succeed(AccessAssertion, { verify: () => run("verify", { subject: "access-owner", email: owner.email }) }),
    Layer.succeed(BackofficeAuth, {
      getIdentity: () => run("identity", owner),
      createEmployeeAccount: () => run("create", employee),
    }),
    Layer.succeed(AuthForward, { forward: () => run("forward", HttpServerResponse.raw(response, { status: 302 })) }),
  );
};

const live = (url: string | undefined, fault: Fault, calls: globalThis.Array<string>) =>
  Backoffice.layer.pipe(
    Layer.provide(dependencies(fault, calls)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(configuration(url)))),
    Layer.provideMerge(Layer.succeed(Cloudflare.Workers.WorkerEnvironment, {})),
  );

const invoke = (service: Backoffice["Service"], operation: Operation) => {
  const request = requestFor(operation);

  return Match.value(operation).pipe(
    Match.when("me", () => service.me({ request }).pipe(Effect.orDie, Effect.as(HttpServerResponse.empty()))),
    Match.when("create", () =>
      service.createEmployee({ request, input: employee }).pipe(Effect.orDie, Effect.as(HttpServerResponse.empty())),
    ),
    Match.when("auth", () => service.forwardAuth({ request })),
    Match.exhaustive,
  );
};

describe("Backoffice public failure boundaries", () => {
  const cases: ReadonlyArray<readonly [Operation, Fault]> = [
    ["me", "verify"],
    ["me", "identity"],
    ["create", "verify"],
    ["create", "identity"],
    ["create", "create"],
    ["auth", "verify"],
    ["auth", "forward"],
  ];

  for (const [operation, fault] of cases) {
    it.layer(live(origin, fault, []))((withServices) => {
      withServices.effect(`${operation} removes private ${fault} defects before the HTTP fallback logs them`, () =>
        Effect.gen(function* () {
          const service = yield* Backoffice;

          const { result, lines } = yield* withLogLines(
            invoke(service, operation).pipe(
              safeHttpEffect,
              Effect.provideService(HttpServerRequest.HttpServerRequest, requestFor(operation)),
            ),
          );

          const body = yield* Effect.promise(() => HttpServerResponse.toWeb(result).text());

          assert.strictEqual(result.status, 500);
          assert.strictEqual(body, "");
          assert.strictEqual(Function.pipe(lines, Array.join("\n"), String.includes(sentinel)), false);
          assert.strictEqual(
            Array.some(
              lines,
              (line) =>
                String.includes("Backoffice request failed")(line) &&
                String.includes(`operation=${operation === "create" ? "createEmployee" : operation}`)(line),
            ),
            true,
          );
        }),
      );
    });
  }

  it.layer(live(origin, "none", []))((withServices) => {
    withServices.effect("keeps the raw auth redirect and every cookie", () =>
      Effect.gen(function* () {
        const service = yield* Backoffice;
        const answer = yield* service.forwardAuth({ request: requestFor("auth") });
        const response = HttpServerResponse.toWeb(answer);

        assert.strictEqual(response.status, 302);
        assert.strictEqual(response.headers.get("location"), `${origin}/done`);
        assert.deepStrictEqual(response.headers.getSetCookie(), ["session=one; Path=/; HttpOnly", "csrf=two; Path=/"]);
      }),
    );
  });
});

describe("website URL configuration", () => {
  for (const url of [
    undefined,
    "not a url",
    "mailto:owner@example.test",
    "ftp://example.test",
    "file:///tmp/backoffice",
  ]) {
    const calls: globalThis.Array<string> = [];
    const routes = BackofficeRoutes.pipe(Layer.provide(live(url, "none", calls)));

    it.effect(`disables all gateway operations for ${url ?? "missing URL"} before authority work`, () =>
      Effect.gen(function* () {
        const handler = yield* HttpRouter.toHttpEffect(routes);

        const createBody = yield* encodeJson({ name: employee.name, email: employee.email }).pipe(Effect.orDie);

        const answers = yield* Effect.forEach(
          ["me", "create", "auth"] as const,
          (operation) => {
            const request =
              operation === "create"
                ? HttpServerRequest.fromWeb(
                    new Request(`${origin}/api/backoffice/employees`, {
                      method: "POST",
                      headers: { origin, "content-type": "application/json" },
                      body: createBody,
                    }),
                  )
                : requestFor(operation);

            return handler.pipe(
              Effect.provideService(HttpServerRequest.HttpServerRequest, request),
              Effect.provideService(Cloudflare.Workers.WorkerEnvironment, {}),
              Effect.flatMap((response) =>
                Effect.map(
                  Effect.promise(() => HttpServerResponse.toWeb(response).text()),
                  (body) => `${response.status} ${body}`,
                ),
              ),
            );
          },
          { concurrency: 1 },
        );

        assert.deepStrictEqual(answers, [
          '503 {"_tag":"BackofficeUnavailable"}',
          '503 {"_tag":"BackofficeUnavailable"}',
          "503 ",
        ]);
        assert.deepStrictEqual(calls, []);
      }),
    );
  }
});
