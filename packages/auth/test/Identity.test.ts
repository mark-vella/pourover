import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { Actor, ApplicationRole } from "../src/Identity.ts";

const ActorJson = Schema.toCodecJson(Actor);

const encodeActor = Schema.encodeEffect(ActorJson);

const decodeActor = Schema.decodeUnknownEffect(ActorJson);

const PreviousActor = Schema.Struct({
  userId: Schema.NonEmptyString,
  role: ApplicationRole,
  status: Schema.Literals(["created", "onboarded"]),
});

const decodePreviousActor = Schema.decodeUnknownEffect(Schema.toCodecJson(PreviousActor));

const startedAt = DateTime.makeUnsafe("2026-11-10T09:00:00Z");

describe("Actor", () => {
  it.effect("carries when its session started as an ISO string, and decodes it back", () =>
    Effect.gen(function* () {
      const encoded = yield* encodeActor({
        userId: "u-sam",
        role: "client",
        status: "created",
        sessionStartedAt: startedAt,
      });

      const decoded = yield* decodeActor(encoded);

      expect({ encoded, decoded }).toStrictEqual({
        encoded: { userId: "u-sam", role: "client", status: "created", sessionStartedAt: "2026-11-10T09:00:00.000Z" },
        decoded: { userId: "u-sam", role: "client", status: "created", sessionStartedAt: startedAt },
      });
    }),
  );

  it.effect("encodes and decodes an actor without a session start, as every earlier sender writes it", () =>
    Effect.gen(function* () {
      const encoded = yield* encodeActor({ userId: "u-sam", role: "client", status: "onboarded" });
      const decoded = yield* decodeActor({ userId: "u-sam", role: "client", status: "onboarded" });

      expect({ encoded, decoded }).toStrictEqual({
        encoded: { userId: "u-sam", role: "client", status: "onboarded" },
        decoded: { userId: "u-sam", role: "client", status: "onboarded" },
      });
    }),
  );

  it.effect("decodes in a reader built before the field, which drops it", () =>
    Effect.gen(function* () {
      const decoded = yield* decodePreviousActor({
        userId: "u-sam",
        role: "client",
        status: "created",
        sessionStartedAt: "2026-11-10T09:00:00.000Z",
      });

      expect(decoded).toStrictEqual({ userId: "u-sam", role: "client", status: "created" });
    }),
  );

  it.effect("refuses a session start that is not a date", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        decodeActor({ userId: "u-sam", role: "client", status: "created", sessionStartedAt: "yesterday" }),
      );

      expect(refused._tag).toBe("SchemaError");
    }),
  );

  it.effect("refuses a null session start rather than read it as no sign-in", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        decodeActor({ userId: "u-sam", role: "client", status: "created", sessionStartedAt: null }),
      );

      expect(refused._tag).toBe("SchemaError");
    }),
  );
});
