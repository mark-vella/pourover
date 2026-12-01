import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect, it } from "@effect/vitest";

import { RecordedLink, recordingAuthMail } from "../../src/auth/MailRecorder.ts";

const verifyUrl = "https://api.example.com/api/auth/verify-email?token=eyJhbGciOiJIUzI1NiJ9.e30.sig&callbackURL=%2F";

const magicLinkUrl = "https://api.example.com/api/auth/magic-link/verify?token=Zq4tW8&callbackURL=%2Fhome";

const runtime: Alchemy.BaseRuntimeContext = {
  Type: "Cloudflare.Worker",
  id: "Auth",
  env: {},
  get: () => Effect.undefined,
  set: (id) => Effect.succeed(id),
};

const stack = Layer.mergeAll(
  Layer.succeed(Alchemy.Stack, { name: "Pourover", stage: "test", resources: {}, bindings: {}, actions: {} }),
  Layer.succeed(Cloudflare.Providers, { kind: "ProviderCollection", get: () => undefined, providers: {} }),
  Layer.succeed(Alchemy.RuntimeContext, runtime),
);

const fakeKv = (stored: Map<string, string>, putSpans: Array<string>) =>
  Layer.succeed(Cloudflare.KV.WriteNamespace, (namespace: Cloudflare.KV.Namespace | Cloudflare.KV.InstantNamespace) =>
    Effect.succeed({
      put: (key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) =>
        Predicate.isString(value)
          ? Effect.gen(function* () {
              const spanName = yield* Effect.currentSpan.pipe(
                Effect.map(({ name }) => name),
                Effect.orElseSucceed(() => "no active span"),
              );

              putSpans.push(spanName);
              stored.set(`${namespace.LogicalId}/${key}`, value);
            })
          : Effect.die("the fake stores text values only"),
      delete: (key: string) => Effect.sync(() => void stored.delete(`${namespace.LogicalId}/${key}`)),
    }),
  );

const recorder = (stored: Map<string, string>, putSpans: Array<string> = []) =>
  Effect.flatMap(Layer.build(Layer.mergeAll(stack, fakeKv(stored, putSpans))), (services) =>
    recordingAuthMail.pipe(Effect.provideContext(services)),
  );

const decodeRecord = Schema.decodeUnknownEffect(RecordedLink);

describe("recordingAuthMail", () => {
  it.effect("records the verification link under its recipient in MailRecords", () =>
    Effect.gen(function* () {
      const stored = new Map<string, string>();
      const mail = yield* recorder(stored);

      yield* Effect.promise(() => mail.sendVerificationEmail({ email: "ada@example.com", url: verifyUrl }));

      const record = yield* decodeRecord(stored.get("MailRecords/ada@example.com"));

      expect(record).toStrictEqual({
        kind: "verification",
        to: "ada@example.com",
        url: verifyUrl,
      });
    }),
  );

  it.effect("records the magic link under its recipient in MailRecords", () =>
    Effect.gen(function* () {
      const stored = new Map<string, string>();
      const mail = yield* recorder(stored);

      yield* Effect.promise(() => mail.sendMagicLink({ email: "ada@example.com", url: magicLinkUrl }));

      const record = yield* decodeRecord(stored.get("MailRecords/ada@example.com"));

      expect(record).toStrictEqual({
        kind: "magic-link",
        to: "ada@example.com",
        url: magicLinkUrl,
      });
    }),
  );

  it.effect("records the password-reset link under its recipient in MailRecords", () =>
    Effect.gen(function* () {
      const stored = new Map<string, string>();
      const mail = yield* recorder(stored);
      const resetUrl = "https://app.example.com/api/auth/reset-password/Rk8sWz4y?callbackURL=%2Freset-password";

      yield* Effect.promise(() => mail.sendPasswordReset({ email: "ada@example.com", url: resetUrl }));

      const record = yield* decodeRecord(stored.get("MailRecords/ada@example.com"));

      expect(record).toStrictEqual({ kind: "password-reset", to: "ada@example.com", url: resetUrl });
    }),
  );

  it.effect("keeps only the latest link for a recipient", () =>
    Effect.gen(function* () {
      const stored = new Map<string, string>();
      const mail = yield* recorder(stored);

      yield* Effect.promise(() => mail.sendVerificationEmail({ email: "ada@example.com", url: verifyUrl }));
      yield* Effect.promise(() => mail.sendMagicLink({ email: "ada@example.com", url: magicLinkUrl }));

      expect([...stored.keys()]).toStrictEqual(["MailRecords/ada@example.com"]);
      const record = yield* decodeRecord(stored.get("MailRecords/ada@example.com"));
      expect(record).toStrictEqual({
        kind: "magic-link",
        to: "ada@example.com",
        url: magicLinkUrl,
      });
    }),
  );

  it.effect("traces each link write as AuthMail.recordLink", () =>
    Effect.gen(function* () {
      const putSpans: Array<string> = [];
      const mail = yield* recorder(new Map(), putSpans);

      yield* Effect.promise(() => mail.sendVerificationEmail({ email: "ada@example.com", url: verifyUrl }));
      yield* Effect.promise(() => mail.sendMagicLink({ email: "ada@example.com", url: magicLinkUrl }));

      expect(putSpans).toStrictEqual(["AuthMail.recordLink", "AuthMail.recordLink"]);
    }),
  );
});

describe("RecordedLink", () => {
  it.effect.each([
    '{"kind":"verification","to":"ada@example.com"}',
    '{"kind":"invitation","to":"ada@example.com","url":"https://api.example.com/invite"}',
    '{"kind":"verification","to":"not an address","url":"https://api.example.com/verify"}',
    "kind=verification",
  ])("rejects the malformed stored record %s", (stored) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decodeRecord(stored));

      expect(error._tag).toBe("SchemaError");
    }),
  );
});
