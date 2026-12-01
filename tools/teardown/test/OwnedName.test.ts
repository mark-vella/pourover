import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { describe, expect, it } from "@effect/vitest";

import {
  Attribution,
  type OwnedStack,
  isOwnStackName,
  knownStage,
  parseHostedName,
  parseOwnedName,
} from "../src/OwnedName.ts";
import { stacks, suffix } from "./support/catalogue.ts";

const queueStacks: ReadonlyArray<OwnedStack> = [
  {
    name: "PvQueue",
    stages: ["dev"],
    standingStages: [],
    resources: [
      { type: "Cloudflare.Worker", id: "Onboarding" },
      { type: "Cloudflare.Worker", id: "OnboardingQueue" },
    ],
  },
];

describe("parseOwnedName", () => {
  it.effect("reads a generated Worker name back into its stack, logical id, stage and instance", () =>
    Effect.sync(() => {
      const read = parseOwnedName({
        type: "Cloudflare.Worker",
        name: `pvauthtest-onboarding-t0a1b2-${suffix}`,
        stacks,
      });

      expect(read).toStrictEqual(
        Attribution.Owned({ stack: "PvAuthTest", id: "Onboarding", stage: "t0a1b2", instance: suffix }),
      );
    }),
  );

  it.effect("gives the name to the longest declared id, so a shorter id never takes its stage", () =>
    Effect.sync(() => {
      const read = parseOwnedName({
        type: "Cloudflare.Worker",
        name: `pvqueue-onboardingqueue-dev-${suffix}`,
        stacks: queueStacks,
      });

      expect(read).toStrictEqual(
        Attribution.Owned({ stack: "PvQueue", id: "OnboardingQueue", stage: "dev", instance: suffix }),
      );
    }),
  );

  it.effect("keeps a stage that Alchemy spelled with a dash, as live_mark becomes live-mark", () =>
    Effect.sync(() => {
      const read = parseOwnedName({
        type: "Cloudflare.R2.Bucket",
        name: `pourovergithub-demos-live-mark-${suffix}`,
        stacks,
      });

      expect(read).toStrictEqual(
        Attribution.Owned({ stack: "PouroverGithub", id: "Demos", stage: "live-mark", instance: suffix }),
      );
    }),
  );

  it.effect("reads a KV title in its own case, and only in it", () =>
    Effect.sync(() => {
      const kept = parseOwnedName({
        type: "Cloudflare.KV.Namespace",
        name: `PvAuthTest-MailRecords-dev-${suffix}`,
        stacks,
      });

      const lowered = parseOwnedName({
        type: "Cloudflare.KV.Namespace",
        name: `pvauthtest-mailrecords-dev-${suffix}`,
        stacks,
      });

      expect(kept).toStrictEqual(
        Attribution.Owned({ stack: "PvAuthTest", id: "MailRecords", stage: "dev", instance: suffix }),
      );
      expect(lowered).toStrictEqual(Attribution.Unattributed());
    }),
  );

  it.effect.each([
    ["a cut name", "pouroverclientmaintenancedrillctpih72jv6ow5a6vxqqu3fwk"],
    ["no instance suffix", "pvauthtest-auth-dev"],
    ["a suffix outside base32", "pvauthtest-auth-dev-0123456789abcdef"],
    ["an id the catalogue does not declare", `pvauthtest-mailer-dev-${suffix}`],
    ["no stage", `pvauthtest-auth-${suffix}`],
    ["a name of a test stack the catalogue lacks", `pvnewsuite-auth-dev-${suffix}`],
  ] as const)("calls %s of ours unattributed", ([, name]) =>
    Effect.sync(() => {
      expect(parseOwnedName({ type: "Cloudflare.Worker", name, stacks })).toStrictEqual(Attribution.Unattributed());
    }),
  );

  it.effect.each([["acme-api"], [`globex-auth-dev-${suffix}`], ["alchemy-state-store"]] as const)(
    "does not claim %s",
    ([name]) =>
      Effect.sync(() => {
        expect(parseOwnedName({ type: "Cloudflare.Worker", name, stacks })).toStrictEqual(Attribution.Foreign());
      }),
  );

  it.effect("reads a branch only under a stack and id it declares, so another database's main is foreign", () =>
    Effect.sync(() => {
      expect(parseOwnedName({ type: "Planetscale.PostgresBranch", name: "main", stacks })).toStrictEqual(
        Attribution.Foreign(),
      );
    }),
  );
});

describe("parseHostedName", () => {
  it.effect("gives a hosted object to the Worker that hosts it", () =>
    Effect.sync(() => {
      const read = parseHostedName({
        host: Option.some(`pvauthtest-onboarding-t0a1b2-${suffix}`),
        stacks,
      });

      expect(read).toStrictEqual(
        Attribution.Owned({ stack: "PvAuthTest", id: "Onboarding", stage: "t0a1b2", instance: suffix }),
      );
    }),
  );

  it.effect("calls a hosted object with no readable host unattributed, and one hosted by another project foreign", () =>
    Effect.sync(() => {
      const unhosted = parseHostedName({ host: Option.none(), stacks });
      const theirs = parseHostedName({ host: Option.some("acme-api"), stacks });

      expect([unhosted, theirs]).toStrictEqual([Attribution.Unattributed(), Attribution.Foreign()]);
    }),
  );
});

describe("isOwnStackName", () => {
  it.effect("claims every stack of ours in the state store, listed or not, and no other project's", () =>
    Effect.sync(() => {
      const read = Array.map(["Pourover", "PvAuthTest", "PvNewSuite", "PouroverAuthTest", "Acme", "globex"], (name) => [
        name,
        isOwnStackName({ name, stacks }),
      ]);

      expect(read).toStrictEqual([
        ["Pourover", true],
        ["PvAuthTest", true],
        ["PvNewSuite", true],
        ["PouroverAuthTest", true],
        ["Acme", false],
        ["globex", false],
      ]);
    }),
  );
});

describe("knownStage", () => {
  it.effect.each([
    ["prod", Option.some("prod")],
    ["live_mark", Option.some("live_mark")],
    ["live-mark", Option.some("live_mark")],
    ["t0a1b2", Option.some("t0a1b2")],
    ["nope", Option.none()],
    ["", Option.none()],
  ] as const)("reads %s back into %s", ([stage, expected]) =>
    Effect.sync(() => {
      expect(knownStage({ stage, stacks })).toStrictEqual(expected);
    }),
  );
});
