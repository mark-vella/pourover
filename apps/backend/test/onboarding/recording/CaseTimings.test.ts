import { runtimeConfigProvider } from "alchemy/Runtime";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { expect, it } from "@effect/vitest";

import { CaseTimings } from "../../../src/onboarding/CaseTimings.ts";
import * as RecordingCaseTimings from "../../../src/onboarding/recording/CaseTimings.ts";

// Config as a deployed Worker reads its bindings (alchemy src/Workers/Worker.ts:142-148).
const asWorkerReads = (env: globalThis.Record<string, string>) =>
  runtimeConfigProvider(ConfigProvider.fromUnknown(env, { preserveEmptyStrings: true }));

it.effect("the recording entry reads ACCOUNT_CASE_TIMINGS as its binding wrote it", () =>
  Effect.gen(function* () {
    const binding = yield* RecordingCaseTimings.caseTimingsBinding({ review: 20, finalNotice: 40, expiry: 60 });

    const services = yield* Layer.build(
      RecordingCaseTimings.CaseTimingsFromConfig.pipe(
        Layer.provide(ConfigProvider.layer(asWorkerReads({ [binding.name]: binding.text }))),
      ),
    );

    const timings = Context.get(services, CaseTimings);

    expect({
      name: binding.name,
      review: Duration.toSeconds(timings.review),
      finalNotice: Duration.toSeconds(timings.finalNotice),
      expiry: Duration.toSeconds(timings.expiry),
    }).toStrictEqual({ name: RecordingCaseTimings.ACCOUNT_CASE_TIMINGS, review: 20, finalNotice: 40, expiry: 60 });
  }),
);
