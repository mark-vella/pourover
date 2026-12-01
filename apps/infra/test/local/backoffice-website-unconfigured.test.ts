import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import { ownerEmail, password, postJson, ready, registered, send, setKeys, viaBinding } from "./backoffice/client.ts";
import { websiteStack } from "./backoffice/websiteStack.ts";

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = websiteStack("PouroverBackofficeWebsiteNoUrl", "withoutBackofficeUrl");

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

test(
  "with every Access input but no backoffice URL, the Website's API paths are unavailable and client sign-up still works",
  Effect.gen(function* () {
    const { gateway, probe, keys, website, edge, edgePublicJwk } = yield* stack;

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(send, ready);
    yield* ready(viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(send, ready);
    yield* HttpClientRequest.get(`${website}/`).pipe(send, ready);
    yield* HttpClientRequest.get(`${edge}/api/backoffice/me`).pipe(send, registered);

    const edgeKey = yield* decodeJson(edgePublicJwk);
    const keysBody = yield* encodeJson({ keys: [edgeKey] });

    yield* setKeys(keys, { mode: "keys", body: keysBody });

    const clientSignUp = yield* postJson(
      `${gateway}/api/auth/sign-up/email`,
      { email: "client@example.test", password, name: "Client" },
      { origin: gateway },
    ).pipe(
      Effect.retry({
        while: (error) => Predicate.isTagged(error, "HttpClientError"),
        schedule: Schedule.spaced("1 second"),
        times: 20,
      }),
    );

    const shell = yield* send(HttpClientRequest.get(`${edge}/`));

    const magicLink = yield* HttpClientRequest.post(`${edge}/api/auth/sign-in/magic-link`).pipe(
      HttpClientRequest.setHeaders({ origin: edge }),
      HttpClientRequest.bodyJson({ email: ownerEmail, callbackURL: `${edge}/` }),
      Effect.flatMap(send),
    );

    const me = yield* send(HttpClientRequest.get(`${edge}/api/backoffice/me`));

    expect({
      clientSignUp: clientSignUp.status,
      shell: shell.status,
      magicLink: `${magicLink.status} ${magicLink.text}`,
      me: `${me.status} ${me.text}`,
    }).toStrictEqual({
      clientSignUp: 200,
      shell: 200,
      magicLink: "503 ",
      me: '503 {"_tag":"BackofficeUnavailable"}',
    });
  }),
  { timeout: 120_000 },
);
