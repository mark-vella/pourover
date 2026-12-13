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

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../domain/Password.ts";
import { LoggedInRoute } from "../../routes.ts";
import * as Model from "./model.ts";

const marker = "marker-u16-preserved-password";

const userId = UserId.make("u-sam");

// The codec the message log, and so DevTools, writes a Model with: every `Schema.Redacted` becomes a placeholder.
const RecordedModel = Schema.make<Schema.Codec<unknown, unknown>>(
  MessageLog.redactSchema(Model.AccountPageModel).ast,
).pipe(Schema.toCodecJson, Schema.fromJsonString);

const record = Schema.encodeUnknownEffect(RecordedModel);

const restore = Schema.decodeUnknownEffect(RecordedModel);

const confirming = UiStruct.evolve(Model.initModel(userId, LoggedInRoute.Account()), {
  identity: Model.Identity.Loaded({ email: "sam@example.com" }),
  confirmation: "sam@example.com",
  password: redactPassword(marker),
  currentPassword: redactPassword(`${marker}-current`),
  newPassword: redactPassword(`${marker}-new`),
  deletion: Model.Deletion.Reauthenticating({
    commandId: ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d"),
    reauthentication: Model.Reauthentication.Asked(),
    link: Model.SignInLink.NotSent(),
  }),
});

describe("account model in records", () => {
  it.effect(
    "the recorded page carries no password, keeps the other fields, and does not decode back, so no record restores it",
    () =>
      Effect.gen(function* () {
        const payload = yield* record(confirming);
        const saved = yield* Function.pipe(payload, Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown)));
        const restored = yield* Effect.exit(restore(payload));

        expect({
          carriesPassword: Function.pipe(payload, String.includes(marker)),
          fields: Predicate.isObject(saved) ? Record.keys(saved) : saved,
          password: Predicate.hasProperty(saved, "password") ? saved.password : undefined,
          confirmation: Predicate.hasProperty(saved, "confirmation") ? saved.confirmation : undefined,
          restores: Exit.isSuccess(restored),
        }).toStrictEqual({
          carriesPassword: false,
          fields: [
            "userId",
            "route",
            "identity",
            "confirmation",
            "password",
            "deletion",
            "currentPassword",
            "newPassword",
            "passwordChange",
          ],
          password: { "~redacted": true },
          confirmation: "sam@example.com",
          restores: false,
        });
      }),
  );
});
