import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";

import { readAccountWriteKey } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { type OnboardingUpdate, serveAuthRpcs } from "@pourover/backend/auth/Session";

const sessionUserId = (headers: Headers) =>
  Option.fromNullishOr(/(?:^|;\s*)session=([^;]+)/u.exec(headers.get("cookie") ?? "")?.[1]);

// workerd runs this Worker in one isolate locally, so this records every account write it receives.
const writes: Array<string> = [];

const noUsers = {
  $context: Promise.resolve({
    adapter: {
      update: (query: OnboardingUpdate) => {
        writes.push(query.where[0].value);

        return Promise.resolve(null);
      },
      findMany: () => Promise.reject(new Error("the account-resolution stub serves no deletion")),
      deleteMany: () => Promise.reject(new Error("the account-resolution stub serves no deletion")),
    },
    internalAdapter: { findUserById: () => Promise.resolve(null), findUserByEmail: () => Promise.resolve(null) },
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
              Option.match(sessionUserId(headers), {
                onNone: () => null,
                onSome: (id) => ({
                  user: { id, role: "client", status: "created" },
                  session: { createdAt: DateTime.toDate(now) },
                }),
              }),
            ),
        },
        auth: Effect.succeed(noUsers),
      },
      accountWriteKey,
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { pathname } = new URL(request.url, "http://localhost");

        if (pathname === "/api/auth/account-writes") {
          return yield* HttpServerResponse.json(writes);
        }

        return HttpServerResponse.empty({ status: 404 });
      }),
      call,
    };
  }),
);
