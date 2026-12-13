import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Rpc from "effect/rpc/Rpc";

import { expect, it } from "@effect/vitest";

import { MaintenanceCommandId } from "../src/Client/MaintenanceCommandId.middleware.ts";
import { ClientMaintenanceApi } from "../src/ClientMaintenanceApi.api.ts";
import { ClientMaintenanceDeletionApi } from "../src/ClientMaintenanceDeletionApi.api.ts";

// The RPC server wraps each middleware around the ones before it, so the last one runs first
// (effect src/rpc/RpcServer.ts:620-623).
const firstMiddleware = (rpc: Rpc.Any): Option.Option<unknown> =>
  Rpc.isRpc(rpc) ? Array.last(Array.fromIterable<unknown>(rpc.middlewares)) : Option.none();

it("the owner reaches only the account resolution, never a scheduled case timer", () => {
  expect(Array.map(Array.fromIterable(ClientMaintenanceApi.group.requests.values()), (rpc) => rpc._tag)).toStrictEqual([
    "ResolveAccountResolution",
  ]);
});

it("the owner's deletion surface serves only the deletion request", () => {
  expect(
    Array.map(Array.fromIterable(ClientMaintenanceDeletionApi.group.requests.values()), (rpc) => rpc._tag),
  ).toStrictEqual(["DeleteClientAccount"]);
});

it("every maintenance request checks its command id before any other middleware runs", () => {
  const requests = [
    ...ClientMaintenanceApi.group.requests.values(),
    ...ClientMaintenanceDeletionApi.group.requests.values(),
  ];

  expect(Array.map(requests, firstMiddleware)).toStrictEqual([
    Option.some(MaintenanceCommandId),
    Option.some(MaintenanceCommandId),
  ]);
});
