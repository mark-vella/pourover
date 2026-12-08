import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { fakeDurableObjectState } from "./fakeDurableObjectState.ts";

const review =
  "An Alchemy internal that apps/backend/test/support/InProcessCloudflare.ts or fakeDurableObjectState.ts fakes " +
  "has changed. Read the installed file this case names, change the fake to match what workerd and Cloudflare now " +
  "do, and run apps/backend/test/support/InProcessCloudflare.test.ts. Do not edit the expected value here to match " +
  "without changing the fake.";

/** The installed, built file Node runs for `specifier`, or a file beside it. */
const installed = Effect.fnUntraced(function* (specifier: string, beside?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(new URL(import.meta.resolve(specifier)));

  return yield* fs.readFileString(beside === undefined ? file : path.join(path.dirname(file), beside));
});

const sortedUnique = (members: ReadonlyArray<string>) => Array.sort(Array.dedupe(members), String.Order);

/** Every member read off `receiver` in `source`, as `receiver.member`. */
const membersOf = (receiver: string, source: string) =>
  sortedUnique(
    Array.map(
      Array.fromIterable(String.matchAll(new RegExp(`\\b${receiver}\\.([A-Za-z]+)`, "gu"))(source)),
      ([, member]) => member ?? "",
    ),
  );

describe("the in-process Cloudflare host's fakes", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("implement every native state and storage member Alchemy's workerd wrappers call", () =>
      Effect.gen(function* () {
        const sources = yield* Effect.forEach(
          [
            "alchemy/Workers/Workerd/AlarmCallback",
            "alchemy/Workers/Workerd/DurableObjectStorage",
            "alchemy/Workers/Workerd/DurableObjectState",
            "alchemy/Workers/Workerd/DurableObjectAlarmStorage",
            "alchemy/Workers/Workerd/DurableObjectBridge",
            "alchemy/Workers/DurableObjectBridge",
          ],
          (specifier) => installed(specifier),
          { concurrency: 1 },
        );

        const source = Array.join(sources, "\n");

        const fake = fakeDurableObjectState("guard", {
          alarmSet: () => undefined,
          gateDied: () => undefined,
          storageFailed: () => undefined,
          later: () => undefined,
          waitUntil: () => undefined,
        });

        fake.close();

        // The Domain host on Cloudflare never reaches these: it accepts no WebSocket here, reads no bookmark or
        // synchronous KV. `raw` is the Effect wrapper's own field, not a native member.
        const unreachedState = [
          "acceptWebSocket",
          "container",
          "getHibernatableWebSocketEventTimeout",
          "getTags",
          "getWebSocketAutoResponse",
          "getWebSocketAutoResponseTimestamp",
          "raw",
          "setHibernatableWebSocketEventTimeout",
          "setWebSocketAutoResponse",
        ];

        const unreachedStorage = ["getBookmarkForTime", "getCurrentBookmark", "kv", "onNextSessionRestoreBookmark"];

        expect(
          {
            state: Array.difference(
              Array.difference(membersOf("state", source), unreachedState),
              Record.keys(fake.native),
            ),
            storage: Array.difference(
              Array.difference(
                sortedUnique([...membersOf("storage", source), ...membersOf("txn", source)]),
                unreachedStorage,
              ),
              [...Record.keys(fake.native.storage), "rollback"],
            ),
          },
          review,
        ).toStrictEqual({ state: [], storage: [] });
      }),
    );

    withFiles.effect("give the Worker every member Alchemy's declare paths and Domain's backfill read", () =>
      Effect.gen(function* () {
        const workerMembers = Effect.fnUntraced(function* (specifier: string) {
          const source = yield* installed(specifier);

          return membersOf("worker", String.replaceAll(/\/\*.*?\*\//gsu, "")(source));
        });

        const durableObject = yield* workerMembers("@alchemy.run/cloudflare/Workers/DurableObject");
        const backfill = yield* workerMembers("@alchemy.run/domain/Cloudflare");
        const workflow = yield* workerMembers("@alchemy.run/cloudflare/Workflows/Workflow");

        expect({ durableObject, backfill, workflow }, review).toStrictEqual({
          durableObject: ["bind", "durableObjectNamespaces", "export"],
          backfill: ["workerName"],
          workflow: ["bind", "export", "workerName"],
        });
      }),
    );

    withFiles.effect("build each object with the bridge options Cloudflare's own bridge passes", () =>
      Effect.gen(function* () {
        const source = yield* installed("@alchemy.run/cloudflare/Workers/DurableObjectBridge");
        const options = /makeWorkerdBridge\(DurableObject, \{(.*?)\n {4}\}\);/su.exec(source)?.[1] ?? "";

        expect(
          Array.map(Array.fromIterable(String.matchAll(/^ {8}(\w+):/gmu)(options)), ([, option]) => option),
          review,
        ).toStrictEqual(["getExport", "services", "rpcArgs"]);
        expect(
          {
            services: String.includes("Context.make(DurableObjectState, fromDurableObjectState(state))")(options),
            rpcArgs: String.includes("rpcArgs: takeRpcTraceContext,")(options),
          },
          review,
        ).toStrictEqual({ services: true, rpcArgs: true });
      }),
    );

    withFiles.effect(
      "route each object by its native name, declare only the old classes the Worker binds, and build the Worker's telemetry into each event",
      () =>
        Effect.gen(function* () {
          const router = yield* installed("@alchemy.run/domain/Cloudflare", "Router.js");
          const domainClass = yield* installed("@alchemy.run/domain/Cloudflare", "DomainClass.js");
          const bridge = yield* installed("alchemy/Workers/DurableObjectBridge");

          expect(
            {
              routedByName: String.includes("const parsed = parseName(state.id?.name);")(router),
              boundAtRuntime: String.includes("const kept = globalThis.__ALCHEMY_RUNTIME__")(domainClass),
              keptByBinding: String.includes("legacy.filter(({ binding }) => shared.env?.[binding] !== undefined)")(
                domainClass,
              ),
              eventTelemetry: String.includes("buildEventTelemetry(context, scope, telemetry())")(bridge),
            },
            review,
          ).toStrictEqual({ routedByName: true, boundAtRuntime: true, keptByBinding: true, eventTelemetry: true });
        }),
    );

    withFiles.effect("strip the trace context a stub appends as Alchemy's internal takeRpcTraceContext does", () =>
      Effect.gen(function* () {
        const source = yield* installed(
          "@alchemy.run/cloudflare/Workers/DurableObjectBridge",
          "internal/RpcTraceContext.js",
        );

        expect(
          {
            key: String.includes('const TRACEPARENT_KEY = "~alchemy/traceparent";')(source),
            single: String.includes("Object.keys(value).length === 1")(source),
            parent: String.includes(
              "HttpTraceContext.w3c(Headers.fromRecordUnsafe({ traceparent: last[TRACEPARENT_KEY] }))",
            )(source),
          },
          review,
        ).toStrictEqual({ key: true, single: true, parent: true });
      }),
    );

    withFiles.effect("select Alchemy's runtime phase through ALCHEMY_PHASE", () =>
      Effect.gen(function* () {
        const source = yield* installed("alchemy/Phase");

        expect(
          {
            name: String.includes('Config.String("ALCHEMY_PHASE")')(source),
            runtime: String.includes('value !== "runtime"')(source),
          },
          review,
        ).toStrictEqual({ name: true, runtime: true });
      }),
    );
  });
});
