import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equivalence from "effect/Equivalence";
import * as Function from "effect/Function";
import * as Cookies from "effect/http/Cookies";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert } from "@effect/vitest";

import { RecordedLink } from "@pourover/backend/auth/MailRecorder";
import { RecordedReminder } from "@pourover/backend/onboarding/ReminderRecorder";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { toProgress } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { Progress } from "@pourover/onboarding/Progress";
import type { UserId } from "@pourover/onboarding/UserId";
import { Onboarding, type OnboardingService } from "@pourover/www-app/service/Onboarding";

export const password = "correct-horse-battery-staple";

export const sessionCookie = "__Secure-better-auth.session_token";

const recorderPollBudget = "90 seconds";

export type ScenarioBudget = `${number} seconds`;

const scenarioBudget: ScenarioBudget = "240 seconds";

export const destroyUnlessKept = Effect.fnUntraced(function* <A, E, R>(destroy: Effect.Effect<A, E, R>) {
  const keep = yield* Config.String("NO_DESTROY").pipe(Config.withDefault(""));

  if (keep === "") {
    yield* destroy;
  }
});

export class ScenarioStepFailed extends Schema.TaggedError<ScenarioStepFailed, { readonly brand: unique symbol }>()(
  "ScenarioStepFailed",
  { step: Schema.String, status: Schema.NullOr(Schema.Int), guidance: Schema.String },
) {}

export class GatewayWithoutUrl extends Schema.TaggedError<GatewayWithoutUrl, { readonly brand: unique symbol }>()(
  "GatewayWithoutUrl",
  { message: Schema.String },
) {}

export type Observed = {
  readonly status: number;
  readonly location: string | undefined;
  readonly setCookies: ReadonlyArray<string>;
  readonly body: unknown;
};

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

const redactToken = (search: URLSearchParams) =>
  UrlParams.fromInput(
    Array.map(
      Array.fromIterable(search),
      ([name, value]) => [name, name === "token" ? Redacted.make(value) : value] as const,
    ),
  );

const safeLocation = (location: string | undefined) => {
  if (location === undefined) {
    return null;
  }

  const [withoutFragment] = String.split(location, "#");
  const [target, query = ""] = String.split(withoutFragment, "?");
  const names = Array.fromIterable(new URLSearchParams(query).keys());

  return names.length === 0 ? target : `${target}?${Array.join(names, "&")}`;
};

export type RunContext = {
  readonly origin: string;
  readonly runId: string;
  readonly records: Cloudflare.KV.ReadNamespaceClient;
};

export type ScenarioContext = RunContext & { readonly currentStep: Ref.Ref<string> };

export const openBrowser = Effect.fn("openBrowser")(function* ({
  origin,
  currentStep,
}: Pick<ScenarioContext, "origin" | "currentStep">) {
  const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([]);

  const httpClient = yield* HttpClient.HttpClient;

  const sendingOrigin = (requestOrigin: string) =>
    httpClient.pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("origin", requestOrigin)),
      HttpClient.withCookiesRef(jar),
    );

  const session = sendingOrigin(origin);

  const send = Effect.fn("Browser.send")(
    function* (step: string, request: HttpClientRequest.HttpClientRequest, requestOrigin = origin) {
      yield* Ref.set(currentStep, step);
      const client = sendingOrigin(requestOrigin).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl(origin)));
      const response = yield* client.execute(request);
      const text = yield* response.text;

      return {
        status: response.status,
        location: response.headers["location"],
        setCookies: Record.keys(response.cookies.cookies),
        body: Option.getOrElse(decodeJson(text), () => text),
      } satisfies Observed;
    },
    (effect, step) =>
      Effect.catchTag(effect, "HttpClientError", (error) =>
        Effect.fail(
          ScenarioStepFailed.make({
            step,
            status: null,
            guidance:
              `The request ended with ${error.reason._tag} before the gateway answered. ` +
              `Check that the gateway Worker at ${origin} is deployed and reachable, then run test:deployed again.`,
          }),
        ),
      ),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.updateService(UrlParams.CurrentRedactedNames, (names) => [...names, "token"]),
  );

  return {
    origin,
    session,
    get: (step: string, path: string) => {
      const { pathname, searchParams } = new URL(path, origin);

      return send(step, HttpClientRequest.get(pathname, { urlParams: redactToken(searchParams) }));
    },
    post: (step: string, path: string, body: Schema.JsonObject) =>
      send(step, HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body))),
    postFrom: (requestOrigin: string, step: string, path: string, body: Schema.JsonObject) =>
      send(step, HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body)), requestOrigin),
    cookies: Ref.get(jar),
    replaceCookies: (cookies: ReadonlyArray<Cookies.Cookie>) => Ref.set(jar, cookies),
  };
});

export type Browser = Effect.Success<ReturnType<typeof openBrowser>>;

const handshakeFrom = (browser: Browser) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const open = yield* Socket.WebSocketConstructor;
      const cookies = yield* browser.cookies;

      return (url: string) =>
        open(url, {
          headers: { cookie: Cookies.toCookieHeader(Cookies.fromIterable(cookies)), origin: browser.origin },
        });
    }),
  ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));

const transportOf = (browser: Browser) =>
  Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, browser.session), handshakeFrom(browser));

export const openOnboarding = Effect.fn("openOnboarding")(function* (browser: Browser) {
  const protocol = yield* Layer.build(
    Domain.protocolWebSocket(`${browser.origin}/api/onboarding/client`).pipe(Layer.provide(transportOf(browser))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

export const withProgressWatch = (
  onboarding: OnboardingService,
  client: typeof ClientOnboardingApi.Client.Service,
) => ({
  ...onboarding,
  watch: (userId: UserId) =>
    client.ClientProgress.watch(userId).pipe(
      Stream.map(({ state }) => toProgress(state ?? ClientOnboarding.definition.initial)),
    ),
});

export type AppOnboarding = ReturnType<typeof withProgressWatch>;

export const openAppOnboarding = Effect.fn("openAppOnboarding")(function* (browser: Browser) {
  const context = yield* Layer.build(Onboarding.layerAt(browser.origin).pipe(Layer.provide(transportOf(browser))));

  return withProgressWatch(Context.get(context, Onboarding), Context.get(context, ClientOnboardingApi.Client));
});

export type ProgressSummary = readonly [Progress["state"], Progress["next"]];

export const progressSummary = ({ state, next }: Progress): ProgressSummary => [state, next];

const sameNext = Array.makeEquivalence(Equivalence.strictEqual<Progress["next"][number]>());

const sameSummary = ([state, next]: ProgressSummary, [otherState, otherNext]: ProgressSummary) =>
  state === otherState && sameNext(next, otherNext);

const describeSummaries = (summaries: ReadonlyArray<ProgressSummary>) =>
  Function.pipe(
    summaries,
    Array.map(([state, next]) => `${state} [${Array.join(next, ", ")}]`),
    Array.join(", "),
  );

export const watchProgress = Effect.fn("watchProgress")(function* <E>(
  { currentStep }: Pick<ScenarioContext, "currentStep">,
  progress: Stream.Stream<Progress, E>,
) {
  const raw = yield* Ref.make<ReadonlyArray<ProgressSummary>>([]);
  const transitions = yield* Ref.make<ReadonlyArray<ProgressSummary>>([]);

  yield* progress.pipe(
    Stream.map(progressSummary),
    Stream.tap((summary) => Ref.update(raw, Array.append(summary))),
    Stream.changesWith(sameSummary),
    Stream.runForEach((summary) => Ref.update(transitions, Array.append(summary))),
    Effect.forkScoped,
  );

  const reached = (step: string, expected: ProgressSummary, budget: ScenarioBudget) =>
    Ref.set(currentStep, step).pipe(
      Effect.andThen(
        Ref.get(transitions).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("200 millis"),
            until: (seen) => Array.containsWith(sameSummary)(seen, expected),
          }),
        ),
      ),
      Effect.timeoutOrElse({
        duration: budget,
        orElse: () =>
          Effect.flatMap(Effect.all([Ref.get(transitions), Ref.get(raw)], { concurrency: 1 }), ([seen, frames]) =>
            Effect.fail(
              ScenarioStepFailed.make({
                step,
                status: null,
                guidance:
                  `The live read did not reach ${describeSummaries([expected])} within ${budget}. It moved through ` +
                  `${describeSummaries(seen)} in ${frames.length} frames. ClientProgress.watch upgrades GET ` +
                  "/api/onboarding/client to a WebSocket; check that the www-app Worker and the gateway's " +
                  "OnboardingRoutes pass the upgrade through (apps/backend/src/api/Forward.ts).",
              }),
            ),
          ),
      }),
    );

  return { reached, raw: Ref.get(raw) };
});

export type Link = { readonly kind: RecordedLink["kind"]; readonly url: URL };

export type LinkView = {
  readonly kind: RecordedLink["kind"];
  readonly origin: string;
  readonly pathname: string;
  readonly callbackURL: string | null;
};

export const viewLink = ({ kind, url }: Link): LinkView => ({
  kind,
  origin: url.origin,
  pathname: url.pathname,
  callbackURL: url.searchParams.get("callbackURL"),
});

export const describeLink = (link: LinkView) =>
  `the ${link.kind} link to ${link.origin}${link.pathname} with callbackURL ${link.callbackURL}`;

const decodeRecordedLink = Schema.decodeEffect(RecordedLink);

export const awaitRecordedLink = Effect.fn("awaitRecordedLink")(function* (
  context: ScenarioContext,
  to: string,
  kind: RecordedLink["kind"],
  expected: { readonly callbackURL: string },
) {
  const step = `await the ${kind} link with callbackURL ${expected.callbackURL}`;

  yield* Ref.set(context.currentStep, step);

  const failed = (guidance: string) => Effect.fail(ScenarioStepFailed.make({ step, status: null, guidance }));

  const parseUrl = (record: RecordedLink) =>
    Effect.try({
      try: (): Link => ({ kind: record.kind, url: new URL(record.url) }),
      catch: () =>
        ScenarioStepFailed.make({
          step,
          status: null,
          guidance:
            `The recorder holds a ${record.kind} link for ${to} that is not a URL. ` +
            "Better Auth builds it from the request's host, allowed by authBaseUrl in apps/backend/src/auth/authBaseUrl.ts.",
        }),
    });

  const matches = (link: Link) =>
    link.kind === kind && link.url.searchParams.get("callbackURL") === expected.callbackURL;

  return yield* context.records.get(to).pipe(
    Effect.flatMap(Effect.fromNullishOr),
    Effect.flatMap(decodeRecordedLink),
    Effect.flatMap(parseUrl),
    Effect.filterOrFail(matches),
    Effect.retry({
      while: Cause.isNoSuchElementError,
      schedule: Schedule.spaced("1 second").pipe(Schedule.upTo({ duration: recorderPollBudget })),
    }),
    Effect.catchTags({
      NoSuchElementError: () =>
        failed(
          `No such link for ${to} reached the mail recorder after ${recorderPollBudget} of reading it once a second. ` +
            "Better Auth hands the link to the recorder while it handles the request, and the recorder writes it to the " +
            "MailRecords KV namespace under the recipient's address. Either that write failed, or KV had not caught up; " +
            "Cloudflare documents that a new value can take 60 seconds or more to become visible. " +
            "Search the auth Worker's logs for AuthMail.recordLink or for Better Auth's " +
            '"Failed to run background task" error, then run test:deployed again.',
        ),
      NamespaceError: () =>
        failed(
          "Reading the MailRecords namespace through Cloudflare's API failed. ReadNamespaceLocal reads it with the " +
            "deploying profile's credentials, so check that the profile grants Workers KV Storage read, then run " +
            "test:deployed again.",
        ),
      SchemaError: () =>
        failed(
          `The recorder's value for ${to} is not a RecordedLink. The recorder and this test share the RecordedLink ` +
            "Schema from apps/backend/src/auth/MailRecorder.ts; check that the deployed auth Worker was built from it.",
        ),
    }),
  );
});

const decodeRecordedReminder = Schema.decodeEffect(RecordedReminder);

export const awaitRecordedReminders = Effect.fn("awaitRecordedReminders")(function* (
  context: ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
  to: string,
  atLeast: number,
) {
  const step = `await ${atLeast} recorded reminders for ${to}`;

  yield* Ref.set(context.currentStep, step);

  const failed = (guidance: string) => Effect.fail(ScenarioStepFailed.make({ step, status: null, guidance }));

  const read = (key: string) =>
    reminders.get(key).pipe(Effect.flatMap(Effect.fromNullishOr), Effect.flatMap(decodeRecordedReminder));

  return yield* reminders.list({ prefix: `${to}/` }).pipe(
    Effect.flatMap(({ keys }) => Effect.forEach(keys, ({ name }) => read(name), { concurrency: 1 })),
    Effect.filterOrFail((recorded) => recorded.length >= atLeast),
    Effect.retry({
      while: Cause.isNoSuchElementError,
      schedule: Schedule.spaced("1 second").pipe(Schedule.upTo({ duration: recorderPollBudget })),
    }),
    Effect.catchTags({
      NoSuchElementError: () =>
        failed(
          `Fewer than ${atLeast} reminders for ${to} reached the ReminderRecords KV namespace after ` +
            `${recorderPollBudget} of listing it once a second. The Reminders policy schedules each RemindClient ` +
            "from the activity event's time plus REMINDER_OFFSETS, ReminderDelivery sends each ReminderDue, and the " +
            "recording Onboarding Worker writes it under the recipient's address. Search the Onboarding Worker's " +
            'logs for "Reminder not sent" and "Durable Object alarm callback failed", then run test:deployed again.',
        ),
      NamespaceError: () =>
        failed(
          "Reading the ReminderRecords namespace through Cloudflare's API failed. ReadNamespaceLocal reads it with " +
            "the deploying profile's credentials, so check that the profile grants Workers KV Storage read, then run " +
            "test:deployed again.",
        ),
      SchemaError: () =>
        failed(
          `A recorded reminder for ${to} is not a RecordedReminder. The recorder and this test share the ` +
            "RecordedReminder Schema from apps/backend/src/onboarding/ReminderRecorder.ts; check that the deployed " +
            "Onboarding Worker was built from it.",
        ),
    }),
  );
});

export const decodeBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  step: string,
  observed: Observed,
) =>
  Schema.decodeUnknownEffect(schema)(observed.body).pipe(
    Effect.mapError(() => {
      const error = authError(observed).error;

      return ScenarioStepFailed.make({
        step,
        status: observed.status,
        guidance:
          (error === null
            ? "The response body did not have the expected shape. "
            : `Better Auth answered ${error.code}: ${error.message}. `) +
          "Search the auth Worker's logs for this request to see why it did not succeed.",
      });
    }),
  );

export const SignedUp = Schema.Struct({
  token: Schema.Unknown,
  user: Schema.Struct({ id: Schema.String, email: Schema.String, role: Schema.String, emailVerified: Schema.Boolean }),
});

export const decodeSessionUser = Schema.decodeUnknownOption(
  Schema.Struct({ user: Schema.Struct({ id: Schema.String, email: Schema.String }) }),
);

const decodeAuthError = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String, message: Schema.String }));

export const authError = (observed: Observed) => ({
  status: observed.status,
  error: Option.getOrNull(decodeAuthError(observed.body)),
});

const decodeMeBody = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ userId: Schema.String, role: Schema.String, status: Schema.String }),
    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- decodes an open tag off an unknown /api/me error body; no tagged constructor has an open tag, and the decoded { _tag } is the observation the scenarios compare
    Schema.Struct({ _tag: Schema.String }),
  ]),
);

export const passwordUser = (email: string) => ({ name: "Auth test", email, password });

export const signUp = (browser: Browser, body: Schema.JsonObject) =>
  browser.post("sign up", "/api/auth/sign-up/email", body);

export const signIn = (browser: Browser, step: string, body: Schema.JsonObject) =>
  browser.post(step, "/api/auth/sign-in/email", body);

export const openLink = (browser: Browser, step: string, { url }: Link) =>
  browser.get(step, `${url.pathname}${url.search}`);

export const signedInRedirect = (observed: Observed) => ({
  status: observed.status,
  location: safeLocation(observed.location),
  sessionCookieSet: observed.setCookies.includes(sessionCookie),
});

export const meAs = (browser: Browser, step: string) =>
  browser
    .get(step, "/api/me")
    .pipe(Effect.map(({ status, body }) => ({ status, body: Option.getOrNull(decodeMeBody(body)) })));

export type Outcome<A> =
  | { readonly outcome: "observed"; readonly observation: A }
  | { readonly outcome: "failed"; readonly step: string; readonly status: number | null; readonly guidance: string };

export const outcome = <A, R>(scenario: Effect.Effect<A, ScenarioStepFailed, R>) =>
  Effect.result(scenario).pipe(
    Effect.map(
      Result.match({
        onSuccess: (observation): Outcome<A> => ({ outcome: "observed", observation }),
        onFailure: ({ step, status, guidance }): Outcome<A> => ({ outcome: "failed", step, status, guidance }),
      }),
    ),
  );

export const signUpVerified = Effect.fn("signUpVerified")(function* (
  context: ScenarioContext,
  email: string,
  callbackURL = "/",
) {
  const browser = yield* openBrowser(context);
  const signedUp = yield* signUp(browser, { ...passwordUser(email), callbackURL });
  const { user } = yield* decodeBody(SignedUp, "sign up", signedUp);
  const link = yield* awaitRecordedLink(context, email, "verification", { callbackURL });
  const verified = yield* openLink(browser, "open the verification link", link);

  return {
    browser,
    userId: user.id,
    link: viewLink(link),
    verified: signedInRedirect(verified),
  };
});

export const runScenario = Effect.fnUntraced(function* <A, R>(
  run: RunContext,
  scenario: (context: ScenarioContext) => Effect.Effect<A, ScenarioStepFailed, R>,
  budget: ScenarioBudget = scenarioBudget,
) {
  const currentStep = yield* Ref.make("start the scenario");

  const interrupted = Effect.flatMap(Ref.get(currentStep), (step) =>
    Effect.fail(
      ScenarioStepFailed.make({
        step,
        status: null,
        guidance:
          `The scenario was still running after ${budget}, so the runner interrupted it during this step. ` +
          "The gateway, a Worker behind it or Cloudflare's KV API stopped answering. Search the gateway, auth " +
          "and onboarding Worker logs for this request, then run test:deployed again.",
      }),
    ),
  );

  return yield* outcome(
    scenario({ ...run, currentStep }).pipe(Effect.timeoutOrElse({ duration: budget, orElse: () => interrupted })),
  );
});

export const observed = <A>(name: string, scenario: Outcome<A>, cause = "") => {
  if (scenario.outcome === "failed") {
    const status = scenario.status === null ? "" : ` with status ${scenario.status}`;

    return assert.fail(`The ${name} scenario stopped at "${scenario.step}"${status}. ${cause}${scenario.guidance}`);
  }

  return scenario.observation;
};

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the gateway's 401 wire body as decoded JSON; nothing is constructed from it.
export const unauthorized = { status: 401, body: { _tag: "Unauthorized" } };
