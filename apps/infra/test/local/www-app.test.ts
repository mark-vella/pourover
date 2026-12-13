import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { compatibility } from "@pourover/backend/compatibility";
import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import { WwwApp } from "@pourover/www-app/binding";

import { destroyUnlessKept } from "../Scenario.ts";
import { resolvedWorkers } from "./resolvedWorkers.ts";
import StubAuthWorker from "./www-app/auth/worker.ts";
import { awaitAppReady } from "./www-app/awaitAppReady.ts";
import StubOnboardingWorker from "./www-app/onboarding/worker.ts";
import { servicesAt } from "./www-app/servicesAt.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverWwwApp",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* ApiWorker.pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway against stub private Workers, as composeAuth builds it against the real ones.
      Effect.provide(StubOnboardingWorker.pipe(Layer.provideMerge(StubAuthWorker))),
    );

    const app = yield* WwwApp(api, compatibility);

    return { app: app.url.as<string>(), gateway: api.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack).pipe(Effect.tap((deployed) => awaitAppReady(deployed.app))), {
  timeout: 300_000,
});

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const entryScript = (html: string) =>
  Effect.fromNullishOr(/<script type="module" src="([^"]+entry[^"]*)"/u.exec(html)?.[1]);

const shell = (html: string) => Function.pipe(html, String.includes('<div id="root"></div>'));

test(
  "serves the app shell, its entry module and a deep link on local workerd",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const page = yield* HttpClient.get(app);
    const html = yield* page.text;
    const src = yield* entryScript(html);
    const script = yield* HttpClient.get(new URL(src, app).href);
    const deepLink = yield* HttpClient.get(`${app}/onboarding/step`);
    const deepHtml = yield* deepLink.text;

    yield* Effect.logInfo("WwwApp served").pipe(Effect.annotateLogs({ app, src }));

    const contentType = script.headers["content-type"];

    expect({
      page: page.status,
      root: shell(html),
      title: Function.pipe(html, String.includes("<title>Pourover</title>")),
      script: script.status,
      contentType: contentType === undefined ? undefined : String.split(contentType, ";")[0],
      deepLink: deepLink.status,
      deepLinkRoot: shell(deepHtml),
    }).toStrictEqual({
      page: 200,
      root: true,
      title: true,
      script: 200,
      contentType: "text/javascript",
      deepLink: 200,
      deepLinkRoot: true,
    });
  }),
  { timeout: 60_000 },
);

test(
  "stores the Website with query strings redacted from its logs and no preview URLs",
  Effect.gen(function* () {
    yield* stack;

    const [website] = yield* resolvedWorkers("PouroverWwwApp", ["WwwApp"]).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this test is the entry point that reads the stack's local state; it provides Node's file system there.
      Effect.provide(NodeServices.layer),
    );

    expect({ observability: website?.observability, workersDev: website?.workersDev }).toStrictEqual({
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true },
        redactQueryString: true,
      },
      // The stable workers.dev URL serves the app; no version gets a preview URL of its own.
      workersDev: { enabled: true, previewsEnabled: false },
    });
  }),
);

test(
  "answers GET /api/health on the app origin with the gateway's ok",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const throughApp = yield* HttpClient.get(`${app}/api/health`);
    const throughAppBody = yield* throughApp.text;

    expect([throughApp.status, throughAppBody]).toStrictEqual([200, "ok"]);
  }),
  { timeout: 60_000 },
);

test(
  "hands /api/auth/* to the auth Worker with the app's URL, and returns its status, Location and every Set-Cookie",
  Effect.gen(function* () {
    const { app } = yield* stack;

    const response = yield* HttpClient.post(`${app}/api/auth/sign-in/email`).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    );

    const seen = yield* response.json;

    expect({
      status: response.status,
      location: response.headers["location"],
      cookies: Array.map(response.cookies.cookies, (cookie) => cookie.name),
      seen,
    }).toStrictEqual({
      status: 302,
      location: "/signed-in",
      cookies: ["__Secure-better-auth.session_token", "__Secure-better-auth.session_data"],
      seen: { url: `${app}/api/auth/sign-in/email`, host: new URL(app).host },
    });
  }),
  { timeout: 60_000 },
);

test(
  "the app's AuthSession reads the signed-in actor through the app origin and the gateway's /api/me",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const signedIn = yield* servicesAt(app, Option.some("u-www-sam"));
    const signedOut = yield* servicesAt(app, Option.none());

    const maybeActor = yield* signedIn.authSession.current;
    const maybeNobody = yield* signedOut.authSession.current;

    const maybeDecoded = Option.map(maybeActor, (actor) => {
      const { sessionStartedAt, ...identity } = actor;

      return {
        ...identity,
        sessionStarted: sessionStartedAt !== undefined && DateTime.isDateTime(sessionStartedAt),
      };
    });

    expect({ decoded: maybeDecoded, nobody: maybeNobody }).toStrictEqual({
      decoded: Option.some({ userId: "u-www-sam", role: "client", status: "created", sessionStarted: true }),
      nobody: Option.none(),
    });
  }),
  { timeout: 60_000 },
);

test(
  "the app's Onboarding Service reports a refused step, a foreign workflow and a missing session by tag",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const grace = UserId.make("u-www-grace");
    const asGrace = yield* servicesAt(app, Option.some(grace));
    const signedOut = yield* servicesAt(app, Option.none());

    yield* asGrace.onboarding.start({ userId: grace });

    const gracesId = yield* makeClientCommandId(grace);
    const refused = yield* asGrace.onboarding.submit({ userId: grace, commandId: gracesId }).pipe(Effect.flip);

    const foreign = yield* asGrace.onboarding
      .submit({ userId: UserId.make("u-www-ada"), commandId: gracesId })
      .pipe(Effect.flip);

    const anonymous = yield* signedOut.onboarding.submit({ userId: grace, commandId: gracesId }).pipe(Effect.flip);

    expect({ refused: refused._tag, foreign: foreign._tag, anonymous: anonymous._tag }).toStrictEqual({
      refused: "StepNotAllowed",
      foreign: "OnboardingForbidden",
      anonymous: "Unauthorized",
    });
  }),
  { timeout: 60_000 },
);

test(
  "the app's Onboarding Service stops reminders through the app origin, safely twice, and only for the signed-in client",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const lin = UserId.make("u-www-lin");
    const asLin = yield* servicesAt(app, Option.some(lin));
    const signedOut = yield* servicesAt(app, Option.none());

    yield* asLin.onboarding.start({ userId: lin });

    const stopped = yield* asLin.onboarding.stopReminders({ userId: lin });
    const again = yield* asLin.onboarding.stopReminders({ userId: lin });
    const foreign = yield* asLin.onboarding.stopReminders({ userId: UserId.make("u-www-ada") }).pipe(Effect.flip);
    const anonymous = yield* signedOut.onboarding.stopReminders({ userId: lin }).pipe(Effect.flip);

    expect({
      stopped: [stopped.state, stopped.next],
      again: [again.state, again.next],
      foreign: foreign._tag,
      anonymous: anonymous._tag,
    }).toStrictEqual({
      stopped: ["in-progress", ["profile"]],
      again: ["in-progress", ["profile"]],
      foreign: "OnboardingForbidden",
      anonymous: "Unauthorized",
    });
  }),
  { timeout: 60_000 },
);

test(
  "the app's ClientProgress watch, open when the client deletes the account, receives the Deleted state",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const kim = UserId.make("u-www-kim");
    const asKim = yield* servicesAt(app, Option.some(kim));
    const watching = yield* Deferred.make<void>();

    yield* asKim.onboarding.start({ userId: kim });

    const watch = yield* asKim.client.ClientProgress.watch(kim).pipe(
      Stream.tap(() => Deferred.succeed(watching, undefined)),
      Stream.map((snapshot) => snapshot.state?._tag),
      Stream.takeUntil((tag) => tag === "Deleted"),
      Stream.runLast,
      Effect.timeout("20 seconds"),
      Effect.forkScoped,
    );

    yield* Deferred.await(watching);

    const commandId = yield* makeClientCommandId(kim);
    const reply = yield* asKim.onboarding.deleteAccount({ userId: kim, commandId });
    const last = yield* Fiber.join(watch);

    expect({ reply, last }).toStrictEqual({
      reply: { state: "not-started", next: [] },
      last: Option.some("Deleted"),
    });
  }),
  { timeout: 60_000 },
);

const profile = { displayName: "Ada", countryCode: "MT" } as const;

const summary = (progress: Progress) => [progress.state, progress.next] as const;

test(
  "a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const userId = UserId.make("u-live-ada");
    const { onboarding } = yield* servicesAt(app, Option.some(userId));

    const watched = yield* Ref.make<
      ReadonlyArray<{ readonly progress: ReturnType<typeof summary>; readonly at: number }>
    >([]);

    yield* onboarding.watch(userId).pipe(
      Stream.runForEach((progress) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          Ref.update(watched, Array.append({ progress: summary(progress), at })),
        ),
      ),
      Effect.forkScoped,
    );

    const watchedUntil = (count: number) =>
      Ref.get(watched).pipe(
        Effect.repeat({ schedule: Schedule.spaced("20 millis"), until: (seen) => seen.length >= count }),
        Effect.timeout("20 seconds"),
      );

    const timings = yield* Ref.make<
      ReadonlyArray<{ readonly step: string; readonly reply: number; readonly frame: number }>
    >([]);

    const timed = Effect.fnUntraced(function* <A, E>(step: string, frame: number, command: Effect.Effect<A, E>) {
      const sent = yield* Clock.currentTimeMillis;
      const reply = yield* command;
      const replied = yield* Clock.currentTimeMillis;
      const seen = yield* watchedUntil(frame);
      const framed = seen[frame - 1]?.at ?? replied;

      yield* Ref.update(timings, Array.append({ step, reply: replied - sent, frame: framed - sent }));

      return reply;
    });

    yield* watchedUntil(1);
    const started = yield* timed("StartOnboarding", 2, onboarding.start({ userId }));
    const savedId = yield* makeClientCommandId(userId);
    const saved = yield* timed("SaveProfile", 3, onboarding.saveProfile({ userId, profile, commandId: savedId }));

    const resent = yield* onboarding.saveProfile({ userId, profile, commandId: savedId });

    // Another profile under the same id is refused by beta.88's fingerprint, which the Service treats as a bug in the
    // app, so it dies, and nothing is recorded: the frames below show no extra SaveProfile frame.
    const reused = yield* onboarding
      .saveProfile({ userId, profile: { displayName: "Grace", countryCode: "GB" }, commandId: savedId })
      .pipe(Effect.sandbox, Effect.flip);

    const reusedDefect = Cause.squash(reused);

    const acceptedId = yield* makeClientCommandId(userId);
    const accepted = yield* timed("AcceptTerms", 4, onboarding.acceptTerms({ userId, commandId: acceptedId }));
    const submittedId = yield* makeClientCommandId(userId);
    const submitted = yield* timed("Submit", 5, onboarding.submit({ userId, commandId: submittedId }));
    const seen = yield* watchedUntil(6).pipe(Effect.map(Array.map((item) => item.progress)));
    const measured = yield* Ref.get(timings);
    const measuredText = yield* Function.pipe(measured, Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)));

    yield* Effect.logInfo("ClientProgress frame latency, in ms after the command was sent").pipe(
      Effect.annotateLogs({ timings: measuredText }),
    );

    expect({
      replies: Array.map([started, saved, accepted, submitted], summary),
      resent,
      reused: {
        dies: Cause.hasDies(reused),
        tag: Predicate.hasProperty(reusedDefect, "_tag") ? reusedDefect._tag : null,
        commandId: Predicate.hasProperty(reusedDefect, "commandId") ? reusedDefect.commandId : null,
      },
      seen,
    }).toStrictEqual({
      replies: [
        ["in-progress", ["profile"]],
        ["in-progress", ["profile", "terms"]],
        ["in-progress", ["profile", "submit"]],
        ["finishing", ["submit"]],
      ],
      resent: saved,
      reused: { dies: true, tag: "CommandIdReused", commandId: savedId },
      seen: [
        ["not-started", ["profile"]],
        ["in-progress", ["profile"]],
        ["in-progress", ["profile", "terms"]],
        ["in-progress", ["profile", "submit"]],
        ["finishing", ["submit"]],
        ["completed", []],
      ],
    });
  }),
  { timeout: 90_000 },
);

test(
  "a watch through the gateway and through the app refuses a missing session and a foreign workflow by tag",
  Effect.gen(function* () {
    const { app, gateway } = yield* stack;
    const owner = UserId.make("u-live-grace");

    const refusals = yield* Effect.forEach(
      [gateway, app],
      (origin) =>
        Effect.gen(function* () {
          const signedOut = yield* servicesAt(origin, Option.none());
          const intruder = yield* servicesAt(origin, Option.some("u-live-intruder"));

          const anonymous = yield* signedOut.onboarding.watch(owner).pipe(Stream.runHead, Effect.flip);
          const foreign = yield* intruder.onboarding.watch(owner).pipe(Stream.runHead, Effect.flip);

          return [anonymous._tag, foreign._tag];
        }),
      { concurrency: 1 },
    );

    expect(refusals).toStrictEqual([
      ["Unauthorized", "OnboardingForbidden"],
      ["Unauthorized", "OnboardingForbidden"],
    ]);
  }),
  { timeout: 60_000 },
);

test(
  "a plain GET on the live-read path is answered 426 by the gateway and through the app",
  Effect.gen(function* () {
    const { app, gateway } = yield* stack;

    const answers = yield* Effect.forEach(
      [gateway, app],
      (origin) => Effect.map(HttpClient.get(`${origin}/api/onboarding/client`), (response) => response.status),
      { concurrency: 1 },
    );

    expect(answers).toStrictEqual([426, 426]);
  }),
  { timeout: 60_000 },
);
