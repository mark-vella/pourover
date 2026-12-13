import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { ACCOUNT_RESOLUTION } from "@pourover/backend/onboarding/AccountStatus";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { RecordingOnboardingWorker } from "@pourover/backend/onboarding/recording/worker";
import type { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { Profile } from "@pourover/onboarding/Profile";
import { Step } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { reminderOffsets } from "../composeTestStack.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import NoUsersAuthWorker from "./account-resolution/auth.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverAccountResolution",
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const { auth, onboarding, api } = yield* Effect.all(
      {
        auth: AuthWorker,
        onboarding: OnboardingWorker,
        api: ApiWorker,
      },
      { concurrency: 1 },
    ).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway, Onboarding entry and account write adapter against an auth Worker whose Better Auth stores no user.
      Effect.provide(RecordingOnboardingWorker.pipe(Layer.provideMerge(NoUsersAuthWorker))),
    );

    const offsets = yield* reminderOffsetsBinding(reminderOffsets).pipe(Effect.orDie);
    const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

    yield* onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });

    yield* onboarding.bind`PUBLIC_APP_URL`({
      bindings: [{ type: "plain_text", name: "PUBLIC_APP_URL", text: "https://app.example.com" }],
    });

    yield* onboarding.bind`${ACCOUNT_RESOLUTION}`({
      bindings: [{ type: "plain_text", name: ACCOUNT_RESOLUTION, text: "record" }],
    });

    yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
    yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });

    return { gateway: api.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const ProgressBeforeAccountResolution = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "churned", "finishing", "completed"]),
  profile: Profile.pipe(Schema.optionalKey),
  termsAcceptedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  submittedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  next: Schema.Array(Step),
});

const FinishingBeforeAccountResolution = Schema.TaggedStruct("Finishing", {
  profile: Profile,
  termsAcceptedAt: Schema.DateTimeUtc,
  submittedAt: Schema.DateTimeUtc,
});

const decodeOldReply = Schema.decodeUnknownEffect(
  Schema.toCodecJson(Schema.Struct({ reply: ProgressBeforeAccountResolution })),
);

// A watch frame is a snapshot, `{ state, cursor }` (@alchemy.run/domain src/ReadRpcs.ts:27-28).
const decodeOldWatched = Schema.decodeUnknownEffect(
  Schema.toCodecJson(Schema.Struct({ state: FinishingBeforeAccountResolution })),
);

type FrameLog = globalThis.Array<RpcMessage.FromServerEncoded>;

const keepingFrames = (frames: FrameLog) =>
  Layer.effect(
    RpcClient.Protocol,
    Effect.gen(function* () {
      const protocol = yield* RpcClient.Protocol;

      return RpcClient.Protocol.of({
        ...protocol,
        run: (clientId, write) =>
          protocol.run(clientId, (message) =>
            Effect.sync(() => frames.push(message)).pipe(Effect.andThen(write(message))),
          ),
      });
    }),
  );

const clientAs = Effect.fnUntraced(function* (
  url: string,
  options: { readonly userId: string; readonly frames: FrameLog },
) {
  const http = yield* HttpClient.HttpClient;
  const cookie = `session=${options.userId}`;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", cookie));

  const sendsCookie = Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const open = yield* Socket.WebSocketConstructor;

      return (socketUrl: string) => open(socketUrl, { headers: { cookie } });
    }),
  ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));

  const protocol = yield* keepingFrames(options.frames).pipe(
    Layer.provide(Domain.protocolWebSocket(url)),
    Layer.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, withCookie), sendsCookie)),
    Layer.build,
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const writesOf = (gateway: string) =>
  HttpClient.get(`${gateway}/api/auth/account-writes`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))),
  );

const outcomeOf = (state: ClientOnboardingState | null) => {
  if (state === null) {
    return "none";
  }

  return Predicate.isTagged(state, "Finishing") ? state.accountWrite._tag : state._tag;
};

const chunkValues = (message: RpcMessage.FromServerEncoded) =>
  Predicate.isTagged(message, "Chunk") ? message.values : [];

const exits = (message: RpcMessage.FromServerEncoded) => (Predicate.isTagged(message, "Exit") ? [message] : []);

const profile = { displayName: "Gone", countryCode: "MT" } as const;

test(
  "records an account the auth Worker cannot onboard once through the gateway and the record binding, keeps it across requests, shows it on the watch, and old clients still decode it",
  Effect.gen(function* () {
    const { gateway } = yield* stack;
    const url = `${gateway}/api/onboarding/client`;
    const target = UserId.make("u-gone");
    const frames: FrameLog = [];
    const client = yield* clientAs(url, { userId: target, frames });
    const watched = yield* Ref.make<ReadonlyArray<string>>([]);

    yield* client
      .SaveProfile({ userId: target, profile })
      .pipe(
        Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
      );

    yield* client.ClientProgress.watch(target).pipe(
      Stream.runForEach((frame) => Ref.update(watched, Array.append(outcomeOf(frame.state)))),
      Effect.forkScoped,
    );

    yield* client.AcceptTerms({ userId: target });

    const first = yield* client.Submit({ userId: target });
    yield* client.Submit({ userId: target });

    yield* Ref.get(watched).pipe(
      Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: Array.contains("ResolutionRequired") }),
      Effect.timeout("30 seconds"),
    );

    const submittedAfterResolution = yield* client.Submit({ userId: target });
    const submitExitFrames = Array.flatMap(frames, exits);

    const freshClient = yield* clientAs(url, { userId: target, frames: [] });
    const saved = yield* freshClient.ClientProgress.get(target);
    const writes = yield* writesOf(gateway);
    const watchedOutcomes = yield* Ref.get(watched);

    const watchedValues = Array.flatMap(frames, chunkValues);
    const lastWatchedValue = yield* Effect.fromOption(Array.last(watchedValues));
    const lastSubmitReply = yield* Effect.fromOption(Array.last(submitExitFrames));
    const oldWatched = yield* decodeOldWatched(lastWatchedValue);
    const { exit } = lastSubmitReply;
    const oldReply = yield* decodeOldReply(Predicate.isTagged(exit, "Success") ? exit.value : exit);

    yield* Effect.logInfo("Account resolution").pipe(
      Effect.annotateLogs({ writes, watchedOutcomes, saved: outcomeOf(saved) }),
    );

    expect({
      replies: [
        first.reply.accountWrite,
        submittedAfterResolution.reply.accountWrite,
        submittedAfterResolution.reply.next,
      ],
      saved: outcomeOf(saved),
      writes,
      watchedLast: Array.last(watchedOutcomes),
      watchedResolutionOnce: Array.filter(watchedOutcomes, (outcome) => outcome === "ResolutionRequired").length,
      oldWatched: oldWatched.state._tag,
      oldReply: [oldReply.reply.state, oldReply.reply.next],
    }).toStrictEqual({
      replies: ["pending", "resolution-required", []],
      saved: "ResolutionRequired",
      writes: ["u-gone"],
      watchedLast: Option.some("ResolutionRequired"),
      watchedResolutionOnce: 1,
      oldWatched: "Finishing",
      oldReply: ["finishing", []],
    });
  }).pipe(Effect.scoped),
  { timeout: 90_000 },
);
