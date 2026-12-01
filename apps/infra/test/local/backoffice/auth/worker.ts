import type { DBAdapterInstance } from "better-auth";
import { type MemoryDB, memoryAdapter } from "better-auth/adapters/memory";
import { getSchema } from "better-auth/db";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { Database } from "@alchemy.run/better-auth";

import { AuthWorker } from "@pourover/backend/auth/binding";
import { RetentionPeriods } from "@pourover/backend/auth/RetentionPeriods";
import { authWorkerImplementation, authWorkerProps } from "@pourover/backend/auth/worker";

import { fixtureCertificates, keyRequests } from "../keys/certificates.ts";

const store: MemoryDB = {};

type RecordedMail = {
  readonly kind: "verification" | "magic-link" | "password-reset";
  readonly to: string;
  readonly url: string;
};

const sentMail: globalThis.Array<RecordedMail> = [];

const memoryMail = Effect.succeed({
  sendVerificationEmail: ({ email, url }: { readonly email: string; readonly url: string }) => {
    sentMail.push({ kind: "verification", to: email, url });

    return Promise.resolve();
  },
  sendMagicLink: ({ email, url }: { readonly email: string; readonly url: string }) => {
    sentMail.push({ kind: "magic-link", to: email, url });

    return Promise.resolve();
  },
  sendPasswordReset: ({ email, url }: { readonly email: string; readonly url: string }) => {
    sentMail.push({ kind: "password-reset", to: email, url });

    return Promise.resolve();
  },
});

const outage = { sessionReads: false };

const emailLookups: globalThis.Record<string, number> = {};

const countEmailLookup = (query: {
  readonly model: string;
  readonly where?: ReadonlyArray<{ readonly field: string; readonly value: unknown }>;
}) => {
  if (query.model !== "user") {
    return;
  }

  for (const { field, value } of query.where ?? []) {
    if (field === "email" && Predicate.isString(value)) {
      emailLookups[value] = (emailLookups[value] ?? 0) + 1;
    }
  }
};

const sessionOutage = () => Promise.reject(new Error("synthetic session store outage"));

/** Alchemy's `Memory` layer over `store`, seeded the same way (`@alchemy.run/better-auth/src/Memory.ts:45-50`). */
const memoryAdapterWithOutage: DBAdapterInstance = (options) => {
  for (const model of Record.keys(getSchema(options))) {
    store[model] ??= [];
  }

  const adapter = memoryAdapter(store)(options);

  return {
    ...adapter,
    findOne: (query) => {
      countEmailLookup(query);

      return outage.sessionReads && query.model === "session" ? sessionOutage() : adapter.findOne(query);
    },
    findMany: (query) => (outage.sessionReads && query.model === "session" ? sessionOutage() : adapter.findMany(query)),
  };
};

const retentionPeriods = RetentionPeriods.layerOf({
  expiredRowGrace: Option.some(Duration.days(1)),
  unverifiedSignUp: Option.none(),
});

const memoryStore = Layer.succeed(Database, { provider: "sqlite", runtime: Effect.succeed(memoryAdapterWithOutage) });

const Outage = Schema.Struct({ sessionReads: Schema.Boolean });

const decodeOutage = Schema.decodeUnknownEffect(Schema.fromJsonString(Outage));

const Edit = Schema.Struct({
  email: Schema.String,
  user: Schema.optionalKey(
    Schema.Struct({
      role: Schema.optionalKey(Schema.String),
      emailVerified: Schema.optionalKey(Schema.Boolean),
      banned: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  session: Schema.optionalKey(
    Schema.Struct({
      impersonatedBy: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      expiresAt: Schema.optionalKey(Schema.String),
    }),
  ),
});

const decodeEdit = Schema.decodeUnknownEffect(Schema.fromJsonString(Edit));

/** The columns of Better Auth's memory rows this control reads; the adapter types every row as `any`. */
type UserRow = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role?: string | null;
  readonly emailVerified: boolean;
  readonly banned?: boolean | null;
  readonly status?: string;
};

type AccountRow = { readonly userId: string; readonly providerId: string; readonly password?: string | null };

type SessionRow = {
  readonly userId: string;
  readonly token: string;
  impersonatedBy?: string | null;
  expiresAt: Date;
};

const users = (): globalThis.Array<UserRow> => store["user"] ?? [];

const accounts = (): globalThis.Array<AccountRow> => store["account"] ?? [];

const sessions = (): globalThis.Array<SessionRow> => store["session"] ?? [];

const edit = ({ email, user, session }: typeof Edit.Type) => {
  const matched = Array.filter(users(), (row) => row.email === email);

  for (const row of matched) {
    Object.assign(row, user ?? {});

    for (const own of Array.filter(sessions(), (candidate) => candidate.userId === row.id)) {
      if (session?.impersonatedBy !== undefined) {
        own.impersonatedBy = session.impersonatedBy;
      }

      if (session?.expiresAt !== undefined) {
        own.expiresAt = DateTime.toDate(DateTime.makeUnsafe(session.expiresAt));
      }
    }
  }

  return matched.length;
};

const snapshot = () => ({
  users: Array.map(users(), ({ id, email, name, role, emailVerified, banned, status }) => ({
    id,
    email,
    name,
    role,
    emailVerified,
    banned: banned ?? null,
    status,
  })),
  accounts: Array.map(accounts(), ({ userId, providerId, password }) => ({
    userId,
    providerId,
    password: password ?? null,
  })),
  sessions: Array.map(sessions(), ({ userId, token, impersonatedBy }) => ({
    userId,
    token,
    impersonatedBy: impersonatedBy ?? null,
  })),
  verifications: (store["verification"] ?? []).length,
});

const NativeMode = Schema.Literals([
  "normal",
  "outage",
  "lose-create-reply",
  "defect",
  "revoke-after-identity",
  "demote-after-identity",
  "stall-once",
]);

const decodeNativeMode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ mode: NativeMode })));

type NativeControl = { mode: typeof NativeMode.Type };

const native: NativeControl = { mode: "normal" };

type NativeCall = (request: RpcMessage.RequestEncoded) => Effect.Effect<ReadonlyArray<RpcMessage.FromServerEncoded>>;

const controlledCall =
  (call: NativeCall): NativeCall =>
  (request) => {
    if (native.mode === "outage") {
      return Effect.die(new Error("synthetic native outage"));
    }

    if (native.mode === "stall-once") {
      native.mode = "normal";

      return Effect.sleep("5 seconds").pipe(Effect.andThen(call(request)));
    }

    if (native.mode === "defect") {
      return Effect.succeed([RpcMessage.ResponseDefectEncoded("pourover-defect-sentinel")]);
    }

    if (
      (native.mode === "revoke-after-identity" || native.mode === "demote-after-identity") &&
      request.tag === "GetBackofficeIdentity"
    ) {
      const change = native.mode;
      native.mode = "normal";

      return call(request).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (change === "revoke-after-identity") {
              sessions().splice(0);
            } else {
              for (const row of Array.filter(users(), ({ role }) => role === "superadmin")) {
                Object.assign(row, { role: "client" });
              }
            }
          }),
        ),
      );
    }

    if (native.mode === "lose-create-reply" && request.tag === "CreateEmployeeAccount") {
      native.mode = "normal";

      return call(request).pipe(Effect.andThen(Effect.die(new Error("synthetic lost reply"))));
    }

    return call(request);
  };

const control = Effect.gen(function* () {
  const incoming = yield* HttpServerRequest.HttpServerRequest;
  const request = yield* HttpServerRequest.toWeb(incoming).pipe(Effect.orDie);
  const { pathname } = new URL(request.url);

  if (pathname === "/__control/mail") {
    return yield* HttpServerResponse.json(sentMail);
  }

  if (pathname === "/__control/lookups") {
    return yield* HttpServerResponse.json(emailLookups);
  }

  if (pathname === "/__control/keys") {
    return yield* HttpServerResponse.json(keyRequests);
  }

  if (pathname === "/__control/native" && request.method === "POST") {
    const text = yield* Effect.promise(() => request.text());
    const changes = yield* decodeNativeMode(text).pipe(Effect.orDie);
    native.mode = changes.mode;

    return yield* HttpServerResponse.json(native);
  }

  if (pathname === "/__control/outage" && request.method === "POST") {
    const text = yield* Effect.promise(() => request.text());
    const changes = yield* decodeOutage(text).pipe(Effect.orDie);
    outage.sessionReads = changes.sessionReads;

    return yield* HttpServerResponse.json(outage);
  }

  if (request.method === "POST") {
    const text = yield* Effect.promise(() => request.text());
    const changes = yield* decodeEdit(text).pipe(Effect.orDie);

    return yield* HttpServerResponse.json({ edited: edit(changes) });
  }

  return yield* HttpServerResponse.json(snapshot());
});

export default AuthWorker.make(
  authWorkerProps(import.meta.url),
  authWorkerImplementation(memoryMail, Layer.empty, memoryStore, fixtureCertificates, retentionPeriods).pipe(
    Effect.map(({ fetch, call }) => ({
      fetch: Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        String.startsWith("/__control")(new URL(request.originalUrl).pathname) ? control : fetch,
      ),
      call: controlledCall(call),
    })),
  ),
);
