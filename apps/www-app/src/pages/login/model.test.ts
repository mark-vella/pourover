import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as MessageLog from "effect/ui/MessageLog";
import * as UiStruct from "effect/ui/UiStruct";

import { describe, expect, it } from "@effect/vitest";

import * as FieldModule from "@pourover/ui-www/Field";

import { type Password, redactPassword } from "../../domain/Password.ts";
import { LoginPage } from "./LoginPage.ts";
import * as Model from "./model.ts";

const marker = "marker-c2-preserved-password";

// The codec the message log, and so DevTools, writes a Model with: every `Schema.Redacted` becomes a placeholder.
const RecordedModel = Schema.make<Schema.Codec<unknown, unknown>>(
  MessageLog.redactSchema(Model.LoginPageModel).ast,
).pipe(Schema.toCodecJson, Schema.fromJsonString);

const record = Schema.encodeUnknownEffect(RecordedModel);

const restore = Schema.decodeUnknownEffect(RecordedModel);

const decodeJson = Schema.Unknown.pipe(Schema.fromJsonString, Schema.decodeEffect);

const withEmail = UiStruct.evolve(Model.initModel(), { email: FieldModule.Valid({ value: "sam@example.com" }) });

const withPassword = (password: FieldModule.Field<Password>) => UiStruct.evolve(withEmail, { password });

const forms = {
  notValidated: withPassword(FieldModule.NotValidated({ value: redactPassword(marker) })),
  validating: withPassword(FieldModule.Validating({ value: redactPassword(marker) })),
  valid: withPassword(FieldModule.Valid({ value: redactPassword(marker) })),
  invalid: withPassword(
    FieldModule.Invalid({ value: redactPassword(marker), errors: ["Must be at least 8 characters"] }),
  ),
  held: UiStruct.evolve(withPassword(FieldModule.Valid({ value: redactPassword(marker) })), {
    submission: Model.Submission.Submitting(),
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

            return {
              state,
              carriesPassword: Function.pipe(payload, String.includes(marker)),
              restores: Exit.isSuccess(restored),
            };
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
      const saved = yield* decodeJson(payload);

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
  it("declares restore: false, so the page asks history to save nothing of it", () => {
    expect(LoginPage.definition.restore).toBe(false);
  });
});
