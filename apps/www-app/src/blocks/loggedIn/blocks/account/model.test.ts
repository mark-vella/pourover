import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { modifyFields } from "foldkit/struct";

import { describe, expect, it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../../../domain/Password.ts";
import { Model as ApplicationModel } from "../../../../model.ts";
import { ApplicationRoute } from "../../../../route.ts";
import { Model as LoggedInModel, Logout } from "../../model.ts";
import { initModel as initOnboardingModel } from "../onboarding/init.ts";
import { initModel } from "./init.ts";
import { Deletion, Identity, Reauthentication, SignInLink } from "./model.ts";

const marker = "marker-u16-preserved-password";

const userId = UserId.make("u-sam");

const PreservedModel = ApplicationModel.pipe(Schema.toCodecJson, Schema.fromJsonString);

const encodePreserved = Schema.encodeUnknownEffect(PreservedModel);

const decodePreserved = Schema.decodeUnknownEffect(PreservedModel);

const confirming = modifyFields(initModel(userId), {
  identity: () => Identity.Loaded({ email: "sam@example.com" }),
  confirmation: () => "sam@example.com",
  password: () => redactPassword(marker),
  deletion: () =>
    Deletion.Reauthenticating({
      commandId: ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d"),
      reauthentication: Reauthentication.Asked(),
      link: SignInLink.NotSent(),
    }),
});

describe("account model preservation", () => {
  it.effect("the preserved application model carries no password, and restores the page with an empty one", () =>
    Effect.gen(function* () {
      const payload = yield* encodePreserved(
        LoggedInModel({
          route: ApplicationRoute.Account({ linkExpired: false }),
          actor: { userId, role: "client", status: "created" },
          logout: Logout.Idle(),
          onboardingModel: initOnboardingModel(userId),
          accountModel: confirming,
        }),
      );

      const restored = yield* decodePreserved(payload);
      const account = Predicate.isTagged(restored, "LoggedIn") ? Option.some(restored.accountModel) : Option.none();

      expect({
        carriesPassword: String.includes(marker)(payload),
        password: Option.map(account, ({ password }) => Redacted.value(password)),
        rest: Option.map(account, ({ confirmation, deletion }) => ({ confirmation, deletion: deletion._tag })),
      }).toStrictEqual({
        carriesPassword: false,
        password: Option.some(""),
        rest: Option.some({ confirmation: "sam@example.com", deletion: "Reauthenticating" }),
      });
    }),
  );
});
