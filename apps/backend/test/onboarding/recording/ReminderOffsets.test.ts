import { runtimeConfigProvider } from "alchemy/Runtime";
import * as Array from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { expect, it } from "@effect/vitest";

import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";

import * as RecordingReminderOffsets from "../../../src/onboarding/recording/ReminderOffsets.ts";

// Config as a deployed Worker reads its bindings (alchemy src/Workers/Worker.ts:142-148).
const asWorkerReads = (env: globalThis.Record<string, string>) =>
  runtimeConfigProvider(ConfigProvider.fromUnknown(env, { preserveEmptyStrings: true }));

it.effect("the recording entry reads REMINDER_OFFSETS as its binding wrote it", () =>
  Effect.gen(function* () {
    const binding = yield* RecordingReminderOffsets.reminderOffsetsBinding({
      "12h": 60,
      "1w": 120,
      "1m": 180,
      churnGrace: 30,
      expireAfterChurn: 90,
    });

    const services = yield* Layer.build(
      RecordingReminderOffsets.ReminderOffsetsFromConfig.pipe(
        Layer.provide(ConfigProvider.layer(asWorkerReads({ [binding.name]: binding.text }))),
      ),
    );

    const offsets = Context.get(services, ReminderOffsets);

    expect({
      name: binding.name,
      reminders: Array.map(
        [offsets.reminders["12h"], offsets.reminders["1w"], offsets.reminders["1m"]],
        Duration.toSeconds,
      ),
      churnGrace: Duration.toSeconds(offsets.churnGrace),
      expireAfterChurn: Option.map(offsets.expireAfterChurn, Duration.toSeconds),
    }).toStrictEqual({
      name: RecordingReminderOffsets.REMINDER_OFFSETS,
      reminders: [60, 120, 180],
      churnGrace: 30,
      expireAfterChurn: Option.some(90),
    });
  }),
);
