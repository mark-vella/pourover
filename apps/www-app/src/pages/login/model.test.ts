import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as MessageLog from "@effect/ui/MessageLog";
import * as UiStruct from "@effect/ui/UiStruct";
import { describe, expect, it } from "@effect/vitest";

import { Invalid, NotValidated, Valid, Validating } from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { LoginPage } from "./LoginPage.ts";
import { LoginPageModel, Submission, initModel } from "./model.ts";

const marker = "marker-c2-preserved-password";

// The codec the message log, and so DevTools, writes a Model with: every `Schema.Redacted` becomes a placeholder.
const RecordedModel = Schema.make<Schema.Codec<unknown, unknown>>(MessageLog.redactSchema(LoginPageModel).ast).pipe(
  Schema.toCodecJson,
  Schema.fromJsonString,
);

const record = Schema.encodeUnknownEffect(RecordedModel);

const restore = Schema.decodeUnknownEffect(RecordedModel);

const withEmail = UiStruct.evolve(initModel(), { email: Valid({ value: "sam@example.com" }) });

const withPassword = (password: LoginPageModel["password"]) => UiStruct.evolve(withEmail, { password });

const forms = {
  notValidated: withPassword(NotValidated({ value: redactPassword(marker) })),
  validating: withPassword(Validating({ value: redactPassword(marker) })),
  valid: withPassword(Valid({ value: redactPassword(marker) })),
  invalid: withPassword(Invalid({ value: redactPassword(marker), errors: ["Must be at least 8 characters"] })),
  held: UiStruct.evolve(withPassword(Valid({ value: redactPassword(marker) })), {
    submission: Submission.Submitting(),
  }),
};

describe("login model in records", () => {
  it.effect("the message log's record of the page carries no password and does not decode back, held or not", () =>
    Effect.gen(function* () {
      const recorded = yield* Effect.forEach(
        Record.toEntries(forms),
        ([state, form]) =>
          Effect.gen(function* () {
            const payload = yield* record(form);
            const restored = yield* Effect.exit(restore(payload));

            return { state, carriesPassword: String.includes(marker)(payload), restores: Exit.isSuccess(restored) };
          }),
        { concurrency: 1 },
      );

      expect(recorded).toStrictEqual([
        { state: "notValidated", carriesPassword: false, restores: false },
        { state: "validating", carriesPassword: false, restores: false },
        { state: "valid", carriesPassword: false, restores: false },
        { state: "invalid", carriesPassword: false, restores: false },
        { state: "held", carriesPassword: false, restores: false },
      ]);
    }),
  );

  it.effect("the recorded page keeps every field, with the password's value as a placeholder", () =>
    Effect.gen(function* () {
      const payload = yield* record(forms.valid);
      const saved = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(payload);

      expect({
        fields: Predicate.isObject(saved) ? Record.keys(saved) : saved,
        password:
          Predicate.hasProperty(saved, "password") && Predicate.hasProperty(saved.password, "value")
            ? saved.password.value
            : undefined,
      }).toStrictEqual({
        fields: ["mode", "name", "email", "password", "submission", "stopReminders"],
        password: { "~redacted": true },
      });
    }),
  );
});

describe("login page in history", () => {
  it("saves nothing of the page to history, so no restore brings back a held sign-in or a typed password", () => {
    expect(LoginPage.definition.restore).toBe(false);
  });
});
