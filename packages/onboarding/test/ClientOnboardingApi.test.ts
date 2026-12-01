import * as Array from "effect/Array";
import * as Rpc from "effect/rpc/Rpc";

import { expect, it } from "@effect/vitest";

import { ClientOnboardingApi } from "../src/ClientOnboardingApi.api.ts";
import { Session } from "../src/Session.middleware.ts";

const runsSession = (rpc: Rpc.Any): boolean => {
  if (!Rpc.isRpc(rpc)) {
    return false;
  }

  const middlewares: ReadonlySet<unknown> = rpc.middlewares;

  return middlewares.has(Session);
};

it("a client reaches only its own commands and reads, and every one of them runs Session", () => {
  const requests = Array.fromIterable(ClientOnboardingApi.group.requests.values());

  expect({
    requests: Array.map(requests, (rpc) => rpc._tag),
    withoutSession: Array.map(
      Array.filter(requests, (rpc) => !runsSession(rpc)),
      (rpc) => rpc._tag,
    ),
  }).toStrictEqual({
    requests: [
      "StartOnboarding",
      "SaveProfile",
      "AcceptTerms",
      "Submit",
      "StopReminders",
      "DeleteAccount",
      "ClientProgress.get",
      "ClientProgress.watch",
      "ClientProgress.events",
      "ClientProgress.list",
      "ClientProgress.snapshot",
    ],
    withoutSession: [],
  });
});
