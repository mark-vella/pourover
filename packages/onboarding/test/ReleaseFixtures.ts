import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { Progress } from "../src/Progress.ts";

const ReleaseFixtures = Schema.Struct({
  commit: Schema.String,
  states: Schema.Record(Schema.String, Schema.Json),
  events: Schema.Array(Schema.Json),
  commands: Schema.Json.pipe(Schema.Array, Schema.optionalKey),
  replies: Schema.Record(Schema.String, Schema.Json),
});

type ReleaseFixtures = typeof ReleaseFixtures.Type;

const decodeState = Schema.decodeUnknownEffect(Schema.toCodecJson(ClientOnboardingState));

const decodeEvent = Schema.decodeUnknownEffect(Schema.toCodecJson(Schema.Union(ClientOnboarding.definition.events)));

const decodeCommand = Schema.decodeUnknownEffect(
  Schema.toCodecJson(Schema.Union(ClientOnboarding.definition.commands)),
);

const decodeReply = Schema.decodeUnknownEffect(Schema.toCodecJson(Progress));

export const decodeStates = (release: ReleaseFixtures) =>
  Effect.all(
    Record.map(release.states, (state) => decodeState(state)),
    { concurrency: 1 },
  );

export const decodeEvents = (release: ReleaseFixtures) =>
  Effect.forEach(release.events, (event) => decodeEvent(event), { concurrency: 1 });

export const decodeCommands = (release: ReleaseFixtures) =>
  Effect.forEach(release.commands ?? [], (command) => decodeCommand(command), { concurrency: 1 });

export const decodeReplies = (release: ReleaseFixtures) =>
  Effect.all(
    Record.map(release.replies, (reply) => decodeReply(reply)),
    { concurrency: 1 },
  );

/** Each stored command this release cannot decode: its tag and why. */
export const refuseCommands = (release: ReleaseFixtures) =>
  Effect.forEach(
    release.commands ?? [],
    (command) =>
      Effect.map(Effect.flip(decodeCommand(command)), (error) => ({
        refused: Predicate.hasProperty(command, "_tag") ? command._tag : command,
        message: error.message,
      })),
    { concurrency: 1 },
  );
