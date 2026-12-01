import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { Invalid, NotValidated, Valid, Validating } from "foldkit/fieldValidation";
import { Command, given, message, story } from "foldkit/story";
import { modifyFields } from "foldkit/struct";

import { describe, expect, it } from "@effect/vitest";

import { redactPassword } from "../../../../domain/Password.ts";
import { Model as ApplicationModel } from "../../../../model.ts";
import { ApplicationRoute } from "../../../../route.ts";
import { Model as LoggedOutModel } from "../../model.ts";
import { FocusFirstField, SignIn } from "./command.ts";
import { LoginBlock, layer } from "./index.ts";
import { initModel } from "./init.ts";
import { Message } from "./message.ts";
import { AuthProblem, type Model, Submission } from "./model.ts";

const subject = { block: LoginBlock, layer };

const marker = "marker-c2-preserved-password";

const PreservedModel = ApplicationModel.pipe(Schema.toCodecJson, Schema.fromJsonString);

const encodePreserved = Schema.encodeUnknownEffect(PreservedModel);

const decodePreserved = Schema.decodeUnknownEffect(PreservedModel);

const atLogin = ApplicationRoute.Login({ stopReminders: false });

const preserve = Effect.fnUntraced(function* (loginModel: Model) {
  const payload = yield* encodePreserved(LoggedOutModel({ route: atLogin, maybeNotice: Option.none(), loginModel }));

  const restored = yield* decodePreserved(payload);

  return { payload, loginModel: Predicate.isTagged(restored, "LoggedOut") ? restored.loginModel : undefined };
});

const withEmail = modifyFields(initModel(), { email: () => Valid({ value: "sam@example.com" }) });

const withPassword = (password: Model["password"]) => modifyFields(withEmail, { password: () => password });

const held = modifyFields(withPassword(Valid({ value: redactPassword(marker) })), {
  submission: () => Submission.Submitting(),
});

const forms = {
  notValidated: withPassword(NotValidated({ value: redactPassword(marker) })),
  validating: withPassword(Validating({ value: redactPassword(marker) })),
  valid: withPassword(Valid({ value: redactPassword(marker) })),
  invalid: withPassword(Invalid({ value: redactPassword(marker), errors: ["Must be at least 8 characters"] })),
  held,
};

describe("login model preservation", () => {
  it.effect(
    "the preserved application model carries no password, and restores a fresh password with nothing in flight",
    () =>
      Effect.gen(function* () {
        const restored = yield* Effect.forEach(
          Record.toEntries(forms),
          ([state, form]) =>
            preserve(form).pipe(
              Effect.map(({ payload, loginModel }) => ({
                state,
                submittedBefore: form.submission._tag,
                carriesPassword: String.includes(marker)(payload),
                password: loginModel && {
                  tag: loginModel.password._tag,
                  value: Redacted.value(loginModel.password.value),
                },
                email: loginModel?.email,
                submission: loginModel?.submission,
              })),
            ),
          { concurrency: 1 },
        );

        const fresh = (state: string, submittedBefore: string) => ({
          state,
          submittedBefore,
          carriesPassword: false,
          password: { tag: "NotValidated", value: "" },
          email: Valid({ value: "sam@example.com" }),
          submission: Submission.Idle(),
        });

        expect(restored).toStrictEqual([
          fresh("notValidated", "Idle"),
          fresh("validating", "Idle"),
          fresh("valid", "Idle"),
          fresh("invalid", "Idle"),
          fresh("held", "Submitting"),
        ]);
      }),
  );

  it.effect("the preserved login form holds only the fields chosen for it", () =>
    Effect.gen(function* () {
      const { payload } = yield* preserve(forms.valid);
      const saved = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(payload);
      const loginModel = Predicate.hasProperty(saved, "loginModel") ? saved.loginModel : undefined;

      expect(Predicate.isObject(loginModel) ? Record.keys(loginModel) : loginModel).toStrictEqual([
        "mode",
        "name",
        "email",
        "submission",
        "stopReminders",
      ]);
    }),
  );

  it.effect("a form restored during a held sign-in waits for a new password, then signs in with it", () =>
    Effect.gen(function* () {
      const { loginModel } = yield* preserve(held);

      expect(loginModel).toBeDefined();

      const restoredStory =
        loginModel === undefined
          ? Effect.void
          : story(
              subject,
              given(loginModel),
              message(Message.SubmittedForm()),
              Command.expectNone(),
              message(Message.ChangedPassword({ value: redactPassword("typed after the reload") })),
              message(Message.SubmittedForm()),
              Command.expectExact(
                SignIn({
                  email: "sam@example.com",
                  password: redactPassword("typed after the reload"),
                  stopReminders: false,
                }),
              ),
              Command.resolve(SignIn, Message.FailedSignIn({ problem: AuthProblem.InvalidCredentials() })),
              Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
            );

      return yield* restoredStory;
    }),
  );
});
