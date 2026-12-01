import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { assert, describe, expect, it } from "@effect/vitest";

import { InventoryFailed, listedObjects } from "../domain-placement/Inventory.ts";

const readObjects = (info: Schema.Json) =>
  listedObjects("synthetic-namespace").pipe(
    Effect.exit,
    Effect.provideService(
      Cloudflare.Credentials,
      Effect.succeed({
        type: "apiToken",
        apiBaseUrl: "https://synthetic.example/client/v4",
        apiToken: Redacted.make("synthetic-credential"),
      }),
    ),
    Effect.provideService(
      Cloudflare.CloudflareEnvironment,
      Effect.succeed({
        type: "apiToken",
        apiToken: Redacted.make("synthetic-credential"),
        accountId: "synthetic-account",
        source: { type: "env" },
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
          success: true,
          result: [{ id: "native-id", hasStoredData: true }],
          result_info: info,
        }).pipe(
          Effect.orDie,
          Effect.map((text) => HttpClientResponse.fromWeb(request, new Response(text, { status: 200 }))),
        ),
      ),
    ),
  );

describe("placement object listing", () => {
  for (const [label, info] of [
    ["SDK cursor", { cursors: { after: "another-page" } }],
    ["legacy cursor", { cursor: "another-page" }],
    ["SDK cursor beside empty legacy cursor", { cursor: "", cursors: { after: "another-page" } }],
  ] as const) {
    it.effect(`refuses an incomplete ${label} response`, () =>
      Effect.gen(function* () {
        const exit = yield* readObjects(info);
        // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- assert's asserts signature narrows exit for the lines below only when called directly; exit.pipe(Exit.isFailure, assert) loses that narrowing
        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toEqual(
          InventoryFailed.make({
            route: "/workers/durable_objects/namespaces/synthetic-namespace/objects",
            reason: "pagination",
            status: 200,
          }),
        );
      }),
    );
  }

  for (const info of [null, {}, { cursor: "", cursors: { after: "" } }, { cursor: null, cursors: null }]) {
    // oxlint-disable-next-line effecttsgo/global-json -- vitest takes the test name as a string while it collects the suite, before any Effect runs
    it.effect(`returns entries when no further page is advertised: ${JSON.stringify(info)}`, () =>
      Effect.gen(function* () {
        const exit = yield* readObjects(info);
        expect(exit).toEqual(Exit.succeed([{ id: "native-id", hasStoredData: true }]));
      }),
    );
  }
});
