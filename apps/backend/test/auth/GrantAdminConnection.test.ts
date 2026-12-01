import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { expect, it } from "@effect/vitest";

import { GrantAdminConnection } from "../../src/auth/GrantAdminConnection.ts";
import { GrantSqlFailed, withConnected } from "../../src/auth/GrantSql.ts";

const adminPassword = "synthetic-admin-password";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const target = { organization: "synthetic-org", database: "synthetic-db", branch: "main" };

const createdRole = {
  id: "admin-1",
  name: "grant-admin",
  access_host_url: "admin.grants.invalid",
  private_access_host_url: "",
  private_connection_service_name: "",
  username: "admin_1.synthetic",
  base_username: "admin_1",
  password: adminPassword,
  database_name: "postgres",
  created_at: "2026-11-02T00:00:00.000Z",
  updated_at: "2026-11-02T00:00:00.000Z",
  deleted_at: null,
  expires_at: "2026-11-02T00:10:00.000Z",
  dropped_at: null,
  disabled_at: null,
  drop_failed: null,
  ready: true,
  expired: false,
  default: false,
  ttl: 600,
  inherited_roles: ["postgres"],
  with_replication: false,
  branch: {
    id: "branch-1",
    name: "main",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    deleted_at: null,
  },
  actor: { id: "actor-1", display_name: "synthetic", avatar_url: "https://avatar.invalid/a.png" },
  query_safety_settings: { require_where_on_delete: "off", require_where_on_update: "off" },
};

type Answers = { readonly create: () => Response; readonly delete: () => Response };

const created = () => Response.json(createdRole, { status: 201 });

const deleted = () => new Response(null, { status: 204 });

const forbidden = () => Response.json({ code: "forbidden", message: "Forbidden" }, { status: 403 });

const notFound = () => Response.json({ code: "not_found", message: "Not Found" }, { status: 404 });

const adminOver = Effect.fnUntraced(function* (
  answers: Answers,
  layer: typeof GrantAdminConnection.planetscale = GrantAdminConnection.planetscale,
) {
  const requests: globalThis.Array<string> = [];

  const transport = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const path = String.replace(
        "/v1/organizations/synthetic-org/databases/synthetic-db/branches/main",
        "",
      )(url.pathname);

      requests.push(`${request.method} ${path}`);

      const answer = Match.value(request.method).pipe(
        Match.when("POST", answers.create),
        Match.when("DELETE", answers.delete),
        Match.orElse(notFound),
      );

      return HttpClientResponse.fromWeb(request, answer);
    }),
  );

  const context = yield* Layer.build(
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, transport),
          Layer.succeed(
            Credentials,
            Effect.succeed({
              type: "oauth" as const,
              accessToken: Redacted.make("synthetic-token"),
              organization: "synthetic-org",
              apiBaseUrl: "https://api.planetscale.invalid/v1",
            }),
          ),
        ),
      ),
    ),
  );

  const admin = yield* GrantAdminConnection.pipe(Effect.provideContext(context));

  return { admin, requests };
});

const failuresOf = <A, E>(exit: Exit.Exit<A, E>): ReadonlyArray<E> =>
  Exit.isFailure(exit)
    ? Array.flatMap(exit.cause.reasons, (reason) => (Cause.isFailReason(reason) ? [reason.error] : []))
    : [];

it.effect("a failed administrator session and an unconfirmed deletion both reach the caller", () =>
  Effect.gen(function* () {
    const { admin, requests } = yield* adminOver({ create: created, delete: forbidden });

    const exit = yield* Effect.exit(admin.withAdmin({ target, use: () => Effect.succeed("unreached") }));
    const failures = failuresOf(exit);

    expect(Array.map(failures, (failure) => failure._tag)).toEqual([
      "AuthRuntimeGrants.SqlFailed",
      "AuthRuntimeGrants.CleanupFailed",
    ]);
    expect(failures[1]).toMatchObject({
      adminId: "admin-1",
      expiresAt: "2026-11-02T00:10:00.000Z",
      observation: "deleteRole:Forbidden",
    });
    expect(failures[0]).toMatchObject({ step: "grant administrator", phase: "connect", sqlstate: null });

    const encoded = yield* encodeJson(failures).pipe(Effect.orDie);

    expect(encoded).not.toContain(adminPassword);
    expect(encoded).not.toContain("admin.grants.invalid");
    expect(requests).toEqual(["POST /roles", "DELETE /roles/admin-1"]);
  }),
);

it.effect("a failed administrator session whose deletion the API confirms fails with the session's own error", () =>
  Effect.gen(function* () {
    const { admin, requests } = yield* adminOver({ create: created, delete: deleted });

    const exit = yield* Effect.exit(admin.withAdmin({ target, use: () => Effect.succeed("unreached") }));

    expect(Array.map(failuresOf(exit), (failure) => failure._tag)).toEqual(["AuthRuntimeGrants.SqlFailed"]);
    expect(requests).toEqual(["POST /roles", "DELETE /roles/admin-1", "GET /roles/admin-1"]);
  }),
);

it.effect("an administrator PlanetScale refuses to create leaves nothing to delete", () =>
  Effect.gen(function* () {
    const { admin, requests } = yield* adminOver({ create: forbidden, delete: deleted });

    const exit = yield* Effect.exit(admin.withAdmin({ target, use: () => Effect.succeed("unreached") }));

    const failures = failuresOf(exit);

    expect(Array.map(failures, (failure) => failure._tag)).toEqual(["AuthRuntimeGrants.AdminFailed"]);
    expect(failures[0]).toMatchObject({ operation: "createRole", tag: "Forbidden" });
    expect(requests).toEqual(["POST /roles"]);
  }),
);

const held = () => {
  let settle = { resolve: () => {}, reject: (_error: Error) => {} };

  // oxlint-disable-next-line effecttsgo/new-promise -- the fake pg client's connect and end must return a Promise, which each test settles by hand
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve: () => resolve(), reject };
  });

  // Rejecting before the client returns this promise is not an unhandled rejection.
  promise.catch(() => undefined);

  return { promise, resolve: () => settle.resolve(), reject: (error: Error) => settle.reject(error) };
};

const heldClient = () => {
  const events: globalThis.Array<string> = [];
  const connecting = held();
  const ending = held();

  const client = {
    connect: () => {
      events.push("connect");

      return connecting.promise;
    },
    end: () => {
      events.push("end");

      return ending.promise;
    },
  };

  return { client, events, connecting, ending };
};

const overHeld = (client: ReturnType<typeof heldClient>["client"]) =>
  GrantAdminConnection.planetscaleWith((step) =>
    withConnected(
      step,
      () => client,
      () => Effect.die("a session that did not connect reached use"),
    ),
  );

const settled = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void));
}).pipe(Effect.repeat({ times: 3 }));

it.effect(
  "an administrator whose session is interrupted while connecting is deleted only after its client closes",
  () =>
    Effect.gen(function* () {
      const { client, events, ending } = heldClient();
      const { admin, requests } = yield* adminOver({ create: created, delete: deleted }, overHeld(client));

      const running = yield* Effect.forkChild(admin.withAdmin({ target, use: () => Effect.succeed("unreached") }));

      yield* settled;

      const interrupting = yield* running.pipe(Fiber.interrupt, Effect.forkChild);

      yield* settled;

      const whileClosing = { requests: [...requests], ended: running.pollUnsafe() !== undefined };

      ending.resolve();
      yield* Fiber.join(interrupting);

      expect(whileClosing).toEqual({ requests: ["POST /roles"], ended: false });
      expect(requests).toEqual(["POST /roles", "DELETE /roles/admin-1", "GET /roles/admin-1"]);
      expect(events).toEqual(["connect", "end"]);
    }),
);

it.effect("an administrator client that never closes fails at its deadline, then the administrator is deleted", () =>
  Effect.gen(function* () {
    const { client, connecting } = heldClient();
    const { admin, requests } = yield* adminOver({ create: created, delete: deleted }, overHeld(client));

    connecting.reject(new Error("refused"));

    const running = yield* Effect.forkChild(admin.withAdmin({ target, use: () => Effect.succeed("unreached") }));

    yield* settled;

    const beforeDeadline = [...requests];

    yield* TestClock.adjust("25 seconds");
    yield* settled;

    const failures = failuresOf(running.pollUnsafe() ?? Exit.succeed("still running"));

    expect(beforeDeadline).toEqual(["POST /roles"]);
    expect(failures).toEqual([
      GrantSqlFailed.make({ step: "grant administrator", phase: "connect", sqlstate: null, errorClass: "Error" }),
      GrantSqlFailed.make({ step: "grant administrator", phase: "close", sqlstate: null, errorClass: "Deadline" }),
    ]);
    expect(requests).toEqual(["POST /roles", "DELETE /roles/admin-1", "GET /roles/admin-1"]);
  }),
);

it.effect("administrator operations are traced by name, with no credential, password or host in any span", () => {
  const spans: globalThis.Array<Tracer.NativeSpan> = [];

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);

      spans.push(span);

      return span;
    },
  });

  return Effect.gen(function* () {
    const { client, connecting, ending } = heldClient();
    const { admin } = yield* adminOver({ create: created, delete: deleted }, overHeld(client));

    connecting.reject(new Error("refused"));
    ending.resolve();

    const used = yield* Effect.exit(admin.withAdmin({ target, use: () => Effect.succeed("unreached") }));
    const principal = yield* Effect.exit(admin.principalOf({ target, roleId: "role-1" }));

    expect(Array.map(failuresOf(used), (failure) => failure._tag)).toEqual(["AuthRuntimeGrants.SqlFailed"]);
    expect(Array.map(failuresOf(principal), (failure) => failure._tag)).toEqual(["AuthRuntimeGrants.TargetMissing"]);
    expect(
      Array.flatMap(spans, (span) => (String.startsWith("GrantAdminConnection.")(span.name) ? [span.name] : [])),
    ).toEqual([
      "GrantAdminConnection.withAdmin",
      "GrantAdminConnection.createRole",
      "GrantAdminConnection.deleteRole",
      "GrantAdminConnection.awaitAbsent",
      "GrantAdminConnection.observeAbsence",
      "GrantAdminConnection.principalOf",
      "GrantAdminConnection.getRole",
    ]);

    const recorded = yield* encodeJson(
      Array.map(spans, (span) => ({ name: span.name, attributes: Record.fromEntries(span.attributes) })),
    ).pipe(Effect.orDie);

    expect(recorded).not.toContain(adminPassword);
    expect(recorded).not.toContain("synthetic-token");
    expect(recorded).not.toContain("admin.grants.invalid");
  }).pipe(Effect.withTracer(tracer));
});
