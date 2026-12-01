import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { BackofficeApi } from "@pourover/auth/BackofficeApi";
import {
  BackofficeForbidden,
  type BackofficeIdentity,
  type BackofficeUnauthorized,
  BackofficeUnavailable,
  type EmployeeAccount,
  type EmployeeAlreadyExists,
  EmployeeCreationUnavailable,
  EmployeeEmail,
  EmployeeInputInvalid,
  EmployeeName,
} from "@pourover/auth/BackofficeRpcs";

type EmployeeDraft = { readonly name: string; readonly email: string };

type Admission = BackofficeUnauthorized | BackofficeForbidden;

export type BackofficeSessionService = {
  readonly identity: Effect.Effect<BackofficeIdentity, Admission | BackofficeUnavailable>;
  readonly createEmployee: (
    draft: EmployeeDraft,
  ) => Effect.Effect<
    EmployeeAccount,
    Admission | EmployeeAlreadyExists | EmployeeInputInvalid | EmployeeCreationUnavailable
  >;
  readonly sendMagicLink: (input: {
    readonly email: string;
  }) => Effect.Effect<void, BackofficeForbidden | BackofficeUnavailable>;
  readonly signOut: Effect.Effect<void, BackofficeUnavailable>;
};

const AUTH_BASE_PATH = "/api/auth";

const CALL_DEADLINE = Duration.seconds(20);

const EmployeeInput = Schema.Struct({ name: EmployeeName, email: EmployeeEmail });

const decodeDraft = Schema.decodeUnknownEffect(EmployeeInput);

const withinDeadline =
  <E2>(onTimeout: () => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.timeoutOrElse(effect, { duration: CALL_DEADLINE, orElse: () => Effect.fail(onTimeout()) });

export class BackofficeSession extends Context.Service<BackofficeSession, BackofficeSessionService>()(
  "@pourover/www-backoffice/service/BackofficeSession",
  {
    make: Effect.fnUntraced(function* (origin: string) {
      const http = yield* HttpClient.HttpClient;
      const client = yield* HttpApiClient.make(BackofficeApi, { baseUrl: origin });

      const postAuth = (path: string, body: Readonly<Record<string, string>>) =>
        http
          .execute(
            HttpClientRequest.post(`${origin}${AUTH_BASE_PATH}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
          )
          .pipe(Effect.map(({ status }) => status));

      const ownIdentity = client.backoffice.me().pipe(
        Effect.mapError((error) =>
          Match.value(error).pipe(
            Match.tags({ BackofficeUnauthorized: Function.identity, BackofficeForbidden: Function.identity }),
            Match.orElse(() => BackofficeUnavailable.make({})),
          ),
        ),
        withinDeadline(() => BackofficeUnavailable.make({})),
      );

      const createEmployee = Effect.fn("BackofficeSession.createEmployee")(function* (draft: EmployeeDraft) {
        const payload = yield* decodeDraft({ name: String.trim(draft.name), email: draft.email }).pipe(
          Effect.mapError(() => EmployeeInputInvalid.make({})),
        );

        return yield* client.backoffice.createEmployee({ payload }).pipe(
          Effect.mapError((error) =>
            Match.value(error).pipe(
              Match.tags({
                BackofficeUnauthorized: Function.identity,
                BackofficeForbidden: Function.identity,
                EmployeeAlreadyExists: Function.identity,
                EmployeeInputInvalid: Function.identity,
                HttpClientError: ({ response }) =>
                  response?.status === 400 ? EmployeeInputInvalid.make({}) : EmployeeCreationUnavailable.make({}),
              }),
              Match.orElse(() => EmployeeCreationUnavailable.make({})),
            ),
          ),
          withinDeadline(() => EmployeeCreationUnavailable.make({})),
        );
      });

      const sendMagicLink = Effect.fn("BackofficeSession.sendMagicLink")(
        function* ({ email }: { readonly email: string }) {
          const status = yield* postAuth("/sign-in/magic-link", { email, callbackURL: `${origin}/` }).pipe(
            Effect.mapError(() => BackofficeUnavailable.make({})),
          );

          if (status === 401 || status === 403) {
            return yield* BackofficeForbidden.make({});
          }

          return yield* status === 200 ? Effect.void : Effect.fail(BackofficeUnavailable.make({}));
        },
        withinDeadline(() => BackofficeUnavailable.make({})),
      );

      const signOut = postAuth("/sign-out", {}).pipe(
        Effect.mapError(() => BackofficeUnavailable.make({})),
        Effect.flatMap((status) => (status === 200 ? Effect.void : Effect.fail(BackofficeUnavailable.make({})))),
        withinDeadline(() => BackofficeUnavailable.make({})),
      );

      return { identity: ownIdentity, createEmployee, sendMagicLink, signOut };
    }),
  },
) {
  static readonly layerAt = (origin: string) => Layer.effect(this, this.make(origin));
}
