import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";

import {
  editUser,
  ownerEmail,
  password,
  postJson,
  ready,
  send,
  setKeys,
  viaBinding,
} from "../test/local/backoffice/client.ts";
import { websiteStack } from "../test/local/backoffice/websiteStack.ts";
import { destroyUnlessKept } from "../test/Scenario.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Alchemy.localState(),
  dev: true,
});

const Stack = websiteStack("PouroverBackofficeCapture", "edge");

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const Json = Schema.fromJsonString(Schema.Unknown);

const captureFile = Config.String("BACKOFFICE_CAPTURE_FILE");

const holdFor = Config.withDefault(Config.Number("BACKOFFICE_CAPTURE_MINUTES"), 30);

test(
  "serves the backoffice behind the fixture Access edge until the capture file is deleted",
  Effect.gen(function* () {
    const { gateway, probe, keys, website, edge, edgePublicJwk } = yield* stack;
    const fs = yield* FileSystem.FileSystem;
    const file = yield* captureFile;
    const minutes = yield* holdFor;

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(send, ready);
    yield* ready(viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(send, ready);
    const jwk = yield* Schema.decodeEffect(Json)(edgePublicJwk);
    const jwks = yield* Schema.encodeEffect(Json)({ keys: [jwk] });
    yield* setKeys(keys, { mode: "keys", body: jwks });
    yield* HttpClientRequest.get(`${edge}/api/backoffice/me`).pipe(send, ready);

    yield* postJson(
      `${gateway}/api/auth/sign-up/email`,
      { email: ownerEmail, password, name: "Owner" },
      { origin: gateway },
    ).pipe(
      Effect.retry({
        while: (error) => Predicate.isTagged(error, "HttpClientError"),
        schedule: Schedule.spaced("1 second"),
        times: 20,
      }),
    );

    yield* editUser(probe, { email: ownerEmail, user: { role: "superadmin", emailVerified: true } });
    const urls = yield* Schema.encodeEffect(Json)({ gateway, probe, keys, website, edge });
    yield* fs.writeFileString(file, urls);

    yield* fs
      .exists(file)
      .pipe(
        Effect.repeat({ while: (exists) => exists, schedule: Schedule.spaced("2 seconds") }),
        Effect.timeout(Duration.minutes(minutes)),
        Effect.ignore,
      );
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this harness is the entry point that writes and watches the capture file; it provides Node's file system there.
  }).pipe(Effect.provide(NodeServices.layer)),
  { timeout: 60 * 60_000 },
);
