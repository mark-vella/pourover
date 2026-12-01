import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type * as Cloudflare from "@alchemy.run/cloudflare";

import {
  BackofficeForbidden,
  type BackofficeIdentity,
  BackofficeUnauthorized,
  BackofficeUnavailable,
  type EmployeeAccount,
  type EmployeeAlreadyExists,
  type EmployeeCreationUnavailable,
  type EmployeeEmail,
  type EmployeeInputInvalid,
  normalizeEmail,
} from "@pourover/auth/BackofficeRpcs";

import { AccessAssertion } from "../access/AccessAssertion.ts";
import { type BackofficeAccess, readBackofficeAccess, readBackofficeUrl } from "../access/BackofficeAccess.ts";
import { AuthForward } from "../api/Forward.ts";
import { BackofficeAuth } from "./BackofficeAuth.ts";
import type { BackofficeCredentials } from "./BackofficeCredentials.ts";

type BackofficeRefusal = BackofficeUnauthorized | BackofficeForbidden | BackofficeUnavailable;

type EmployeeInput = { readonly name: string; readonly email: typeof EmployeeEmail.Type };

type RequestInput = { readonly request: HttpServerRequest.HttpServerRequest };

export type BackofficeService = {
  readonly me: (input: RequestInput) => Effect.Effect<BackofficeIdentity, BackofficeRefusal>;
  readonly createEmployee: (input: {
    readonly request: HttpServerRequest.HttpServerRequest;
    readonly input: EmployeeInput;
  }) => Effect.Effect<
    EmployeeAccount,
    BackofficeRefusal | EmployeeAlreadyExists | EmployeeInputInvalid | EmployeeCreationUnavailable
  >;
  readonly forwardAuth: (
    input: RequestInput,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, Cloudflare.Workers.WorkerEnvironment>;
};

type GatewayAccess = BackofficeAccess & { readonly origin: string };

type Operation = "me" | "createEmployee" | "auth";

type Refusal = "unconfigured" | "origin" | "assertion" | "keys" | "owner";

class BackofficeGatewayDefect extends Schema.TaggedError<BackofficeGatewayDefect, { readonly brand: unique symbol }>()(
  "BackofficeGatewayDefect",
  {},
) {}

const withoutDefectDetail = (operation: Operation) =>
  Effect.catchDefect(() =>
    Effect.logError("Backoffice request failed").pipe(
      Effect.annotateLogs({ operation }),
      Effect.andThen(Effect.die(BackofficeGatewayDefect.make({}))),
    ),
  );

const refuse = Effect.fnUntraced(function* <E>(operation: Operation, reason: Refusal, error: E) {
  yield* Effect.annotateCurrentSpan({ "backoffice.operation": operation, "backoffice.refusal": reason });
  yield* Effect.logWarning("Backoffice gateway refused").pipe(Effect.annotateLogs({ operation, reason }));

  return yield* Effect.fail(error);
});

const readGatewayAccess = Effect.gen(function* () {
  const access = yield* readBackofficeAccess;

  if (Option.isNone(access)) {
    return Option.none<GatewayAccess>();
  }

  const url = yield* readBackofficeUrl;

  if (Option.isNone(url)) {
    yield* Effect.logWarning("Backoffice URL unconfigured");
  }

  return Option.map(url, ({ origin }): GatewayAccess => ({ ...access.value, origin }));
});

const header = (request: HttpServerRequest.HttpServerRequest, name: string) =>
  Option.getOrElse(Headers.get(request.headers, name), () => "");

const credentialsOf = (request: HttpServerRequest.HttpServerRequest): BackofficeCredentials => ({
  accessAssertion: Redacted.make(header(request, "cf-access-jwt-assertion")),
  cookie: Redacted.make(header(request, "cookie")),
});

const isSafeMethod = (method: string) => method === "GET" || method === "HEAD";

export class Backoffice extends Context.Service<Backoffice, BackofficeService>()(
  "@pourover/backend/backoffice/Backoffice",
  {
    make: Effect.gen(function* () {
      const verifier = yield* AccessAssertion;
      const auth = yield* BackofficeAuth;
      const { forward } = yield* AuthForward;
      const gatewayAccess = yield* readGatewayAccess;

      const admitSigned = Effect.fnUntraced(function* (
        operation: Operation,
        request: HttpServerRequest.HttpServerRequest,
      ) {
        if (Option.isNone(gatewayAccess)) {
          return yield* refuse(operation, "unconfigured", BackofficeUnavailable.make({}));
        }

        const { ownerEmail, application, origin } = gatewayAccess.value;

        if (!isSafeMethod(request.method) && header(request, "origin") !== origin) {
          return yield* refuse(operation, "origin", BackofficeForbidden.make({}));
        }

        const credentials = credentialsOf(request);

        const signed = yield* verifier.verify({ application, assertion: credentials.accessAssertion }).pipe(
          Effect.catchTags({
            AccessAssertionInvalid: () => refuse(operation, "assertion", BackofficeUnauthorized.make({})),
            AccessKeysUnavailable: () => refuse(operation, "keys", BackofficeUnavailable.make({})),
          }),
        );

        if (signed.email !== ownerEmail) {
          return yield* refuse(operation, "owner", BackofficeForbidden.make({}));
        }

        return { ownerEmail, credentials };
      });

      const admitOwner = Effect.fnUntraced(function* (
        operation: Operation,
        request: HttpServerRequest.HttpServerRequest,
      ) {
        const { ownerEmail, credentials } = yield* admitSigned(operation, request);
        const identity = yield* auth.getIdentity(credentials);

        if (normalizeEmail(identity.email) !== ownerEmail) {
          return yield* refuse(operation, "owner", BackofficeForbidden.make({}));
        }

        return { identity, credentials };
      });

      const me = Effect.fn("Backoffice.me")(function* ({ request }: RequestInput) {
        const { identity } = yield* admitOwner("me", request);

        return identity;
      }, withoutDefectDetail("me"));

      const createEmployee = Effect.fn("Backoffice.createEmployee")(function* ({
        request,
        input: { name, email },
      }: {
        readonly request: HttpServerRequest.HttpServerRequest;
        readonly input: EmployeeInput;
      }) {
        const { credentials } = yield* admitOwner("createEmployee", request);

        return yield* auth.createEmployeeAccount({ ...credentials, name, email });
      }, withoutDefectDetail("createEmployee"));

      const forwardAuth = Effect.fn("Backoffice.forwardAuth")(
        function* ({ request }: RequestInput) {
          yield* admitSigned("auth", request);

          return yield* forward({ request });
        },
        Effect.catchTags({
          BackofficeUnauthorized: () => Effect.succeed(HttpServerResponse.empty({ status: 401 })),
          BackofficeForbidden: () => Effect.succeed(HttpServerResponse.empty({ status: 403 })),
          BackofficeUnavailable: () => Effect.succeed(HttpServerResponse.empty({ status: 503 })),
        }),
        withoutDefectDetail("auth"),
      );

      return { me, createEmployee, forwardAuth };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
