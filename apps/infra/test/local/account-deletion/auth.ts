import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { readAccountWriteKey } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { type AuthUserDeletion, type MagicLinkDeletion, serveAuthRpcs } from "@pourover/backend/auth/Session";

const sessionUserId = (headers: Headers) =>
  Option.fromNullishOr(/(?:^|;\s*)session=([^;]+)/u.exec(headers.get("cookie") ?? "")?.[1]);

// workerd runs this Worker in one isolate locally, so these record every auth user deletion it receives.
const deletions: Record<string, number> = {};

const deleted = new Set<string>();

const decodeDeletion = Schema.decodeUnknownOption(Schema.Struct({ userId: Schema.String }));

const users = {
  $context: Promise.resolve({
    adapter: {
      update: () => Promise.reject(new Error("the deletion stub marks no account onboarded")),
      findMany: () => Promise.resolve([]),
      deleteMany: (query: AuthUserDeletion | MagicLinkDeletion) => {
        if (query.model !== "user") {
          return Promise.reject(new Error("the deletion stub holds no magic links"));
        }

        const [{ value: userId }] = query.where;
        const existed = !deleted.has(userId);

        deleted.add(userId);

        return Promise.resolve(existed ? 1 : 0);
      },
    },
    internalAdapter: {
      findUserById: (id: string) =>
        Promise.resolve(deleted.has(id) ? null : { id, email: `${id}@example.test`, role: "client" }),
      findUserByEmail: () => Promise.resolve(null),
    },
  }),
};

export default AuthWorker.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const accountWriteKey = yield* readAccountWriteKey;

    const call = yield* serveAuthRpcs(
      {
        api: {
          getSession: ({ headers }) =>
            Effect.map(DateTime.now, (now) =>
              Option.match(
                Option.filter(sessionUserId(headers), (id) => !deleted.has(id)),
                {
                  onNone: () => null,
                  onSome: (id) => ({
                    user: { id, role: "client", status: "created" },
                    session: { createdAt: DateTime.toDate(now) },
                  }),
                },
              ),
            ),
        },
        auth: Effect.succeed(users),
      },
      accountWriteKey,
    );

    const counted: typeof call = (request) =>
      Effect.sync(() => {
        const deletion = request.tag === "DeleteAuthUser" ? decodeDeletion(request.payload) : Option.none();

        if (Option.isSome(deletion)) {
          const { userId } = deletion.value;

          deletions[userId] = (deletions[userId] ?? 0) + 1;
        }
      }).pipe(Effect.andThen(call(request)));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { pathname } = new URL(request.url, "http://localhost");
        const [, , , route, userId = ""] = String.split(pathname, "/");

        if (route === "user-deletions") {
          return yield* HttpServerResponse.json(deletions[userId] ?? 0);
        }

        return HttpServerResponse.empty({ status: 404 });
      }),
      call: counted,
    };
  }),
);
