import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Logger from "effect/Logger";
import type * as Record from "effect/Record";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { expect, it } from "@effect/vitest";

import { MailRejected, MailUnavailable } from "@pourover/mail";

import { makeRedactingAuthLogger } from "../src/AuthLogger.ts";
import { makeAuthOptions } from "../src/AuthOptions.ts";

const email = "ada@example.com";

const passwordHash = "4f9d3c2b1a0e8f7d:6c5b4a3928170f6e5d4c3b2a19087f6e";

const sessionToken = "Xq3vT9pLm2Rk8sWz4yHb6nJc1fGd5aEu";

// oxlint-disable-next-line effecttsgo/extends-native-error -- imitates node-postgres's untagged DatabaseError, whose fields the redacting logger must hide
class DatabaseError extends Error {
  override readonly name = "error";

  readonly code = "23505";

  readonly detail = `Key (email)=(${email}) already exists.`;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- imitates Drizzle's untagged DrizzleQueryError, whose query and params the redacting logger must hide
class DrizzleQueryError extends Error {
  override readonly name = "DrizzleQueryError";

  constructor(query: string, params: ReadonlyArray<string>, cause: Error) {
    super(`Failed query: ${query}\nparams: ${Array.join(params, ",")}`, { cause });
  }
}

class SessionLookupFailed extends Schema.TaggedError<SessionLookupFailed, { readonly brand: unique symbol }>()(
  "SessionLookupFailed",
  {
    token: Schema.String,
  },
) {}

const failedInsert = new DrizzleQueryError(
  'insert into "user" ("email", "password") values ($1, $2)',
  [email, passwordHash],
  new DatabaseError(`duplicate key value violates unique constraint "user_email_unique" for ${email}`),
);

const noMail = {
  sendMagicLink: () => Promise.resolve(),
  sendVerificationEmail: () => Promise.resolve(),
  sendPasswordReset: () => Promise.resolve(),
};

const captureLogs = Effect.fnUntraced(function* () {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(Function.pipe(line, String.replace(/timestamp=\S+ /, ""), String.replace(/fiber=#\d+ /, "")));
  });

  const logger = yield* makeRedactingAuthLogger.pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
    Effect.provideService(References.MinimumLogLevel, "All"),
  );

  return { lines, logger };
});

const logLines = Effect.fnUntraced(function* (write: (logger: Effect.Success<typeof makeRedactingAuthLogger>) => void) {
  const { lines, logger } = yield* captureLogs();

  write(logger);

  return lines;
});

const signIn = Effect.fnUntraced(function* (input: {
  readonly headers: Record.ReadonlyRecord<string, string>;
  readonly callbackURL: string;
}) {
  const { lines, logger } = yield* captureLogs();

  const options = makeAuthOptions({
    mail: noMail,
    logger,
  });

  const auth = betterAuth({
    ...options,
    baseURL: "https://api.example.com",
    secret: "kP3vX9qL2mR8sW4yH7bN6jC1fG5dA0eUtZ",
    database: memoryAdapter({ user: [], account: [], session: [], verification: [] }),
    advanced: { ...options.advanced, disableOriginCheck: false },
  });

  const request = yield* HttpClientRequest.post("https://api.example.com/api/auth/sign-in/email").pipe(
    HttpClientRequest.setHeaders(input.headers),
    HttpClientRequest.bodyJsonUnsafe({ email, password: "correct-horse-battery", callbackURL: input.callbackURL }),
    HttpClientRequest.toWeb,
  );

  const response = yield* Effect.promise(() => auth.handler(request));

  return { status: response.status, lines };
});

const expectNoCredentials = (lines: ReadonlyArray<string>) => {
  const output = Array.join(lines, "\n");
  expect(output).not.toContain(email);
  expect(output).not.toContain(passwordHash);
  expect(output).not.toContain(sessionToken);
  expect(output).not.toContain("insert into");
};

it.effect("keeps a failed insert's email and password hash out of the log", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) => logger.log("error", "Failed to create user", failedInsert));

    expectNoCredentials(lines);
    expect(lines).toEqual([
      'level=ERROR message="Failed to create user" message=<redacted> error=DrizzleQueryError sqlState=23505',
    ]);
  }),
);

it.effect("summarizes an error passed as the message without printing it", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) => logger.log("error", failedInsert));

    expectNoCredentials(lines);
    expect(lines).toEqual(["level=ERROR message=<redacted> error=DrizzleQueryError sqlState=23505"]);
  }),
);

it.effect("names a pool timeout behind a failed query, whichever wait timed out", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) => {
      for (const message of [
        "timeout exceeded when trying to connect",
        "Connection terminated due to connection timeout",
      ]) {
        logger.log(
          "error",
          "INTERNAL_SERVER_ERROR",
          new DrizzleQueryError('select "id" from "user" where "email" = $1', [email], new Error(message)),
        );
      }
    });

    expectNoCredentials(lines);
    expect(lines).toEqual([
      "level=ERROR message=INTERNAL_SERVER_ERROR message=<redacted> error=DrizzleQueryError poolTimeout=checkout",
      "level=ERROR message=INTERNAL_SERVER_ERROR message=<redacted> error=DrizzleQueryError poolTimeout=connect",
    ]);
  }),
);

it.effect("names a tagged error by its tag and hides its fields", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) =>
      logger.log("error", "Failed to read session from database", SessionLookupFailed.make({ token: sessionToken })),
    );

    expectNoCredentials(lines);
    expect(lines).toEqual([
      'level=ERROR message="Failed to read session from database" message=<redacted> error=SessionLookupFailed',
    ]);
  }),
);

it.effect("adds a mail provider's failure code to a failed send", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) =>
      logger.log("error", "Failed to run background task:", MailRejected.make({ code: "E_SENDER_NOT_VERIFIED" })),
    );

    expect(lines).toEqual([
      'level=ERROR message="Failed to run background task:" message=<redacted> error=MailRejected mailCode=E_SENDER_NOT_VERIFIED',
    ]);
  }),
);

it.effect("leaves out a mail failure code that is not a provider code", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) =>
      logger.log("error", "Failed to run background task:", MailUnavailable.make({ code: email })),
    );

    expectNoCredentials(lines);
    expect(lines).toEqual([
      'level=ERROR message="Failed to run background task:" message=<redacted> error=MailUnavailable',
    ]);
  }),
);

it.effect("redacts plain values such as a session row", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) =>
      logger.log("error", "Failed to create session", { token: sessionToken, user: { email } }, sessionToken),
    );

    expectNoCredentials(lines);
    expect(lines).toEqual(['level=ERROR message="Failed to create session" message=<redacted> message=<redacted>']);
  }),
);

it.effect("maps each Better Auth level to the Effect log level", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) => {
      logger.log("debug", "Failed to create user");
      logger.log("info", "Failed to create user");
      logger.log("warn", "Failed to create user");
      logger.log("error", "Failed to create user");
    });

    expect(lines).toEqual([
      'level=DEBUG message="Failed to create user"',
      'level=INFO message="Failed to create user"',
      'level=WARN message="Failed to create user"',
      'level=ERROR message="Failed to create user"',
    ]);
  }),
);

it.effect("redacts the whole of a message it does not recognise", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) =>
      logger.log("error", `Unexpected sign-in failure for ${email} with token ${sessionToken}`),
    );

    expectNoCredentials(lines);
    expect(lines).toEqual(["level=ERROR message=<redacted>"]);
  }),
);

it.effect("keeps the diagnostic but hides a rejected callback URL", () =>
  Effect.gen(function* () {
    const { status, lines } = yield* signIn({
      headers: { origin: "https://api.example.com" },
      callbackURL: `https://old-host.example/finish?email=${email}&token=${sessionToken}`,
    });

    expect(status).toBe(403);
    expectNoCredentials(lines);
    expect(lines).toEqual(['level=ERROR message="Invalid callbackURL" message=<redacted>']);
  }),
);

it.effect("keeps the diagnostic but hides a rejected origin", () =>
  Effect.gen(function* () {
    const { status, lines } = yield* signIn({
      headers: { origin: `https://old-host.example/${email}/${sessionToken}`, cookie: "theme=dark" },
      callbackURL: "/",
    });

    expect(status).toBe(403);
    expectNoCredentials(lines);
    expect(lines).toEqual(['level=ERROR message="Invalid origin" message=<redacted>']);
  }),
);

it.effect("keeps the schema-validation fallback visible", () =>
  Effect.gen(function* () {
    const lines = yield* logLines((logger) =>
      logger.log("error", "Could not validate the database schema. Check your database connection."),
    );

    expect(lines).toEqual([
      'level=ERROR message="Could not validate the database schema. Check your database connection."',
    ]);
  }),
);

it.effect("keeps a startup schema mismatch's heading but hides its tables", () =>
  Effect.gen(function* () {
    const { lines, logger } = yield* captureLogs();

    const auth = betterAuth({
      ...makeAuthOptions({ mail: noMail, logger }),
      baseURL: "https://api.example.com",
      secret: "kP3vX9qL2mR8sW4yH7bN6jC1fG5dA0eUtZ",
      database: drizzleAdapter({}, { provider: "pg", schema: {} }),
    });

    const context = yield* Effect.promise(() => auth.$context);
    yield* Effect.promise(() => Promise.resolve(context.checkSchema?.()).catch(() => {}));

    expect(lines).toEqual(['level=ERROR message="Drizzle schema mismatch" message=<redacted>']);
  }),
);
