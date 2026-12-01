import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { expect, it } from "@effect/vitest";

import { MaintenanceRequestId, maintenanceCommandIdOf } from "../src/Client/MaintenanceRequestId.ts";
import { ClientCommandId, isOwnedBy } from "../src/ClientCommandId.ts";

const uuid = "00000000-0000-4000-8000-000000000000";

const decodeClientCommandId = Schema.decodeUnknownOption(ClientCommandId);

const decodeRequestId = Schema.decodeUnknownOption(MaintenanceRequestId);

it("sends a request under a commandId no client owns, even one whose user id is maintenance:v1", () => {
  const commandId = maintenanceCommandIdOf(MaintenanceRequestId.make(uuid));
  const hostile = { userId: "maintenance:v1", role: "client", status: "created" } as const;

  expect({
    commandId,
    isClientCommandId: Option.isSome(decodeClientCommandId(commandId)),
    withoutSentinelOwnedByHostile: Option.map(decodeClientCommandId(`maintenance:v1:${uuid}`), (id) =>
      isOwnedBy(hostile, id),
    ),
  }).toStrictEqual({
    commandId: "maintenance:v1:00000000-0000-4000-8000-000000000000:request",
    isClientCommandId: false,
    withoutSentinelOwnedByHostile: Option.some(true),
  });
});

it("accepts only a lowercase UUID v4 as a request id", () => {
  expect(
    Array.map(
      [
        uuid,
        "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
        "0F8B1C2D-3E4F-4A5B-8C6D-7E8F9A0B1C2D",
        "0f8b1c2d-3e4f-1a5b-8c6d-7e8f9a0b1c2d",
        "0f8b1c2d-3e4f-4a5b-7c6d-7e8f9a0b1c2d",
        `${uuid}0`,
        ` ${uuid}`,
        `maintenance:v1:${uuid}:request`,
        "retry-1",
        "",
      ],
      (id) => Option.isSome(decodeRequestId(id)),
    ),
  ).toStrictEqual([true, true, false, false, false, false, false, false, false, false]);
});
