import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { type Database, Memory } from "@alchemy.run/better-auth";
import { describe, it } from "@effect/vitest";

import {
  changeEndsOtherSessions,
  changeEndsResetLinks,
  changeRefusedWhenLinkDeleteFails,
  changeRefusedWhenSessionReadFails,
  changeRefusesWrongPassword,
  changeWhoseSessionCreateFails,
  changeWithoutCredentialAccount,
  changeWithoutPasswordKeepsResetLinks,
  resetAfterDeletion,
  resetEndsEarlierLinks,
  resetEndsEverySession,
  resetKeepsUnverified,
  resetLogsNoToken,
  resetRefusesExpiredLink,
  resetRequestRevealsNothing,
  resetWhosePasswordWriteFails,
  signUpWhoseAccountWriteFails,
} from "../support/passwordScenarios.ts";

const onMemory = <A, E, R>(scenario: Effect.Effect<A, E, R | Database | Alchemy.RuntimeContext>) =>
  scenario.pipe(Effect.provide([Memory(), Alchemy.RuntimeContext.phantom]));

describe("password change and reset on the memory adapter", () => {
  it.effect("changing the password ends every other session", () => onMemory(changeEndsOtherSessions));

  it.effect("a wrong current password changes nothing", () => onMemory(changeRefusesWrongPassword));

  it.effect("a reset through the mailed link ends every session, once", () => onMemory(resetEndsEverySession));

  it.effect("an expired reset link resets nothing", () => onMemory(resetRefusesExpiredLink));

  it.effect("a completed reset ends the user's other reset links", () => onMemory(resetEndsEarlierLinks));

  it.effect("a changed password ends the user's reset links", () => onMemory(changeEndsResetLinks));

  it.effect("a change whose link delete fails changes nothing", () => onMemory(changeRefusedWhenLinkDeleteFails));

  it.effect("a session without the password ends no reset link", () => onMemory(changeWithoutPasswordKeepsResetLinks));

  it.effect("a change whose session read fails is refused", () => onMemory(changeRefusedWhenSessionReadFails));

  it.effect("an account with no password gets Better Auth's own answer", () =>
    onMemory(changeWithoutCredentialAccount),
  );

  it.effect("no log line holds a reset token", () => onMemory(resetLogsNoToken));

  it.effect("a reset request answers and logs alike for every address", () => onMemory(resetRequestRevealsNothing));

  it.effect("a reset leaves an unverified sign-up unverified", () => onMemory(resetKeepsUnverified));

  it.effect("a link mailed before the account was deleted resets nothing", () => onMemory(resetAfterDeletion));

  it.effect("a reset whose password write fails rolls back whole", () => onMemory(resetWhosePasswordWriteFails));

  it.effect("a sign-up whose account write fails rolls back whole", () => onMemory(signUpWhoseAccountWriteFails));

  it.effect("a change whose new session fails rolls back whole", () => onMemory(changeWhoseSessionCreateFails));
});
