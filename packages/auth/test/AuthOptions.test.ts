import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as String from "effect/String";

import { expect, it } from "@effect/vitest";

import { makeRedactingAuthLogger } from "../src/AuthLogger.ts";
import { ResetLinkWithoutOrigin, makeAuthOptions } from "../src/AuthOptions.ts";

const createdAt = DateTime.toDate(DateTime.makeUnsafe("2026-11-01T00:00:00Z"));

const user = {
  id: "user-1",
  email: "ada@example.com",
  emailVerified: true,
  name: "Ada",
  createdAt,
  updatedAt: createdAt,
};

const resetMailer = Effect.gen(function* () {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(Function.pipe(line, String.replace(/timestamp=\S+ /, ""), String.replace(/fiber=#\d+ /, "")));
  });

  const logger = yield* makeRedactingAuthLogger.pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
    Effect.provideService(References.MinimumLogLevel, "All"),
  );

  const mailed = yield* Queue.unbounded<string>();

  const { emailAndPassword } = makeAuthOptions({
    mail: {
      sendMagicLink: () => Promise.resolve(),
      sendVerificationEmail: () => Promise.resolve(),
      sendPasswordReset: ({ url }) => Promise.resolve(void Queue.offerUnsafe(mailed, url)),
    },
    logger,
  });

  const send = (url: string, token: string) =>
    Effect.exit(Effect.promise(() => emailAndPassword.sendResetPassword({ user, url, token })));

  // How Better Auth logs a rejected send (`better-auth/dist/context/create-context.mjs:220-222` at 1.7.10).
  const logFailedSend = (failure: Error) => logger.log("error", "Failed to run background task:", failure);

  return { send, mailed: Queue.clear(mailed), logFailedSend, lines };
});

it.effect("a reset link mails the app's page on the origin of Better Auth's link, with the token in its query", () =>
  Effect.gen(function* () {
    const { send, mailed } = yield* resetMailer;

    const sent = yield* send("https://app.example/api/auth/reset-password/a/b?callbackURL=%2F", "a/b");
    const urls = yield* mailed;

    expect({ sent: Exit.isSuccess(sent), urls }).toStrictEqual({
      sent: true,
      urls: ["https://app.example/reset-password?token=a%2Fb"],
    });
  }),
);

it.effect("a reset link with no origin fails the send with a named error and mails nothing", () =>
  Effect.gen(function* () {
    const { send, mailed, logFailedSend, lines } = yield* resetMailer;

    const sent = yield* send("reset-password/a", "a");
    const urls = yield* mailed;
    const failure = Function.pipe(Exit.findDefect(sent), Result.getSuccess, Option.filter(Predicate.isError));

    if (Option.isSome(failure)) {
      logFailedSend(failure.value);
    }

    expect({ failure, urls, lines }).toStrictEqual({
      failure: Option.some(ResetLinkWithoutOrigin.make({})),
      urls: [],
      lines: ['level=ERROR message="Failed to run background task:" message=<redacted> error=ResetLinkWithoutOrigin'],
    });
  }),
);
