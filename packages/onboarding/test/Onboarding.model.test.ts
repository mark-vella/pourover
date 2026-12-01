import * as Array from "effect/Array";

import { describe, expect, it } from "@effect/vitest";

import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { Onboarding } from "../src/Onboarding.model.ts";

const readsClientOnboarding = <Source>(from: Source | ReadonlyArray<Source>) =>
  Array.some(Array.ensure(from), (source) => source === ClientOnboarding);

const failing = (checks: ReadonlyArray<readonly [boolean, string]>) =>
  Array.flatMap(checks, ([fails, problem]) => (fails ? [problem] : []));

// CaseStore erases and seeds every view of the model and purges every policy's inbox but CaseErasure's, and reapply
// reads every reader's high-water (`erasedViews` and `purgedPolicies` in `apps/backend/src/onboarding/CaseStore.ts`).
// The patched host dies for a shape it cannot erase (`purgeInbox`, `seenThrough`, `eraseView` and `seedView` in
// `@alchemy.run/domain/src/DurableObjects.ts`, as patched), and a policy delivery that dies is redelivered forever, so
// a deletion never reaches DeleteAuthUser. A projection that reads the aggregate keeps a copy no erase reaches.
const unerasableViews = Array.flatMap(Onboarding.definitions.views, ({ viewName, definition }) => {
  const mirrors =
    definition.from.length === 1 && definition.from[0] === ClientOnboarding && definition.key === ClientOnboarding;

  return failing([
    [!mirrors, `view ${viewName} reads more than ClientOnboarding or is not keyed by it`],
    // The patched `eraseView` dies unless `events` is declared and empty, so a view that leaves it out fails too.
    [definition.events === undefined, `view ${viewName} leaves out events, which the patched eraseView refuses`],
    [Array.isReadonlyArrayNonEmpty(definition.events ?? []), `view ${viewName} emits events`],
    [definition.state !== ClientOnboarding.definition.state, `view ${viewName} holds a state of its own`],
  ]);
});

const unerasablePolicies = Array.flatMap(Onboarding.definitions.policies, ({ policyName, definition }) =>
  definition.key === undefined ? [] : [`policy ${policyName} is keyed`],
);

// A stream is written only by projections, so a projection that reads the aggregate is the one way a copy starts.
const copyingProjections = Array.flatMap(Onboarding.definitions.projections, ({ projectionName, definition }) =>
  readsClientOnboarding(definition.from) ? [`projection ${projectionName} reads ClientOnboarding`] : [],
);

describe("every reader of the Onboarding model is a shape the erase handles", () => {
  it("reads ClientOnboarding through at least one view and one policy, so the checks below see the model", () => {
    expect({
      views: Array.some(Onboarding.definitions.views, ({ definition }) => readsClientOnboarding(definition.from)),
      policies: Array.some(Onboarding.definitions.policies, ({ definition }) => readsClientOnboarding(definition.from)),
    }).toStrictEqual({ views: true, policies: true });
  });

  it("has only views that mirror ClientOnboarding alone, keyed by it, with no events of their own", () => {
    expect(unerasableViews).toStrictEqual([]);
  });

  it("has only unkeyed policies, whose inboxes and seen markers the erase reads by source", () => {
    expect(unerasablePolicies).toStrictEqual([]);
  });

  it("has no projection that copies ClientOnboarding's events", () => {
    expect(copyingProjections).toStrictEqual([]);
  });
});
