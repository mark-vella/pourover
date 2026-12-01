import * as Array from "effect/Array";
import { modifyFields } from "foldkit/struct";

import type { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../../../domain/Password.ts";
import { AccountComposition } from "./composition.ts";
import { Deletion, Identity, type Model, PasswordChange } from "./model.ts";
import { loadSignedInEmailStep } from "./steps.ts";

export const initModel = (userId: UserId): Model => ({
  userId,
  identity: Identity.NotLoaded(),
  confirmation: "",
  password: redactPassword(""),
  deletion: Deletion.Idle(),
  currentPassword: redactPassword(""),
  newPassword: redactPassword(""),
  passwordChange: PasswordChange.Idle(),
});

export const init = AccountComposition.makeInit((userId: UserId, shown: boolean, linkExpired: boolean) => ({
  model: modifyFields(initModel(userId), {
    deletion: (deletion) => (linkExpired ? Deletion.LinkExpired() : deletion),
  }),
  steps: Array.filter([loadSignedInEmailStep], () => shown),
}));
