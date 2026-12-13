import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { DeleteClientAccount } from "../src/Client/DeleteClientAccount.command.ts";
import { MaintenanceCommandIdRefused } from "../src/Client/MaintenanceCommandId.middleware.ts";
import { ResolveAccountResolution } from "../src/Client/ResolveAccountResolution.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { ClientCommandIdRefused } from "../src/ClientCommandId.ts";
import { AuthenticationUnavailable, Unauthorized } from "../src/Session.middleware.ts";

// The RPC server encodes every answer with the request's `Rpc.exitSchema` through `Schema.toCodecJson`
// (effect src/rpc/RpcServer.ts:557, src/rpc/RpcSerialization.ts:41), and its JSON protocols write that value as JSON.
// These are the bytes the www-app and tools/client-maintenance decode.
const wireOf = <R extends Rpc.Any>(rpc: R) =>
  Schema.encodeEffect(rpc.pipe(Rpc.exitSchema, Schema.toCodecJson, Schema.fromJsonString));

const failureWith = (tag: string) => `{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"${tag}"}}]}`;

describe("the encoded exit of each middleware error", () => {
  it.effect("is the tag alone, as the www-app decodes it", () =>
    Effect.gen(function* () {
      const encode = wireOf(Submit.rpc);

      const unauthorized = yield* Unauthorized.make({}).pipe(Exit.fail, encode);
      const unavailable = yield* AuthenticationUnavailable.make({}).pipe(Exit.fail, encode);
      const refused = yield* ClientCommandIdRefused.make({}).pipe(Exit.fail, encode);

      expect({ unauthorized, unavailable, refused }).toStrictEqual({
        unauthorized: failureWith("Unauthorized"),
        unavailable: failureWith("AuthenticationUnavailable"),
        refused: failureWith("ClientCommandIdRefused"),
      });
    }),
  );

  it.effect("is the tag alone, as tools/client-maintenance decodes it", () =>
    Effect.gen(function* () {
      const refused = Exit.fail(MaintenanceCommandIdRefused.make({}));

      const resolution = yield* wireOf(ResolveAccountResolution.rpc)(refused);
      const deletion = yield* wireOf(DeleteClientAccount.rpc)(refused);

      expect({ resolution, deletion }).toStrictEqual({
        resolution: failureWith("MaintenanceCommandIdRefused"),
        deletion: failureWith("MaintenanceCommandIdRefused"),
      });
    }),
  );
});
