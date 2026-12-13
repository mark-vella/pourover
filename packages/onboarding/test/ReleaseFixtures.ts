import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { Progress } from "../src/Progress.ts";

type ReleaseFixtures = typeof ReleaseFixtures.Type;

const ReleaseFixtures = Schema.Struct({
  commit: Schema.String,
  states: Schema.Record(Schema.String, Schema.Json),
  events: Schema.Array(Schema.Json),
  commands: Schema.Json.pipe(Schema.Array, Schema.optionalKey),
  replies: Schema.Record(Schema.String, Schema.Json),
});

const decodeState = ClientOnboardingState.pipe(Schema.toCodecJson, Schema.decodeUnknownEffect);

const decodeEvent = Schema.Union(ClientOnboarding.definition.events).pipe(
  Schema.toCodecJson,
  Schema.decodeUnknownEffect,
);

const decodeCommand = Schema.Union(ClientOnboarding.definition.commands).pipe(
  Schema.toCodecJson,
  Schema.decodeUnknownEffect,
);

const decodeReply = Progress.pipe(Schema.toCodecJson, Schema.decodeUnknownEffect);

/** Decodes every stored workflow state snapshot in a release fixture against the current state schema. */
export const decodeStates = (release: ReleaseFixtures) =>
  Effect.all(
    Record.map(release.states, (state) => decodeState(state)),
    { concurrency: 1 },
  );

/** Decodes every stored event in a release fixture against the current aggregate event union. */
export const decodeEvents = (release: ReleaseFixtures) =>
  Effect.forEach(release.events, (event) => decodeEvent(event), { concurrency: 1 });

/** Decodes every stored scheduled command in a release fixture against the current aggregate command union. */
export const decodeCommands = (release: ReleaseFixtures) =>
  Effect.forEach(release.commands ?? [], (command) => decodeCommand(command), { concurrency: 1 });

/** Decodes every stored client progress reply in a release fixture against the current Progress schema. */
export const decodeReplies = (release: ReleaseFixtures) =>
  Effect.all(
    Record.map(release.replies, (reply) => decodeReply(reply)),
    { concurrency: 1 },
  );

/** Returns the tag and decode failure message for each stored command that the current schema rejects. */
export const refuseCommands = (release: ReleaseFixtures) =>
  Effect.forEach(
    release.commands ?? [],
    (command) =>
      decodeCommand(command).pipe(
        Effect.flip,
        Effect.map((error) => ({
          refused: Predicate.hasProperty(command, "_tag") ? command._tag : command,
          message: error.message,
        })),
      ),
    { concurrency: 1 },
  );
