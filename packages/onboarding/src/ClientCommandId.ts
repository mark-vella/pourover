import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import type { Actor } from "@pourover/auth/Identity";

import type { UserId } from "./UserId.ts";

const UUID_V4_SUFFIX = /:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A `commandId` a client may send: the sender's own `userId`, a colon, then a lowercase UUID v4. */
export const ClientCommandId = Schema.String.check(Schema.isPattern(new RegExp(`^.+${UUID_V4_SUFFIX.source}`))).pipe(
  Schema.brand("ClientCommandId"),
);

export type ClientCommandId = typeof ClientCommandId.Type;

export class ClientCommandIdRefused extends Schema.TaggedError<
  ClientCommandIdRefused,
  { readonly brand: unique symbol }
>()(
  "ClientCommandIdRefused",
  {},
  {
    httpApiStatus: 403,
    description:
      "Returned when the request's commandId is not a client command id the signed-in client owns; nothing runs.",
  },
) {}

export const isOwnedBy = (actor: Actor, commandId: ClientCommandId): boolean =>
  actor.role === "client" && String.replace(UUID_V4_SUFFIX, "")(commandId) === actor.userId;

const HEX_DIGITS = "0123456789abcdef";

const randomDigit = (from: number, to: number) =>
  Effect.map(Random.nextIntBetween(from, to, { halfOpen: true }), (digit) =>
    String.charAt(HEX_DIGITS, digit).pipe(Option.getOrElse(() => "")),
  );

const randomHex = (count: number) =>
  Effect.map(
    Effect.all(
      Array.makeBy(count, () => randomDigit(0, 16)),
      { concurrency: 1 },
    ),
    Array.join(""),
  );

export const makeClientCommandId = Effect.fnUntraced(function* (userId: UserId) {
  const timeLow = yield* randomHex(8);
  const timeMid = yield* randomHex(4);
  const timeHigh = yield* randomHex(3);
  const variant = yield* randomDigit(8, 12);
  const clockSeq = yield* randomHex(3);
  const node = yield* randomHex(12);

  return ClientCommandId.make(`${userId}:${timeLow}-${timeMid}-4${timeHigh}-${variant}${clockSeq}-${node}`);
});
