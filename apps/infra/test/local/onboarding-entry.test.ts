import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { RecordingOnboardingWorker } from "@pourover/backend/onboarding/recording/worker";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { reminderOffsets } from "../composeTestStack.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import StubAuthWorker from "./www-app/auth/worker.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverOnboardingEntry",
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const { onboarding, api } = yield* Effect.all(
      { onboarding: OnboardingWorker, api: ApiWorker },
      { concurrency: 1 },
    ).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway and Onboarding entry against a stub auth Worker, as composeAuth builds them against the real one.
      Effect.provide(RecordingOnboardingWorker.pipe(Layer.provideMerge(StubAuthWorker))),
    );

    const offsets = yield* reminderOffsetsBinding(reminderOffsets).pipe(Effect.orDie);
    const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

    yield* onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });

    yield* onboarding.bind`PUBLIC_APP_URL`({
      bindings: [{ type: "plain_text", name: "PUBLIC_APP_URL", text: "https://app.example.com" }],
    });

    yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });

    return { gateway: api.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const clientAs = Effect.fnUntraced(function* (url: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${userId}`));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(url).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

test(
  "the real recording Onboarding entry boots and answers a read and a command as RPC through the gateway",
  Effect.gen(function* () {
    const { gateway } = yield* stack;
    const ada = UserId.make("u-entry-ada");
    const client = yield* clientAs(`${gateway}/api/onboarding/client`, ada);

    // workerd may still be starting the Onboarding Worker when the stack reports done, and its local registry answers
    // the gateway's binding with a 503 until it runs.
    const read = yield* client.ClientProgress.get(ada).pipe(
      Effect.retry({
        while: (error) =>
          Predicate.isTagged(error, "RpcClientError") || Predicate.isTagged(error, "AuthenticationUnavailable"),
        schedule: Schedule.spaced("1 second"),
        times: 20,
      }),
    );

    const started = yield* client.StartOnboarding({ userId: ada });

    expect({ read, started: [started.reply.state, started.reply.next] }).toStrictEqual({
      read: null,
      started: ["in-progress", ["profile"]],
    });
  }),
  { timeout: 60_000 },
);
