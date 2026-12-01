import type { BetterAuthOptions } from "better-auth";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import type * as LogLevel from "effect/LogLevel";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { schemaMismatchHeadings, staticMessages, valuePrefixes } from "./BetterAuthMessages.ts";
import type { SchemaMismatchHeading, StaticMessage, ValuePrefix } from "./BetterAuthMessages.ts";

export type AuthLogger = NonNullable<BetterAuthOptions["logger"]>;

type AuthLogLevel = Parameters<NonNullable<AuthLogger["log"]>>[0];

const severity = {
  debug: "Debug",
  info: "Info",
  warn: "Warn",
  error: "Error",
} as const satisfies Record.ReadonlyRecord<AuthLogLevel, LogLevel.Severity>;

const ErrorClass = Schema.String.check(Schema.isPattern(/^[A-Za-z_$][\w$.]{0,63}$/));

const SqlState = Schema.String.check(Schema.isPattern(/^[0-9A-Z]{5}$/));

const decodeError = Schema.decodeUnknownOption(Schema.ErrorInstance());

const decodeErrorClass = Schema.decodeUnknownOption(ErrorClass);

const tagOf = (error: Error): Option.Option<string> =>
  Predicate.hasProperty(error, "_tag") ? decodeErrorClass(error._tag) : Option.none();

const decodeName = Schema.decodeUnknownOption(Schema.Struct({ name: ErrorClass }));

const decodeSqlState = Schema.decodeUnknownOption(Schema.Struct({ code: SqlState }));

// Provider failure codes such as Cloudflare Email's `E_SENDER_NOT_VERIFIED`; the pattern admits no address or token.
const MailCode = Schema.String.check(Schema.isPattern(/^E_[A-Z_]{1,64}$/));

const decodeMailCode = Schema.decodeUnknownOption(Schema.Struct({ code: MailCode }));

const decodeCause = Schema.decodeUnknownOption(Schema.Struct({ cause: Schema.ErrorInstance() }));

const errorClassOf = (error: Error) =>
  Option.orElse(tagOf(error), () => Option.map(decodeName(error), ({ name }) => name));

const sqlStateOf = (error: Error, depth: number): Option.Option<string> =>
  Option.orElse(
    Option.map(decodeSqlState(error), ({ code }) => code),
    () =>
      depth === 0 ? Option.none() : Option.flatMap(decodeCause(error), ({ cause }) => sqlStateOf(cause, depth - 1)),
  );

// pg-pool's two connection timeouts, static texts that carry no value (`pg-pool/index.js:224`, `:276` at 3.14.0): the
// wait for a busy client, as a query that skipped a transaction holding the only one waits, and a new connection.
const poolTimeouts = {
  "timeout exceeded when trying to connect": "checkout",
  "Connection terminated due to connection timeout": "connect",
} as const;

const decodePoolTimeout = Schema.decodeUnknownOption(
  Schema.Struct({
    message: Schema.Literals([
      "timeout exceeded when trying to connect",
      "Connection terminated due to connection timeout",
    ]),
  }),
);

const poolTimeoutOf = (error: Error, depth: number): Option.Option<string> =>
  Option.orElse(
    Option.map(decodePoolTimeout(error), ({ message }) => poolTimeouts[message]),
    () =>
      depth === 0 ? Option.none() : Option.flatMap(decodeCause(error), ({ cause }) => poolTimeoutOf(cause, depth - 1)),
  );

const errorSummary = (values: ReadonlyArray<Redacted.Redacted<unknown>>) => {
  const error = Array.findFirst(values, (value) => value.pipe(Redacted.value, decodeError));

  return Record.getSomes({
    error: Option.flatMap(error, errorClassOf),
    sqlState: Option.flatMap(error, (value) => sqlStateOf(value, 3)),
    poolTimeout: Option.flatMap(error, (value) => poolTimeoutOf(value, 3)),
    mailCode: Option.flatMap(error, (value) => Option.map(decodeMailCode(value), ({ code }) => code)),
  });
};

type VisibleText = StaticMessage | ValuePrefix | SchemaMismatchHeading;

type SplitMessage = {
  readonly text: Option.Option<VisibleText>;
  readonly hidden: ReadonlyArray<unknown>;
};

const splitAfterPrefix = (message: string, prefixes: ReadonlyArray<VisibleText>, boundary: string) =>
  Option.map(
    Array.findFirst(prefixes, (prefix) => String.startsWith(`${prefix}${boundary}`)(message)),
    (prefix): SplitMessage => ({ text: Option.some(prefix), hidden: [String.slice(prefix.length)(message)] }),
  );

const splitMessage = (message: string): SplitMessage =>
  Option.map(
    Array.findFirst(staticMessages, (known) => known === message),
    (known): SplitMessage => ({ text: Option.some(known), hidden: [] }),
  ).pipe(
    Option.orElse(() => splitAfterPrefix(message, valuePrefixes, ": ")),
    Option.orElse(() => splitAfterPrefix(message, schemaMismatchHeadings, "\n")),
    Option.getOrElse((): SplitMessage => ({ text: Option.none(), hidden: [message] })),
  );

const logEntry = (
  level: AuthLogLevel,
  text: Option.Option<VisibleText>,
  values: ReadonlyArray<Redacted.Redacted<unknown>>,
) =>
  Effect.logWithLevel(severity[level])(...Option.toArray(text), ...values).pipe(
    Effect.annotateLogs(errorSummary(values)),
  );

/**
 * Better Auth logs this for a reset request only when no account holds the address, so the line alone would tell an
 * operator which addresses hold one. A request for a held address logs nothing.
 */
const silencedMessages: ReadonlyArray<StaticMessage> = ["Reset Password: User not found"];

const isSilenced = (message: string | Error) =>
  Predicate.isString(message) && Array.contains(silencedMessages, message);

export const makeRedactingAuthLogger = Effect.map(Effect.context(), (context) => {
  const run = Effect.runSyncWith(context);

  return {
    level: "warn",
    log: (level, message: string | Error, ...args: ReadonlyArray<unknown>) => {
      if (isSilenced(message)) {
        return;
      }

      const { text, hidden } = Predicate.isString(message)
        ? splitMessage(message)
        : { text: Option.none(), hidden: [message] };

      run(
        logEntry(
          level,
          text,
          Array.map([...hidden, ...args], (value) => Redacted.make(value)),
        ),
      );
    },
  } satisfies AuthLogger;
});

type AdapterFailureMessage =
  | "Account update failed"
  | "Account deletion failed"
  | "Contact lookup failed"
  | "Auth user lookup failed"
  | "Employee account creation failed"
  | "Auth retention failed"
  | "Auth rate limit failed";

export const logRedactedCause = (message: AdapterFailureMessage, cause: unknown) => {
  const values = [Redacted.make(cause)];

  return Effect.logError(message, ...values).pipe(Effect.annotateLogs(errorSummary(values)));
};
