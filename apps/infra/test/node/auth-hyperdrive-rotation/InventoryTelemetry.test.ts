import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect, it } from "@effect/vitest";

import { InventoryFailed, hyperdriveConfig } from "../../auth-hyperdrive-rotation/Inventory.ts";
import { recordingTracer } from "./ScriptedPg.ts";

const credentialCanary = "inventory-credential-canary-154e";

const opaqueCanary = "inventory-opaque-canary-216a";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeJsonWithBigInts = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown, {
    replacer: (_key, value) => (Predicate.isBigInt(value) ? String(value) : value),
  }),
);

for (const mode of ["success", "status", "body", "Error cause", "string cause", "credentials"] as const) {
  describe(`rotation inventory telemetry ${mode}`, () => {
    it.effect("retains neither raw credentials nor foreign failures and preserves unrelated tracing", () =>
      Effect.gen(function* () {
        const { spans, tracer } = recordingTracer();

        const valid = yield* encodeJson({
          success: true,
          result: {
            id: "hd-synthetic",
            name: "synthetic",
            origin: { user: "runtime", host: "db.example", port: 5432 },
          },
        });

        const client = HttpClient.make((request) => {
          if (mode === "Error cause" || mode === "string cause") {
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  cause: mode === "Error cause" ? new Error(opaqueCanary) : opaqueCanary,
                }),
              }),
            );
          }

          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(mode === "success" ? valid : opaqueCanary, { status: mode === "status" ? 503 : 200 }),
            ),
          );
        });

        const exit = yield* hyperdriveConfig("hd-synthetic").pipe(
          Effect.withSpan("rotation.inventoryGate"),
          Effect.exit,
          Effect.provideService(
            Cloudflare.CloudflareEnvironment,
            mode === "credentials"
              ? Effect.die(new Error(opaqueCanary))
              : Effect.succeed({
                  type: "apiToken",
                  apiToken: Redacted.make(credentialCanary),
                  accountId: "synthetic-account",
                  source: { type: "env" },
                }),
          ),
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
          Effect.provideService(Tracer.Tracer, tracer),
        );

        expect(Exit.isSuccess(exit)).toBe(mode === "success");

        if (mode === "credentials" && Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).not.toHaveProperty("message", opaqueCanary);
          expect(Cause.squash(exit.cause)).toEqual(
            InventoryFailed.make({ operation: "get Hyperdrive config", status: null, phase: "credentials" }),
          );
          expect(Array.some(exit.cause.reasons, Cause.isDieReason)).toBe(true);
        }

        expect(Array.filter(spans, ({ name }) => name === "GET")).toEqual([]);

        const serialized = yield* encodeJsonWithBigInts({
          exit,
          spans: Array.map(spans, ({ name, attributes, status }) => ({
            name,
            attributes: Record.fromEntries(attributes),
            status,
          })),
        });

        expect(serialized).not.toContain(credentialCanary);
        expect(serialized).not.toContain(opaqueCanary);

        const ordinary = HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}"))),
        );

        const normal = yield* ordinary
          .get("https://ordinary.example/health")
          .pipe(Effect.provideService(Tracer.Tracer, tracer));

        expect(normal.status).toBe(200);
        expect(Array.filter(spans, ({ name }) => name === "GET")).toHaveLength(1);
      }),
    );
  });
}
