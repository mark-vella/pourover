import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import { describe, expect, it } from "@effect/vitest";

import { ProbeFailure, resultBody, sqlProbeOver } from "../../auth-hyperdrive-rotation/Probe.ts";
import { type Answer, recordingTracer, scriptedPg, secretCanary, spansNamed } from "./ScriptedPg.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const probeAnswering = (answer: (text: string) => Answer) => {
  const { client } = scriptedPg(answer);

  return sqlProbeOver(Effect.succeed(() => client));
};

const identityOf = (answer: (text: string) => Answer) =>
  Effect.result(probeAnswering(answer).identity).pipe(Effect.map(resultBody));

describe("rotation fixture SQL probe", () => {
  it.effect("answers the identity as the session's users", () =>
    Effect.gen(function* () {
      const body = yield* identityOf(() => ({
        rows: [{ current_user: "pscale_api_a", session_user: "pscale_api_a" }],
      }));

      expect(body).toStrictEqual({ ok: { currentUser: "pscale_api_a", sessionUser: "pscale_api_a" } });
    }),
  );

  it.effect("answers a refused identity query as a typed failure", () =>
    Effect.gen(function* () {
      const body = yield* identityOf(() => ({ sqlstate: "08006" }));

      expect(body).toStrictEqual({
        failed: ProbeFailure.make({ tag: "Rotation.ProbeQueryFailed", step: "identity", sqlstate: "08006" }),
      });
    }),
  );

  it.effect("answers a malformed identity row as its own typed failure", () =>
    Effect.gen(function* () {
      const body = yield* identityOf(() => ({ rows: [{ current_user: 7, session_user: secretCanary }] }));
      const serialized = yield* encodeJson(body);

      expect(body).toStrictEqual({
        failed: ProbeFailure.make({ tag: "Rotation.ProbeRowMalformed", step: "identity", sqlstate: null }),
      });
      expect(serialized).not.toContain(secretCanary);
    }),
  );

  it.effect("traces each Worker query and rollback by its step, without SQL or secret values", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer();

      const read = yield* probeAnswering((text) =>
        String.startsWith("select")(text) ? { sqlstate: "42501" } : { rows: [] },
      ).protectedRead.pipe(Effect.provideService(Tracer.Tracer, tracer));

      const traced = spansNamed(spans, "Rotation.probeSql");
      const serialized = yield* encodeJson(traced);

      expect(read).toBe("42501");
      expect(Array.map(traced, ({ attributes }) => attributes)).toStrictEqual([
        { step: "protected:begin" },
        { step: "protected" },
        { step: "protected:rollback" },
      ]);
      expect(Array.map(traced, ({ ended }) => (ended === "succeeded" ? ended : "failed"))).toStrictEqual([
        "succeeded",
        "failed",
        "succeeded",
      ]);
      expect(serialized).not.toContain(secretCanary);
      expect(serialized).not.toContain("verification");
    }),
  );
});
