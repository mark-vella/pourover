import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { expect, it } from "@effect/vitest";

import { ClientCommandId, isOwnedBy, makeClientCommandId } from "../src/ClientCommandId.ts";
import { UserId } from "../src/UserId.ts";

const sam = UserId.make("u-sam");

const decode = Schema.decodeUnknownOption(ClientCommandId);

it.effect("an id the app mints for a client is one that client owns, and no other actor does", () =>
  Effect.gen(function* () {
    const first = yield* makeClientCommandId(sam);
    const second = yield* makeClientCommandId(sam);

    expect({
      namesTheOwnerThenAUuidV4: /^u-sam:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        first,
      ),
      decodes: Option.isSome(decode(first)),
      fresh: first !== second,
      owner: isOwnedBy({ userId: "u-sam", role: "client", status: "created" }, first),
      anotherClient: isOwnedBy({ userId: "u-alex", role: "client", status: "created" }, first),
      superadminWithTheSameId: isOwnedBy({ userId: "u-sam", role: "superadmin", status: "created" }, first),
    }).toStrictEqual({
      namesTheOwnerThenAUuidV4: true,
      decodes: true,
      fresh: true,
      owner: true,
      anotherClient: false,
      superadminWithTheSameId: false,
    });
  }),
);

it("decodes only an owner, a colon and a lowercase UUID v4", () => {
  const uuid = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";

  expect(
    Array.map(
      [`u-sam:${uuid}`, `:${uuid}`, "u-sam:", "churn:1", `u-sam:${String.toUpperCase(uuid)}`, `u-sam:${uuid}:1`],
      (id) => Option.isSome(decode(id)),
    ),
  ).toStrictEqual([true, false, false, false, false, false]);
});
