import * as Schema from "effect/Schema";
import { Block } from "foldkit";
import { Url } from "foldkit/url";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { Flags } from "./flags.ts";
import { Message } from "./message.ts";
import { Model } from "./model.ts";
import { AuthSession } from "./service/AuthSession.ts";
import { Onboarding } from "./service/Onboarding.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const ApplicationKey = Symbol("Application");

/** @internal */
export const ApplicationBlock = Block.make("Application", {
  key: ApplicationKey,
  InitArgs: Schema.Tuple([Flags, Url]),
  view: { kind: "Document" },
  effects: { services: [AuthSession, Onboarding, ClientOnboardingApi.Client] },
  Model,
  Message,
});
