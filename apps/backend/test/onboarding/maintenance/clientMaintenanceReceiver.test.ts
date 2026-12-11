import { runtimeConfigProvider } from "alchemy/Runtime";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as Domain from "@alchemy.run/domain";
import * as DomainInMemory from "@alchemy.run/domain/InMemory";
import { Internals } from "@alchemy.run/domain/Model";
import { expect, it } from "@effect/vitest";

import { AuthUserTarget } from "@pourover/auth/AuthRpcs";
import type { Actor } from "@pourover/auth/Identity";
import { AccountNotWritable, AccountStatus, AccountUpdateFailed } from "@pourover/onboarding/AccountStatus.external";
import { ErasedThrough, accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import type { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import {
  AccountWriteAttempt,
  AccountWriteOutcome,
  firstAttempt,
} from "@pourover/onboarding/Client/AccountWriteOutcome";
import { CaseErasureResult, CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { MaintenanceCommandIdRefused } from "@pourover/onboarding/Client/MaintenanceCommandId.middleware";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "@pourover/onboarding/Client/MaintenanceRequestId";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { MaintenanceDecision } from "@pourover/onboarding/Client/ResolveAccountResolution.command";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { CLIENT_MAINTENANCE_PATH, ClientMaintenanceApi } from "@pourover/onboarding/ClientMaintenanceApi.api";
import {
  CLIENT_MAINTENANCE_DELETION_PATH,
  ClientMaintenanceDeletionApi,
} from "@pourover/onboarding/ClientMaintenanceDeletionApi.api";
import {
  CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH,
  DeletionTarget,
} from "@pourover/onboarding/ClientMaintenanceDeletionPreview";
import { CLIENT_MAINTENANCE_INSPECT_PATH } from "@pourover/onboarding/ClientMaintenanceInspection";
import { CLIENT_MAINTENANCE_REAPPLY_PATH, ReappliedErasure } from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import * as ActorLookupModule from "../../../src/auth/ActorLookup.ts";
import * as AccountCaseAlert from "../../../src/onboarding/AccountCaseAlert.ts";
import * as CaseStoreModule from "../../../src/onboarding/CaseStore.ts";
import * as CaseTimingsModule from "../../../src/onboarding/CaseTimings.ts";
import * as ComposeOnboarding from "../../../src/onboarding/composeOnboarding.ts";
import * as CaseErasureLedgerModule from "../../../src/onboarding/ledger/CaseErasureLedger.ts";
import * as AuthUserDirectoryModule from "../../../src/onboarding/maintenance/AuthUserDirectory.ts";
import * as ClientMaintenanceReceiver from "../../../src/onboarding/maintenance/clientMaintenanceReceiver.ts";
import * as MaintenanceAdmissionModule from "../../../src/onboarding/maintenance/MaintenanceAdmission.ts";
import * as OnboardingTelemetry from "../../../src/onboarding/OnboardingTelemetry.ts";
import * as InWorkerEvent from "../../support/inWorkerEvent.ts";
import * as WithLogLines from "../../support/withLogLines.ts";

const now = DateTime.makeUnsafe("2026-11-03T09:00:00.000Z");

const keyA = "synthetic-maintenance-key-A-CANARYKEY-0123456789abcdef";

const keyB = "synthetic-maintenance-key-B-CANARYKEY-fedcba9876543210";

const wrongKey = "synthetic-maintenance-key-X-CANARYKEY-0000000000000000";

const cookieCanary = "COOKIECANARY";

const profileCanary = "Canary Profile Name";

const stripLogPrefix = String.replace(/^timestamp=\S+ (level=\S+) fiber=#\d+ /, "$1 ");

const capability = (input: { readonly key: string; readonly credentialId: string; readonly expiresAt: DateTime.Utc }) =>
  Option.some<MaintenanceAdmissionModule.ClientMaintenanceCapability>({
    key: Redacted.make(input.key),
    credentialId: MaintenanceAdmissionModule.MaintenanceCredentialId.make(input.credentialId),
    expiresAt: input.expiresAt,
  });

const sam = UserId.make("u-sam");

const alex = UserId.make("u-alex");

const actors: Record.ReadonlyRecord<string, Actor> = {
  "session=sam": { userId: "u-sam", role: "client", status: "created" },
  "session=alex": { userId: "u-alex", role: "client", status: "created" },
};

const ActorLookupTest = Layer.succeed(ActorLookupModule.ActorLookup, {
  getActor: (request) => Record.get(actors, request.cookie).pipe(Option.getOrNull, Effect.succeed),
});

const as = (cookie: string) => ({ headers: { cookie } });

const r1 = MaintenanceRequestId.make("11111111-1111-4111-8111-111111111111");

const r2 = MaintenanceRequestId.make("22222222-2222-4222-9222-222222222222");

const r3 = MaintenanceRequestId.make("33333333-3333-4333-a333-333333333333");

const samSubmitId = ClientCommandId.make("u-sam:44444444-4444-4444-8444-444444444444");

const alexSubmitId = ClientCommandId.make("u-alex:55555555-5555-4555-8555-555555555555");

interface MaintenanceCommandRequest {
  readonly commandId: string;
  readonly input: {
    readonly userId: UserId;
    readonly action: "retry" | "abandon";
    readonly attempt: AccountWriteAttempt;
    readonly requestId: MaintenanceRequestId;
  };
}

interface DeletionCommandRequest {
  readonly commandId: string;
  readonly input: {
    readonly userId: UserId;
    readonly requestId: MaintenanceRequestId;
  };
}

interface WireRequest {
  readonly commandId: string;
  readonly input: {
    readonly userId: UserId;
    readonly action: "retry" | "abandon";
    readonly attempt: number;
    readonly requestId: MaintenanceRequestId;
  };
}

interface RecordedErasure {
  readonly userId: UserId;
  readonly through: ErasedThrough;
}

const maintenanceRequest =
  (action: "retry" | "abandon") =>
  (userId: UserId, requestId: MaintenanceRequestId): MaintenanceCommandRequest => ({
    commandId: maintenanceCommandIdOf(requestId),
    input: { userId, action, attempt: firstAttempt, requestId },
  });

const sent = <Input>(request: { readonly commandId: string; readonly input: Input }) =>
  [request.input, { commandId: request.commandId }] as const;

const retry = maintenanceRequest("retry");

const abandon = maintenanceRequest("abandon");

const retried = (requestId: MaintenanceRequestId) => ({
  decision: MaintenanceDecision.cases.Retried.make({
    requestId,
    decidedAt: now,
    nextAttempt: AccountWriteAttempt.make(2),
  }),
});

const abandoned = (requestId: MaintenanceRequestId) => ({
  decision: MaintenanceDecision.cases.Abandoned.make({ requestId, decidedAt: now, attempt: firstAttempt }),
});

const resolutionRequired = AccountWriteOutcome.cases.ResolutionRequired.make({
  attempt: firstAttempt,
  reason: "missing-user",
  at: now,
});

const samErasure = ReappliedErasure.cases.Case.make({
  through: ErasedThrough.make(8),
  mode: "unresolved",
  recordedAt: now,
  result: CaseErasureResult.cases.Erased.make({
    counts: { events: 8, receipts: 6, outbox: 0, scheduled: 0, inbox: 1 },
  }),
});

const accountWriteOf = (state: ClientOnboardingState) =>
  Predicate.isTagged(state, "Finishing") ? state.accountWrite : state._tag;

const settle = (control: DomainInMemory.Control) =>
  control.drain.pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(control.idle),
    Effect.repeat({ until: Boolean, times: 200 }),
    Effect.flatMap((settled) => (settled ? Effect.void : Effect.die("the in-memory domain did not settle"))),
  );

const sendSpanName = "Domain.send ClientOnboarding.ResolveAccountResolution";

const traced = () => {
  const spans: globalThis.Array<Tracer.NativeSpan> = [];

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  return { spans, tracer, sends: () => Array.filter(spans, (span) => span.name === sendSpanName).length };
};

const eventTracer = Layer.build(OnboardingTelemetry.OnboardingEventTracer).pipe(
  Effect.map((context) => Context.get(context, Tracer.Tracer)),
);

const recordingInto = (input: { readonly tracer: Tracer.Tracer; readonly spans: globalThis.Array<Tracer.Span> }) =>
  Tracer.make({
    span: (options) => {
      const span = input.tracer.span(options);
      input.spans.push(span);

      return span;
    },
    context: input.tracer.context,
  });

const world = Effect.fnUntraced(function* (displayName = "Sam") {
  yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
  const clock = yield* Clock.Clock;
  const platform = DomainInMemory.make({ manual: true, now: () => clock.currentTimeMillisUnsafe() });
  const writes: globalThis.Array<string> = [];
  const erasures: globalThis.Array<RecordedErasure> = [];
  const authDeletes: globalThis.Array<string> = [];

  const accountStatus = AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: (input) => Effect.sync(() => void authDeletes.push(input.userId)),
      markOnboarded: (input) =>
        Effect.suspend(() => {
          const isFirst = !writes.includes(input.userId);
          writes.push(input.userId);

          return isFirst ? AccountNotWritable.make({ reason: "missing-user" }) : Effect.void;
        }),
    }),
  );

  const services = yield* Layer.build(
    ComposeOnboarding.composeOnboarding("record", accountCaseTimings).pipe(
      Layer.provide([
        ActorLookupTest,
        accountStatus,
        ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
        ReminderOffsets.layer,
        CaseStore.toLayer(
          Effect.succeed({
            erase: () => Effect.die("no account case expires here"),
            eraseDeletion: (input) =>
              Effect.sync(() => {
                erasures.push({ userId: input.userId, through: input.through });

                return CaseErasureResult.cases.Erased.make({
                  counts: { events: input.through, receipts: 1, outbox: 1, scheduled: 0, inbox: 0 },
                });
              }),
            eraseChurn: () => Effect.die("no workflow expires here"),
          }),
        ),
        AccountCaseAlert.AccountCaseAlertLive,
        platform.layer,
      ]),
    ),
  );

  const client = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
  const settled = settle(platform.control);
  const profile = { displayName, countryCode: "MT" } as const;

  const requireResolution = Effect.fnUntraced(function* (target: UserId, cookie: string) {
    yield* client.SaveProfile({ userId: target, profile }, as(cookie));
    yield* client.AcceptTerms({ userId: target }, as(cookie));
    yield* client.Submit({ userId: target }, { ...as(cookie), commandId: target === sam ? samSubmitId : alexSubmitId });
    yield* settled;
  });

  const accountWrite = (target: UserId) =>
    Context.get(services, ClientOnboarding).get(target).pipe(Effect.map(accountWriteOf));

  const countingReads = () => {
    const onboardings = Context.get(services, ClientOnboarding);
    const reads: globalThis.Array<UserId | { readonly id: UserId }> = [];

    const counted = Context.add(services, ClientOnboarding, {
      ...onboardings,
      get: (target) => Effect.sync(() => reads.push(target)).pipe(Effect.andThen(onboardings.get(target))),
    });

    return { counted, reads };
  };

  const reapplied: globalThis.Array<UserId> = [];
  const described: globalThis.Array<string> = [];

  const authUsers: Record.ReadonlyRecord<string, AuthUserDirectoryModule.AuthUser> = {
    "u-sam": { userId: sam, kind: "client" },
    "sam@example.com": { userId: sam, kind: "client" },
    "u-owner": { userId: UserId.make("u-owner"), kind: "not-client" },
  };

  const directory = AuthUserDirectoryModule.AuthUserDirectory.of({
    describe: (target) =>
      Effect.suspend(() => {
        const key = AuthUserTarget.match(target, {
          UserId: (entry) => entry.userId,
          Email: (entry) => Redacted.value(entry.email),
        });

        described.push(key);

        return key === "u-down"
          ? AuthUserDirectoryModule.AuthUserLookupUnavailable.make({})
          : Effect.succeed(Record.get(authUsers, key));
      }),
  });

  const reapply = CaseStoreModule.CaseReapply.of({
    reapply: (input) =>
      Match.value(input.userId).pipe(
        Match.when("u-down", () => CaseErasureLedgerModule.CaseErasureLedgerUnavailable.make({})),
        Match.when("u-auth-down", () => AccountUpdateFailed.make({})),
        Match.orElse(() =>
          Effect.sync(() => {
            reapplied.push(input.userId);

            return input.userId === sam
              ? { version: { before: 4, after: 9 }, reapplied: [samErasure] }
              : { version: { before: 0, after: 0 }, reapplied: [] };
          }),
        ),
      ),
  });

  const receiver = Effect.fnUntraced(function* (
    maybeConfigured: Option.Option<MaintenanceAdmissionModule.ClientMaintenanceCapability>,
    accountResolution: AccountResolution = "record",
    model: Context.Context<Internals> = services,
  ) {
    const admission = yield* Layer.build(
      MaintenanceAdmissionModule.MaintenanceAdmission.layer(maybeConfigured, accountResolution),
    );

    return yield* Effect.provideContext(
      ClientMaintenanceReceiver.clientMaintenanceReceiver,
      Context.merge(Context.merge(services, model), admission).pipe(
        Context.add(CaseTimingsModule.CaseTimings, accountCaseTimings),
        Context.add(CaseStoreModule.CaseReapply, reapply),
        Context.add(AuthUserDirectoryModule.AuthUserDirectory, directory),
      ),
    );
  });

  return {
    client,
    settled,
    writes,
    erasures,
    authDeletes,
    requireResolution,
    accountWrite,
    receiver,
    services,
    countingReads,
    reapplied,
    described,
  };
});

type Receiver = Effect.Success<typeof ClientMaintenanceReceiver.clientMaintenanceReceiver>;

const inEvent = (receiver: Receiver, tracer: Tracer.Tracer): Receiver => ({
  fetch: Effect.provideService(receiver.fetch, Tracer.Tracer, tracer),
});

const origin = "http://onboarding.internal";

const serve = Effect.fnUntraced(function* (receiver: Receiver, request: globalThis.Request) {
  const response = yield* receiver.fetch.pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
    InWorkerEvent.inWorkerEvent,
    Effect.orDie,
  );

  const context = yield* Effect.context<Scope.Scope>();
  const answer = HttpServerResponse.toWeb(response, { context });
  const body = yield* Effect.promise(() => answer.text());

  return new Response(body, { status: answer.status, headers: answer.headers });
}, Effect.scoped);

const httpTo = (fetch: Receiver) =>
  HttpClient.make((request) =>
    HttpClientRequest.toWeb(request).pipe(
      Effect.orDie,
      Effect.flatMap((web) => serve(fetch, web)),
      Effect.map((answer) => HttpClientResponse.fromWeb(request, answer)),
    ),
  );

const protocolAt = (input: { readonly path: string; readonly fetch: Receiver; readonly key: string }) =>
  Layer.build(
    Domain.protocolHttp(`${origin}${input.path}`).pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.mapRequest(
            httpTo(input.fetch),
            HttpClientRequest.setHeader("authorization", `Bearer ${input.key}`),
          ),
        ),
      ),
    ),
  );

const maintenanceClient = (fetch: Receiver, key: string) =>
  protocolAt({ path: CLIENT_MAINTENANCE_PATH, fetch, key }).pipe(
    Effect.flatMap((protocol) => Effect.provideContext(ClientMaintenanceApi.client, protocol)),
  );

const deletionClient = (fetch: Receiver, key: string) =>
  protocolAt({ path: CLIENT_MAINTENANCE_DELETION_PATH, fetch, key }).pipe(
    Effect.flatMap((protocol) => Effect.provideContext(ClientMaintenanceDeletionApi.client, protocol)),
  );

const deletion = (userId: UserId, requestId: MaintenanceRequestId): DeletionCommandRequest => ({
  commandId: maintenanceCommandIdOf(requestId),
  input: { userId, requestId },
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const deletionLine = Effect.fnUntraced(function* (payload: DeletionCommandRequest) {
  const encodedPayload = yield* encodeJson(payload).pipe(Effect.orDie);

  return `{"_tag":"Request","id":"1","tag":"DeleteClientAccount","payload":${encodedPayload},"headers":[]}\n`;
});

const asDeletion = { path: CLIENT_MAINTENANCE_DELETION_PATH };

const wire = (request: MaintenanceCommandRequest): WireRequest => ({
  ...request,
  input: { ...request.input, attempt: 1 },
});

const rpcLine = Effect.fnUntraced(function* (
  payload: WireRequest,
  headers: ReadonlyArray<readonly [string, string]> = [],
) {
  const encodedPayload = yield* encodeJson(payload);
  const encodedHeaders = yield* encodeJson(headers);

  return `{"_tag":"Request","id":"1","tag":"ResolveAccountResolution","payload":${encodedPayload},"headers":${encodedHeaders}}\n`;
}, Effect.orDie);

const answered = (answer: Response, text: string) => ({
  status: answer.status,
  text,
  challenge: answer.headers.get("www-authenticate"),
  allow: answer.headers.get("allow"),
});

const readAnswer = Effect.fnUntraced(function* (answer: Response) {
  const text = yield* Effect.promise(() => answer.text());

  return answered(answer, text);
});

const post = Effect.fnUntraced(function* (input: {
  readonly fetch: Receiver;
  readonly body?: string | undefined;
  readonly headers: Record.ReadonlyRecord<string, string>;
  readonly method?: string | undefined;
  readonly path?: string | undefined;
}) {
  const method = input.method ?? "POST";
  const path = input.path ?? CLIENT_MAINTENANCE_PATH;
  const headers = { "content-type": "application/x-ndjson", ...input.headers };

  const init: RequestInit =
    input.body !== undefined && method !== "GET" ? { method, headers, body: input.body } : { method, headers };

  const answer = yield* serve(input.fetch, new Request(`${origin}${path}`, init));

  return yield* readAnswer(answer);
});

const empty = (status: number, allow: string | null = null) => ({ status, text: "", challenge: null, allow });

const succeeded = (text: string) => ({ status: 200, text: `${text}\n`, challenge: null, allow: null });

const refusedAs = (input: {
  readonly status: number;
  readonly tag: string;
  readonly challenge?: string | null | undefined;
}) => ({
  status: input.status,
  text: `{"_tag":"${input.tag}"}`,
  challenge: input.challenge ?? null,
  allow: null,
});

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

const exitText = (target: string, decision: string) =>
  `{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"reply":{"decision":${decision}},"stream":"ClientOnboarding/${target}","version":5,"commits":[{"stream":"ClientOnboarding/${target}","version":5}]}}}`;

const retriedText = (requestId: string) =>
  `{"_tag":"Retried","requestId":"${requestId}","decidedAt":"2026-11-03T09:00:00.000Z","nextAttempt":2}`;

const abandonedText = (requestId: string) =>
  `{"_tag":"Abandoned","requestId":"${requestId}","decidedAt":"2026-11-03T09:00:00.000Z","attempt":1}`;

const unauthorized = refusedAs({ status: 401, tag: "MaintenanceUnauthorized", challenge: "Bearer" });

const writersDisabled = refusedAs({ status: 403, tag: "MaintenanceDisabled" });

const unavailable = refusedAs({ status: 503, tag: "MaintenanceUnavailable" });

const tomorrow = DateTime.add(now, { days: 1 });

it.effect(
  "retries one stuck account write for an admitted request, a later resend returns that first decision, and one with another action is refused",
  () => {
    const { sends, tracer } = traced();

    return Effect.gen(function* () {
      const { settled, writes, requireResolution, accountWrite, receiver } = yield* world();
      yield* requireResolution(sam, "session=sam");
      const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
      const maintenance = yield* maintenanceClient(fetch, keyA);

      const first = yield* maintenance.ResolveAccountResolution(...sent(retry(sam, r1)));
      yield* settled;
      const afterRetry = yield* accountWrite(sam);
      const resent = yield* maintenance.ResolveAccountResolution(...sent(retry(sam, r1)));
      const resentAsAbandon = yield* Effect.flip(maintenance.ResolveAccountResolution(...sent(abandon(sam, r1))));

      expect({ first, afterRetry, resent, resentAsAbandon, writes, sends: sends() }).toStrictEqual({
        first: {
          reply: retried(r1),
          stream: "ClientOnboarding/u-sam",
          version: 5,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
        },
        afterRetry: "Completed",
        resent: {
          reply: retried(r1),
          stream: "ClientOnboarding/u-sam",
          version: 5,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
        },
        resentAsAbandon: Domain.CommandIdReused.make({ commandId: maintenanceCommandIdOf(r1) }),
        writes: ["u-sam", "u-sam"],
        sends: 3,
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
  },
);

it.effect("abandons one stuck account write for an admitted request, and writes the account no more", () =>
  Effect.gen(function* () {
    const { settled, writes, requireResolution, accountWrite, receiver } = yield* world();
    yield* requireResolution(sam, "session=sam");
    const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
    const maintenance = yield* maintenanceClient(fetch, keyA);

    const decided = yield* maintenance.ResolveAccountResolution(...sent(abandon(sam, r2)));
    yield* settled;
    const afterAbandon = yield* accountWrite(sam);

    expect({ decided, afterAbandon, writes }).toStrictEqual({
      decided: {
        reply: abandoned(r2),
        stream: "ClientOnboarding/u-sam",
        version: 5,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
      },
      afterAbandon: AccountWriteOutcome.cases.Abandoned.make({
        attempt: firstAttempt,
        reason: "missing-user",
        at: now,
      }),
      writes: ["u-sam"],
    });
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses a request without the current capability before Domain looks up a receipt, so its id later records once",
  () => {
    const { sends, tracer } = traced();

    return Effect.gen(function* () {
      const { writes, requireResolution, accountWrite, receiver } = yield* world();
      yield* requireResolution(sam, "session=sam");
      const configured = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
      const expired = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: now }));
      const unconfigured = yield* receiver(Option.none());

      const writersOff = yield* receiver(
        capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
        "retry",
      );

      const wired = wire(retry(sam, r1));
      const request = yield* rpcLine(wired);

      const forgedKeys = { authority: "record", record: true, operatorId: "owner" };
      const forgedPayload = { ...wired, ...forgedKeys, input: { ...wired.input, ...forgedKeys } };

      const forged = yield* rpcLine(forgedPayload);

      const none = yield* post({ fetch: configured, body: request, headers: {} });
      const wrongKeyed = yield* post({ fetch: configured, body: request, headers: bearer(wrongKey) });
      const basic = yield* post({ fetch: configured, body: request, headers: { authorization: `Basic ${keyA}` } });
      const noToken = yield* post({ fetch: configured, body: request, headers: { authorization: "Bearer" } });

      const extraToken = yield* post({
        fetch: configured,
        body: request,
        headers: { authorization: `Bearer ${keyA} ${keyA}` },
      });

      const clientSession = yield* post({ fetch: configured, body: request, headers: { cookie: "session=sam" } });

      const messageHeaderOnlyLine = yield* rpcLine(wire(retry(sam, r1)), [["authorization", `Bearer ${keyA}`]]);
      const messageHeaderOnly = yield* post({ fetch: configured, body: messageHeaderOnlyLine, headers: {} });

      const expiredKey = yield* post({ fetch: expired, body: request, headers: bearer(keyA) });
      const unconfiguredKey = yield* post({ fetch: unconfigured, body: request, headers: bearer(keyA) });

      const forgedAuthority = yield* post({
        fetch: writersOff,
        body: forged,
        headers: { ...bearer(keyA), "x-account-resolution": "record" },
      });

      const refusals = {
        none,
        wrongKey: wrongKeyed,
        basic,
        noToken,
        extraToken,
        clientSession,
        messageHeaderOnly,
        expired: expiredKey,
        unconfigured: unconfiguredKey,
        forgedAuthority,
      };

      const afterRefusals = yield* accountWrite(sam);
      const sendsAfterRefusals = sends();

      const hostileMessageHeaders = yield* rpcLine(wire(retry(sam, r1)), [
        ["authorization", `Bearer ${wrongKey}`],
        ["x-account-resolution", "retry"],
      ]);

      const first = yield* post({ fetch: configured, body: hostileMessageHeaders, headers: bearer(keyA) });

      expect({ refusals, afterRefusals, sendsAfterRefusals, first, writes }).toStrictEqual({
        refusals: {
          none: unauthorized,
          wrongKey: unauthorized,
          basic: unauthorized,
          noToken: unauthorized,
          extraToken: unauthorized,
          clientSession: unauthorized,
          messageHeaderOnly: unauthorized,
          expired: unauthorized,
          unconfigured: unavailable,
          forgedAuthority: writersDisabled,
        },
        afterRefusals: resolutionRequired,
        sendsAfterRefusals: 0,
        first: succeeded(exitText("u-sam", retriedText(r1))),
        writes: ["u-sam"],
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
  },
);

const capabilityFrom = (env: Record.ReadonlyRecord<string, string>, phase = "runtime") =>
  MaintenanceAdmissionModule.readClientMaintenanceCapability.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.orElse(
        ConfigProvider.fromUnknown({ ALCHEMY_PHASE: phase }),
        runtimeConfigProvider(ConfigProvider.fromUnknown(env, { preserveEmptyStrings: true })),
      ),
    ),
  );

const validSettings = {
  CLIENT_MAINTENANCE_KEY: keyA,
  CLIENT_MAINTENANCE_CREDENTIAL_ID: "owner-1",
  CLIENT_MAINTENANCE_EXPIRES_AT: "2026-12-01T00:00:00.000Z",
};

it.effect(
  "reads one capability from its three settings, and a missing or malformed one leaves only maintenance unavailable",
  () =>
    Effect.gen(function* () {
      const read = yield* Effect.all(
        {
          valid: capabilityFrom(validSettings),
          atPlan: capabilityFrom(validSettings, "plan"),
          missing: capabilityFrom({}),
          keyOnly: capabilityFrom({ CLIENT_MAINTENANCE_KEY: keyA }),
          shortKey: capabilityFrom({ ...validSettings, CLIENT_MAINTENANCE_KEY: "short-key" }),
          emailCredentialId: capabilityFrom({
            ...validSettings,
            CLIENT_MAINTENANCE_CREDENTIAL_ID: "owner@example.com",
          }),
          dateOnlyExpiry: capabilityFrom({ ...validSettings, CLIENT_MAINTENANCE_EXPIRES_AT: "next month" }),
        },
        { concurrency: 1 },
      );

      const { client, receiver } = yield* world();
      const fetch = yield* receiver(read.shortKey);
      const maintenanceLine = yield* rpcLine(wire(retry(alex, r1)));
      const maintenance = yield* post({ fetch, body: maintenanceLine, headers: bearer("short-key") });
      const started = yield* client.StartOnboarding({ userId: alex }, as("session=alex"));

      expect({
        valid: Option.map(read.valid, (entry) => ({
          key: Redacted.value(entry.key),
          credentialId: entry.credentialId,
          expiresAt: DateTime.formatIso(entry.expiresAt),
        })),
        unusable: [read.atPlan, read.missing, read.keyOnly, read.shortKey, read.emailCredentialId, read.dateOnlyExpiry],
        maintenance,
        started: started.reply,
      }).toStrictEqual({
        valid: Option.some({ key: keyA, credentialId: "owner-1", expiresAt: "2026-12-01T00:00:00.000Z" }),
        unusable: Array.makeBy(6, () => Option.none()),
        maintenance: unavailable,
        started: { state: "in-progress", next: ["profile"] },
      });
    }).pipe(Effect.scoped),
);

it.effect("refuses any command id but the request's own maintenance id before Domain looks up a receipt", () => {
  const { sends, tracer } = traced();

  return Effect.gen(function* () {
    const { requireResolution, receiver } = yield* world();
    yield* requireResolution(sam, "session=sam");
    const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
    const maintenance = yield* maintenanceClient(fetch, keyA);
    const { input } = retry(sam, r1);

    const refusedWith = (commandId: string) => Effect.flip(maintenance.ResolveAccountResolution(input, { commandId }));

    const refused = yield* Effect.all(
      {
        omitted: Effect.flip(maintenance.ResolveAccountResolution(input)),
        unsuffixedOrClientOwnedByMaintenanceV1: refusedWith(`maintenance:v1:${r1}`),
        anotherRequestsId: refusedWith(maintenanceCommandIdOf(r2)),
        ownersSubmit: refusedWith(samSubmitId),
        recheck: refusedWith("recheck:3"),
        reminder: refusedWith("remind:12h:1"),
        churn: refusedWith("churn:1"),
      },
      { concurrency: 1 },
    );

    const sendsAfterRefusals = sends();
    const exact = yield* maintenance.ResolveAccountResolution(...sent(retry(sam, r1)));

    expect({ refused, sendsAfterRefusals, exact }).toStrictEqual({
      refused: Record.map(refused, () => MaintenanceCommandIdRefused.make({})),
      sendsAfterRefusals: 0,
      exact: {
        reply: retried(r1),
        stream: "ClientOnboarding/u-sam",
        version: 5,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
      },
    });
    expect(Array.every(Record.values(refused), Schema.is(MaintenanceCommandIdRefused))).toBe(true);
  }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
});

const deletedReply = (input: {
  readonly outcome: "deleted" | "already-deleted";
  readonly version: number;
  readonly target?: string | undefined;
}) => {
  const target = input.target ?? "u-sam";

  return {
    reply: { outcome: input.outcome, requestedAt: now },
    stream: `ClientOnboarding/${target}`,
    version: input.version,
    commits: [{ stream: `ClientOnboarding/${target}`, version: input.version }],
  };
};

it.effect(
  "deletes one client's account for an admitted request while resolution writers are off, and a resend returns its first receipt",
  () =>
    Effect.gen(function* () {
      const { client, settled, erasures, authDeletes, receiver, services } = yield* world();
      yield* client.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, as("session=sam"));

      const writersOff = yield* receiver(
        capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
        "retry",
      );

      const owner = yield* deletionClient(writersOff, keyA);

      const first = yield* owner.DeleteClientAccount(...sent(deletion(sam, r1)));
      const resent = yield* owner.DeleteClientAccount(...sent(deletion(sam, r1)));
      const resolutionWhileOffLine = yield* rpcLine(wire(retry(sam, r2)));

      const resolutionWhileOff = yield* post({
        fetch: writersOff,
        body: resolutionWhileOffLine,
        headers: bearer(keyA),
      });

      yield* settled;
      const later = yield* owner.DeleteClientAccount(...sent(deletion(sam, r2)));
      const state = yield* Context.get(services, ClientOnboarding).get(sam);

      expect({ first, resent, later, resolutionWhileOff, erasures, authDeletes, state }).toStrictEqual({
        first: deletedReply({ outcome: "deleted", version: 2 }),
        resent: deletedReply({ outcome: "deleted", version: 2 }),
        later: deletedReply({ outcome: "already-deleted", version: 2 }),
        resolutionWhileOff: writersDisabled,
        erasures: [{ userId: sam, through: ErasedThrough.make(2) }],
        authDeletes: ["u-sam"],
        state: ClientOnboardingState.cases.Deleted.make({ requestedAt: now, erasedThrough: ErasedThrough.make(2) }),
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "records a deletion for a target that never started onboarding, so its auth user is deleted and it cannot start",
  () =>
    Effect.gen(function* () {
      const { client, settled, erasures, authDeletes, receiver } = yield* world();
      const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
      const owner = yield* deletionClient(fetch, keyA);

      const deleted = yield* owner.DeleteClientAccount(...sent(deletion(alex, r3)));
      yield* settled;
      const started = yield* client.StartOnboarding({ userId: alex }, as("session=alex"));

      expect({ deleted, erasures, authDeletes, started: started.reply }).toStrictEqual({
        deleted: deletedReply({ outcome: "deleted", version: 1, target: "u-alex" }),
        erasures: [{ userId: alex, through: ErasedThrough.make(1) }],
        authDeletes: ["u-alex"],
        started: { state: "not-started", next: [] },
      });
    }).pipe(Effect.scoped),
);

it.effect("refuses a deletion without the current capability or under another command id, and deletes nothing", () =>
  Effect.gen(function* () {
    const { client, settled, erasures, authDeletes, receiver, services } = yield* world();
    yield* client.StartOnboarding({ userId: sam }, as("session=sam"));
    const configured = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
    const expired = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: now }));
    const unconfigured = yield* receiver(Option.none());
    const owner = yield* deletionClient(configured, keyA);
    const request = yield* deletionLine(deletion(sam, r1));

    const refusals = yield* Effect.all(
      {
        none: post({ fetch: configured, body: request, headers: {}, ...asDeletion }),
        wrongKey: post({ fetch: configured, body: request, headers: bearer(wrongKey), ...asDeletion }),
        clientSession: post({ fetch: configured, body: request, headers: { cookie: "session=sam" }, ...asDeletion }),
        expired: post({ fetch: expired, body: request, headers: bearer(keyA), ...asDeletion }),
        unconfigured: post({ fetch: unconfigured, body: request, headers: bearer(keyA), ...asDeletion }),
        anotherRequestsId: Effect.flip(
          owner.DeleteClientAccount(...sent({ ...deletion(sam, r1), commandId: maintenanceCommandIdOf(r2) })),
        ),
        clientCommandId: Effect.flip(
          owner.DeleteClientAccount(...sent({ ...deletion(sam, r1), commandId: samSubmitId })),
        ),
      },
      { concurrency: 1 },
    );

    yield* settled;
    const progress = yield* Context.get(services, ClientOnboarding).get(sam);

    expect({ refusals, erasures, authDeletes, progress: progress._tag }).toStrictEqual({
      refusals: {
        none: unauthorized,
        wrongKey: unauthorized,
        clientSession: unauthorized,
        expired: unauthorized,
        unconfigured: unavailable,
        anotherRequestsId: MaintenanceCommandIdRefused.make({}),
        clientCommandId: MaintenanceCommandIdRefused.make({}),
      },
      erasures: [],
      authDeletes: [],
      progress: "NeedsProfile",
    });
  }).pipe(Effect.scoped),
);

const asPreview = { path: CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH };

const previewOf = (target: DeletionTarget) => encodeJson({ target }).pipe(Effect.orDie);

const previewById = (userId: string) => previewOf(DeletionTarget.cases.UserId.make({ userId: UserId.make(userId) }));

const previewByEmail = (email: string) => previewOf(DeletionTarget.cases.Email.make({ email }));

it.effect(
  "previews a deletion by user id or address while writers are off, naming the account and the workflow, and asks nothing for a refused one",
  () =>
    Effect.gen(function* () {
      const { client, receiver, described } = yield* world();
      yield* client.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, as("session=sam"));

      const writersOff = yield* receiver(
        capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
        "retry",
      );

      const expired = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: now }), "retry");
      const admitted = { ...json, ...bearer(keyA) };
      const samById = yield* previewById("u-sam");
      const samByEmail = yield* previewByEmail("sam@example.com");
      const ownerById = yield* previewById("u-owner");
      const nobodyById = yield* previewById("u-nobody");
      const nobodyByEmail = yield* previewByEmail("nobody@example.com");
      const notAnAddressBody = yield* previewByEmail("sam at example.com");
      const downById = yield* previewById("u-down");

      const refusals = yield* Effect.all(
        {
          noKey: post({ fetch: writersOff, body: samById, headers: json, ...asPreview }),
          wrongKey: post({ fetch: writersOff, body: samById, headers: { ...json, ...bearer(wrongKey) }, ...asPreview }),
          expired: post({ fetch: expired, body: samById, headers: admitted, ...asPreview }),
        },
        { concurrency: 1 },
      );

      const askedWhileRefused = described.length;

      const previews = yield* Effect.all(
        {
          clientById: post({ fetch: writersOff, body: samById, headers: admitted, ...asPreview }),
          clientByEmail: post({ fetch: writersOff, body: samByEmail, headers: admitted, ...asPreview }),
          notClient: post({ fetch: writersOff, body: ownerById, headers: admitted, ...asPreview }),
          missingById: post({ fetch: writersOff, body: nobodyById, headers: admitted, ...asPreview }),
          noUserByEmail: post({ fetch: writersOff, body: nobodyByEmail, headers: admitted, ...asPreview }),
          notAnAddress: post({ fetch: writersOff, body: notAnAddressBody, headers: admitted, ...asPreview }),
          authDown: post({ fetch: writersOff, body: downById, headers: admitted, ...asPreview }),
          ndjson: post({ fetch: writersOff, body: samById, headers: bearer(keyA), ...asPreview }),
        },
        { concurrency: 1 },
      );

      expect({ refusals, askedWhileRefused, previews, described }).toStrictEqual({
        refusals: { noKey: unauthorized, wrongKey: unauthorized, expired: unauthorized },
        askedWhileRefused: 0,
        previews: {
          clientById: {
            ...empty(200),
            text: '{"_tag":"Resolved","userId":"u-sam","account":"client","state":{"_tag":"NotFinishing"}}',
          },
          clientByEmail: {
            ...empty(200),
            text: '{"_tag":"Resolved","userId":"u-sam","account":"client","state":{"_tag":"NotFinishing"}}',
          },
          notClient: {
            ...empty(200),
            text: '{"_tag":"Resolved","userId":"u-owner","account":"not-client","state":{"_tag":"NotStarted"}}',
          },
          missingById: {
            ...empty(200),
            text: '{"_tag":"Resolved","userId":"u-nobody","account":"missing","state":{"_tag":"NotStarted"}}',
          },
          noUserByEmail: { ...empty(200), text: '{"_tag":"NoUser"}' },
          notAnAddress: empty(400),
          authDown: empty(503),
          ndjson: empty(415),
        },
        described: ["u-sam", "sam@example.com", "u-owner", "u-nobody", "nobody@example.com", "u-down"],
      });
    }).pipe(Effect.scoped),
);

it.effect("logs each admitted owner deletion with its user id and request id, and no refused one", () => {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(line);
  });

  return Effect.gen(function* () {
    const { receiver } = yield* world();
    const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }), "retry");
    const owner = yield* deletionClient(fetch, keyA);

    yield* owner.DeleteClientAccount(...sent(deletion(sam, r1)));
    yield* Effect.flip(
      owner.DeleteClientAccount(...sent({ ...deletion(alex, r2), commandId: maintenanceCommandIdOf(r3) })),
    );
    const requestLine = yield* deletionLine(deletion(alex, r2));
    yield* post({ fetch, body: requestLine, headers: bearer(wrongKey), ...asDeletion });

    expect(Function.pipe(lines, Array.filter(String.includes("deletion")), Array.map(stripLogPrefix))).toStrictEqual([
      `level=INFO message="Client account deletion requested" userId=u-sam requestId=${r1}`,
    ]);
  }).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([capture])), Effect.scoped);
});

const json = { "content-type": "application/json" };

const inspectSam = '{"target":"u-sam"}';

const asInspect = { path: CLIENT_MAINTENANCE_INSPECT_PATH };

const samRequiresResolution = {
  status: 200,
  text: '{"_tag":"ResolutionRequired","attempt":1,"reason":"missing-user","at":"2026-11-03T09:00:00.000Z","clock":{"openedAt":"2026-11-03T09:00:00.000Z","reviewAt":"2026-11-10T09:00:00.000Z","expiresAt":"2026-12-03T09:00:00.000Z"}}',
  challenge: null,
  allow: null,
};

it.effect("inspects one target's account write for an admitted request, and reads nothing for a refused one", () =>
  Effect.gen(function* () {
    const { requireResolution, receiver, countingReads } = yield* world(profileCanary);
    yield* requireResolution(sam, "session=sam");
    const { counted, reads } = countingReads();

    const configured = yield* receiver(
      capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
      "record",
      counted,
    );

    const expired = yield* receiver(
      capability({ key: keyA, credentialId: "owner-1", expiresAt: now }),
      "record",
      counted,
    );

    const noKey = yield* post({ fetch: configured, body: inspectSam, headers: json, ...asInspect });

    const wrong = yield* post({
      fetch: configured,
      body: inspectSam,
      headers: { ...json, ...bearer(wrongKey) },
      ...asInspect,
    });

    const afterExpiry = yield* post({
      fetch: expired,
      body: inspectSam,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    const refusedReads = reads.length;

    const admitted = yield* post({
      fetch: configured,
      body: inspectSam,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    const inspectNobody = yield* encodeJson({ target: "u-nobody" }).pipe(Effect.orDie);

    const missing = yield* post({
      fetch: configured,
      body: inspectNobody,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    const emptyTarget = yield* encodeJson({ target: "" }).pipe(Effect.orDie);

    const malformed = yield* post({
      fetch: configured,
      body: emptyTarget,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    const ndjson = yield* post({ fetch: configured, body: inspectSam, headers: bearer(keyA), ...asInspect });

    const viaGet = yield* post({
      fetch: configured,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
      method: "GET",
    });

    expect({
      noKey,
      wrong,
      afterExpiry,
      refusedReads,
      admitted,
      missing,
      malformed,
      ndjson,
      viaGet,
      reads,
    }).toStrictEqual({
      noKey: unauthorized,
      wrong: unauthorized,
      afterExpiry: unauthorized,
      refusedReads: 0,
      admitted: samRequiresResolution,
      missing: { status: 200, text: '{"_tag":"NotStarted"}', challenge: null, allow: null },
      malformed: empty(400),
      ndjson: empty(415),
      viaGet: empty(405, "POST"),
      reads: [sam, UserId.make("u-nobody")],
    });
  }).pipe(Effect.scoped),
);

it.effect("inspects for an admitted request while writers are off, and still reads nothing for a refused one", () => {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(line);
  });

  return Effect.gen(function* () {
    const { requireResolution, receiver, countingReads } = yield* world(profileCanary);
    yield* requireResolution(sam, "session=sam");
    const { counted, reads } = countingReads();

    const writersOff = yield* receiver(
      capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
      "retry",
      counted,
    );

    const expired = yield* receiver(
      capability({ key: keyA, credentialId: "owner-1", expiresAt: now }),
      "retry",
      counted,
    );

    const unconfigured = yield* receiver(Option.none(), "retry", counted);
    lines.splice(0);

    const noKey = yield* post({ fetch: writersOff, body: inspectSam, headers: json, ...asInspect });

    const wrongKeyed = yield* post({
      fetch: writersOff,
      body: inspectSam,
      headers: { ...json, ...bearer(wrongKey) },
      ...asInspect,
    });

    const afterExpiry = yield* post({
      fetch: expired,
      body: inspectSam,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    const unconfiguredKey = yield* post({
      fetch: unconfigured,
      body: inspectSam,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    const refusals = { noKey, wrongKey: wrongKeyed, afterExpiry, unconfigured: unconfiguredKey };

    const refusedReads = reads.length;

    const admitted = yield* post({
      fetch: writersOff,
      body: inspectSam,
      headers: { ...json, ...bearer(keyA) },
      ...asInspect,
    });

    expect({
      refusals,
      refusedReads,
      admitted,
      reads,
      logged: Array.map(lines, stripLogPrefix),
    }).toStrictEqual({
      refusals: { noKey: unauthorized, wrongKey: unauthorized, afterExpiry: unauthorized, unconfigured: unavailable },
      refusedReads: 0,
      admitted: samRequiresResolution,
      reads: [sam],
      logged: [
        'level=WARN message="Client maintenance refused" reason=MaintenanceUnauthorized',
        'level=WARN message="Client maintenance refused" reason=MaintenanceUnauthorized',
        'level=WARN message="Client maintenance refused" reason=MaintenanceUnauthorized',
        'level=WARN message="Client maintenance refused" reason=MaintenanceUnavailable',
        'level=INFO message="Client maintenance admitted" credentialId=owner-1',
      ],
    });
  }).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([capture])), Effect.scoped);
});

const asReapply = { path: CLIENT_MAINTENANCE_REAPPLY_PATH };

it.effect(
  "reapplies one target's ledger entries for an admitted request, even with writers off, answers 503 when the ledger or the auth Worker fails, and none refused",
  () =>
    Effect.gen(function* () {
      const { receiver, reapplied } = yield* world();
      const configured = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));

      const writersOff = yield* receiver(
        capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
        "retry",
      );

      const expired = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: now }));
      const unconfigured = yield* receiver(Option.none());
      const keyed = { ...json, ...bearer(keyA) };

      const noKey = yield* post({ fetch: configured, body: inspectSam, headers: json, ...asReapply });

      const wrongKeyed = yield* post({
        fetch: configured,
        body: inspectSam,
        headers: { ...json, ...bearer(wrongKey) },
        ...asReapply,
      });

      const afterExpiry = yield* post({ fetch: expired, body: inspectSam, headers: keyed, ...asReapply });
      const unconfiguredKey = yield* post({ fetch: unconfigured, body: inspectSam, headers: keyed, ...asReapply });
      const refusals = { noKey, wrongKey: wrongKeyed, afterExpiry, unconfigured: unconfiguredKey };

      const refusedReapplies = reapplied.length;
      const admitted = yield* post({ fetch: configured, body: inspectSam, headers: keyed, ...asReapply });
      const withWritersOff = yield* post({ fetch: writersOff, body: inspectSam, headers: keyed, ...asReapply });
      const alexBody = yield* encodeJson({ target: "u-alex" }).pipe(Effect.orDie);
      const downBody = yield* encodeJson({ target: "u-down" }).pipe(Effect.orDie);
      const authDownBody = yield* encodeJson({ target: "u-auth-down" }).pipe(Effect.orDie);
      const emptyTarget = yield* encodeJson({ target: "" }).pipe(Effect.orDie);
      const noEntries = yield* post({ fetch: configured, body: alexBody, headers: keyed, ...asReapply });

      const ledgerDown = yield* WithLogLines.withLogLines(
        post({ fetch: configured, body: downBody, headers: keyed, ...asReapply }),
      );

      const authDown = yield* WithLogLines.withLogLines(
        post({ fetch: configured, body: authDownBody, headers: keyed, ...asReapply }),
      );

      const malformed = yield* post({ fetch: configured, body: emptyTarget, headers: keyed, ...asReapply });
      const ndjson = yield* post({ fetch: configured, body: inspectSam, headers: bearer(keyA), ...asReapply });
      const viaGet = yield* post({ fetch: configured, headers: keyed, ...asReapply, method: "GET" });

      const samReapplied = {
        status: 200,
        text: '{"version":{"before":4,"after":9},"reapplied":[{"through":8,"mode":"unresolved","recordedAt":"2026-11-03T09:00:00.000Z","result":{"_tag":"Erased","counts":{"events":8,"receipts":6,"outbox":0,"scheduled":0,"inbox":1}}}]}',
        challenge: null,
        allow: null,
      };

      expect({
        refusals,
        refusedReapplies,
        admitted,
        withWritersOff,
        noEntries,
        ledgerDown,
        authDown,
        malformed,
        ndjson,
        viaGet,
        reapplied,
      }).toStrictEqual({
        refusals: { noKey: unauthorized, wrongKey: unauthorized, afterExpiry: unauthorized, unconfigured: unavailable },
        refusedReapplies: 0,
        admitted: samReapplied,
        withWritersOff: samReapplied,
        noEntries: {
          status: 200,
          text: '{"version":{"before":0,"after":0},"reapplied":[]}',
          challenge: null,
          allow: null,
        },
        ledgerDown: {
          result: empty(503),
          lines: [
            'level=INFO message="Client maintenance admitted" credentialId=owner-1',
            'level=WARN message="Client maintenance reapply unavailable" userId=u-down error=CaseErasureLedgerUnavailable',
          ],
        },
        authDown: {
          result: empty(503),
          lines: [
            'level=INFO message="Client maintenance admitted" credentialId=owner-1',
            'level=WARN message="Client maintenance reapply unavailable" userId=u-auth-down error=AccountUpdateFailed',
          ],
        },
        malformed: empty(400),
        ndjson: empty(415),
        viaGet: empty(405, "POST"),
        reapplied: [sam, sam, alex],
      });
    }).pipe(Effect.scoped),
);

it.effect("replays an accepted decision to a rotated capability, and to no expired, revoked or disabled one", () => {
  const { sends, tracer } = traced();
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(line);
  });

  return Effect.gen(function* () {
    const { settled, requireResolution, receiver } = yield* world();
    yield* requireResolution(sam, "session=sam");
    const before = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));

    const rotated = yield* receiver(
      capability({ key: keyB, credentialId: "owner-2", expiresAt: DateTime.add(now, { hours: 2 }) }),
    );

    const disabled = yield* receiver(
      capability({ key: keyB, credentialId: "owner-2", expiresAt: DateTime.add(now, { hours: 2 }) }),
      "retry",
    );

    const firstClient = yield* maintenanceClient(before, keyA);
    const rotatedClient = yield* maintenanceClient(rotated, keyB);
    const resend = yield* rpcLine(wire(retry(sam, r1)));

    const first = yield* firstClient.ResolveAccountResolution(...sent(retry(sam, r1)));
    yield* settled;
    const replayed = yield* rotatedClient.ResolveAccountResolution(...sent(retry(sam, r1)));
    const revoked = yield* post({ fetch: rotated, body: resend, headers: bearer(keyA) });

    const whileDisabled = yield* post({ fetch: disabled, body: resend, headers: bearer(keyB) }).pipe(
      Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
    );

    yield* TestClock.adjust("3 hours");
    const afterExpiry = yield* post({ fetch: rotated, body: resend, headers: bearer(keyB) });

    expect({
      first,
      replayed,
      revoked,
      whileDisabled,
      afterExpiry,
      sends: sends(),
      loggedWhileDisabled: Array.map(lines, stripLogPrefix),
    }).toStrictEqual({
      first: {
        reply: retried(r1),
        stream: "ClientOnboarding/u-sam",
        version: 5,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
      },
      replayed: {
        reply: retried(r1),
        stream: "ClientOnboarding/u-sam",
        version: 5,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
      },
      revoked: unauthorized,
      whileDisabled: writersDisabled,
      afterExpiry: unauthorized,
      sends: 2,
      loggedWhileDisabled: [
        'level=INFO message="Client maintenance admitted" credentialId=owner-2',
        'level=WARN message="Client maintenance refused" reason=MaintenanceDisabled',
      ],
    });
  }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
});

it.effect(
  "admits each sequential request on its own, so a refused caller between two admitted ones gets nothing",
  () => {
    const { sends, tracer } = traced();

    return Effect.gen(function* () {
      const { requireResolution, receiver } = yield* world();
      yield* requireResolution(sam, "session=sam");
      yield* requireResolution(alex, "session=alex");
      const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));

      const aLine = yield* rpcLine(wire(retry(sam, r1)));
      const a = yield* post({ fetch, body: aLine, headers: bearer(keyA) });
      const bLine = yield* rpcLine(wire(retry(alex, r2)));
      const b = yield* post({ fetch, body: bLine, headers: bearer(wrongKey) });
      const cLine = yield* rpcLine(wire(abandon(alex, r3)));
      const c = yield* post({ fetch, body: cLine, headers: bearer(keyA) });

      expect({ a, b, c, sends: sends() }).toStrictEqual({
        a: succeeded(exitText("u-sam", retriedText(r1))),
        b: unauthorized,
        c: succeeded(exitText("u-alex", abandonedText(r3))),
        sends: 2,
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
  },
);

interface SeenAtSend {
  readonly headers: ReadonlyArray<string>;
  readonly nativeRequest: boolean;
}

const observingSends = (services: Context.Context<Internals>, seen: globalThis.Array<Option.Option<SeenAtSend>>) => {
  const internals = Context.get(services, Internals);

  const commands = Function.pipe(
    Array.fromIterable(internals.commands),
    Array.map(
      ([tag, client]) =>
        [
          tag,
          {
            ...client,
            send: (...args: Parameters<typeof client.send>) =>
              Effect.serviceOption(HttpServerRequest.HttpServerRequest).pipe(
                Effect.flatMap((maybeRequest) => {
                  seen.push(
                    Option.map(maybeRequest, (request) => ({
                      headers: Array.fromIterable(new globalThis.Headers(request.headers).keys()),
                      nativeRequest: request.source instanceof Request,
                    })),
                  );

                  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Domain's untyped ClientImpl.send fails with the command's rejections as unknown; this observer passes them through unchanged.
                  return client.send(...args);
                }),
              ),
          },
        ] as const,
    ),
    (entries) => new Map(entries),
  );

  return Context.make(Internals, { ...internals, commands });
};

const heldBody = (input: {
  readonly body: string;
  readonly reading: Deferred.Deferred<void>;
  readonly released: Promise<void>;
}) =>
  new ReadableStream<Uint8Array>(
    {
      // oxlint-disable-next-line effecttsgo/async-function -- ReadableStream's pull returns a Promise; it waits on the test's release before it yields the body.
      pull: async (controller) => {
        Deferred.doneUnsafe(input.reading, Exit.void);
        await input.released;
        controller.enqueue(new TextEncoder().encode(input.body));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );

it.effect(
  "holds an admitted request open while a refused and an admitted caller pass it, and each keeps its own outcome",
  () => {
    const { sends, tracer } = traced();

    return Effect.gen(function* () {
      const { requireResolution, receiver } = yield* world();
      yield* requireResolution(sam, "session=sam");
      yield* requireResolution(alex, "session=alex");
      const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
      const reading = yield* Deferred.make<void>();
      let release = () => {};

      // oxlint-disable-next-line effecttsgo/new-promise -- heldBody's ReadableStream pull awaits a plain Promise, and only this resolver releases it.
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });

      const heldLine = yield* rpcLine(wire(retry(sam, r1)));

      const held = yield* serve(
        fetch,
        new Request(`${origin}${CLIENT_MAINTENANCE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/x-ndjson", ...bearer(keyA) },
          body: heldBody({ body: heldLine, reading, released }),
          duplex: "half",
        }),
      ).pipe(Effect.flatMap(readAnswer), Effect.forkChild);

      yield* Deferred.await(reading);
      const sendsWhileHeld = sends();
      const refusedLine = yield* rpcLine(wire(retry(alex, r2)));
      const refused = yield* post({ fetch, body: refusedLine, headers: bearer(wrongKey) });
      const passingLine = yield* rpcLine(wire(abandon(alex, r3)));
      const passing = yield* post({ fetch, body: passingLine, headers: bearer(keyA) });
      yield* Effect.sync(() => release());
      const heldOutcome = yield* Fiber.join(held);

      expect({ sendsWhileHeld, refused, passing, heldOutcome, sends: sends() }).toStrictEqual({
        sendsWhileHeld: 0,
        refused: unauthorized,
        passing: succeeded(exitText("u-alex", abandonedText(r3))),
        heldOutcome: succeeded(exitText("u-sam", retriedText(r1))),
        sends: 2,
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
  },
);

it.effect(
  "answers only an NDJSON POST to its one path, and keeps the key, cookie and profile out of its logs and traces",
  () => {
    const { spans, sends, tracer } = traced();
    const lines: globalThis.Array<string> = [];

    const capture = Logger.map(Logger.formatLogFmt, (line) => {
      lines.push(line);
    });

    return Effect.gen(function* () {
      const { requireResolution, receiver, services } = yield* world(profileCanary);
      yield* requireResolution(sam, "session=sam");
      const seen: globalThis.Array<Option.Option<SeenAtSend>> = [];

      const fetch = yield* receiver(
        capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
        "record",
        observingSends(services, seen),
      );

      const request = yield* rpcLine(wire(retry(sam, r1)));
      const caller = { ...bearer(keyA), cookie: `session=sam; probe=${cookieCanary}` };

      const otherPath = yield* post({ fetch, body: request, headers: caller, path: "/maintenance/other" });

      const withQuery = yield* post({
        fetch,
        body: request,
        headers: caller,
        path: `${CLIENT_MAINTENANCE_PATH}?retry=1`,
      });

      const subPath = yield* post({
        fetch,
        body: request,
        headers: caller,
        path: `${CLIENT_MAINTENANCE_PATH}/retry`,
      });

      const doubleSlash = yield* post({
        fetch,
        body: request,
        headers: caller,
        path: `${CLIENT_MAINTENANCE_PATH}//`,
      });

      const get = yield* post({ fetch, body: request, headers: caller, method: "GET" });

      const getUpgrade = yield* post({
        fetch,
        body: request,
        headers: { ...caller, upgrade: "websocket" },
        method: "GET",
      });

      const postUpgrade = yield* post({ fetch, body: request, headers: { ...caller, upgrade: "websocket" } });
      const plainText = yield* post({ fetch, body: request, headers: { ...caller, "content-type": "text/plain" } });

      const oversized = yield* post({
        fetch,
        body: `${request}${Function.pipe(" ", String.repeat(2048))}`,
        headers: caller,
      });

      const noBody = yield* post({ fetch, headers: caller });

      const boundaries = {
        otherPath,
        withQuery,
        subPath,
        doubleSlash,
        get,
        getUpgrade,
        postUpgrade,
        plainText,
        oversized,
        noBody,
      };

      const sendsAtBoundaries = sends();

      const wrong = yield* post({
        fetch,
        body: request,
        headers: { ...bearer(wrongKey), cookie: `probe=${cookieCanary}` },
      });

      const admitted = yield* post({ fetch, body: request, headers: caller });

      const recorded = yield* encodeJson([
        lines,
        Array.map(spans, (span) => [
          span.name,
          Record.fromEntries(span.attributes),
          Array.map(span.events, ([event, , eventAttributes]) => [event, eventAttributes]),
        ]),
      ]).pipe(Effect.orDie);

      const maybeNeighbour = Array.findFirst(spans, (span) => span.name === sendSpanName);

      expect({
        boundaries,
        sendsAtBoundaries,
        wrong,
        admitted: admitted.status,
        neighbourOutcome: maybeNeighbour.pipe(
          Option.map((span) => span.attributes.get("domain.outcome")),
          Option.getOrUndefined,
        ),
        seen,
        logged: Array.map(lines, stripLogPrefix),
      }).toStrictEqual({
        boundaries: {
          otherPath: empty(404),
          withQuery: empty(404),
          subPath: empty(404),
          doubleSlash: empty(404),
          get: empty(405, "POST"),
          getUpgrade: empty(405, "POST"),
          postUpgrade: empty(400),
          plainText: empty(415),
          oversized: empty(413),
          noBody: empty(400),
        },
        sendsAtBoundaries: 0,
        wrong: unauthorized,
        admitted: 200,
        neighbourOutcome: "accepted",
        seen: [Option.some({ headers: ["content-length", "content-type"], nativeRequest: false })],
        logged: expect.arrayContaining([
          'level=WARN message="Client maintenance refused" reason=MaintenanceUnauthorized',
          'level=INFO message="Client maintenance admitted" credentialId=owner-1',
        ]),
      });

      for (const secret of [keyA, wrongKey, cookieCanary, profileCanary]) {
        expect(recorded).not.toContain(secret);
      }
    }).pipe(
      Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
      Effect.provideService(References.MinimumLogLevel, "All"),
      Effect.provideService(Tracer.Tracer, tracer),
      Effect.scoped,
    );
  },
);

it.effect("keeps the Cloudflare tracer's own span active for its context hook under the Onboarding event tracer", () =>
  Effect.gen(function* () {
    const owner = yield* eventTracer;
    const made = new Set<Tracer.Span>();
    const active: globalThis.Array<Tracer.Span> = [];

    const tracer = Tracer.make({
      span: (options) => {
        const span = owner.span(options);
        made.add(span);

        return span;
      },
      context: (primitive, fiber) => {
        const span = fiber.cache.span;

        if (span !== undefined && Predicate.isTagged(span, "Span") && made.has(span)) {
          active.push(span);
        }

        return owner.context === undefined
          ? primitive["~effect/Effect/evaluate"](fiber)
          : owner.context(primitive, fiber);
      },
    });

    yield* Effect.void.pipe(Effect.withSpan("context-control"), Effect.provideService(Tracer.Tracer, tracer));
    const CloudflareSpan = Array.fromIterable(made)[0]?.constructor;
    const recognised = (span: Tracer.Span) => CloudflareSpan !== undefined && span instanceof CloudflareSpan;
    const controlSeen = active.length > 0 && Array.every(active, recognised);

    const { requireResolution, receiver } = yield* world();
    yield* requireResolution(sam, "session=sam");
    const configured = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
    const fetch = inEvent(configured, tracer);
    active.splice(0);

    const refusedLine = yield* rpcLine(wire(abandon(sam, r1)));
    const refused = yield* post({ fetch, body: refusedLine, headers: bearer(wrongKey) });
    const acceptedLine = yield* rpcLine(wire(abandon(sam, r1)));
    const accepted = yield* post({ fetch, body: acceptedLine, headers: bearer(keyA) });

    const names = Function.pipe(
      active,
      Array.map((span) => span.name),
      (values) => new Set(values),
    );

    expect({
      cloudflareClass: CloudflareSpan?.name,
      controlSeen,
      plainSpanRecognised: recognised(
        new Tracer.NativeSpan({
          name: "plain",
          parent: Option.none(),
          annotations: Context.empty(),
          links: [],
          startTime: 0n,
          kind: "internal",
          sampled: true,
        }),
      ),
      refused,
      accepted,
      contextsPreserved: active.length > 0 && Array.every(active, recognised),
      admissionSeen: names.has("MaintenanceAdmission.admit"),
      handlerSeen: names.has("ResolveAccountResolution"),
      sendSeen: names.has(sendSpanName),
    }).toStrictEqual({
      cloudflareClass: "Span",
      controlSeen: true,
      plainSpanRecognised: false,
      refused: unauthorized,
      accepted: succeeded(exitText("u-sam", abandonedText(r1))),
      contextsPreserved: true,
      admissionSeen: true,
      handlerSeen: true,
      sendSeen: true,
    });
  }).pipe(Effect.scoped),
);

const leaksIn = (spans: ReadonlyArray<Tracer.Span>, canaries: ReadonlyArray<unknown>) => {
  const leaks: globalThis.Array<string> = [];
  const visited = new Set<unknown>();

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- walks every raw value a span retains, which no schema describes.
  const visit = (value: unknown, path: string): void => {
    const isCanary = Array.some(
      canaries,
      (canary) =>
        value === canary ||
        (Predicate.isString(value) && Predicate.isString(canary) && Function.pipe(value, String.includes(canary))),
    );

    if (isCanary) {
      leaks.push(path);
    }

    if (!Predicate.isObjectOrArray(value) || visited.has(value)) {
      return;
    }

    visited.add(value);

    if (Predicate.isMap(value)) {
      for (const [key, entry] of value) {
        visit(key, `${path}.<key>`);
        visit(entry, `${path}.<${globalThis.String(key)}>`);
      }
    }

    if (Predicate.isSet(value)) {
      for (const entry of value) {
        visit(entry, `${path}.<entry>`);
      }
    }

    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

      if (descriptor !== undefined && "value" in descriptor) {
        visit(descriptor.value, `${path}.${globalThis.String(key)}`);
      }
    }
  };

  for (const span of spans) {
    visit(span, span.name);
  }

  return leaks;
};

const failingBody = (failure: Error) =>
  new ReadableStream<Uint8Array>({
    pull: (controller) => {
      controller.error(failure);
    },
  });

const dyingSends = (services: Context.Context<Internals>, defect: Error) => {
  const internals = Context.get(services, Internals);

  const commands = Function.pipe(
    Array.fromIterable(internals.commands),
    Array.map(([tag, client]) => [tag, { ...client, send: () => Effect.die(defect) }] as const),
    (entries) => new Map(entries),
  );

  return Context.make(Internals, { ...internals, commands });
};

const exitOf = (span: Tracer.Span) =>
  Predicate.isTagged(span.status, "Ended") ? Option.some(span.status.exit) : Option.none();

const failureTagsOf = (span: Tracer.Span) =>
  exitOf(span).pipe(
    Option.map((exit) =>
      Exit.isFailure(exit)
        ? Array.map(exit.cause.reasons, (reason) => (Predicate.isTagged(reason, "Fail") ? reason.error : reason._tag))
        : [],
    ),
  );

it.effect(
  "under the Onboarding event tracer, keeps the saved profile, key, cookie and request failures out of every span's Exit, and out of no span outside it",
  () => {
    const { spans, tracer } = traced();
    const bodyCanary = "BODYFAILCANARY";
    const malformedCanary = "MALFORMEDCANARY";
    const bodyFailure = new Error(bodyCanary);
    const storageCanary = "STORAGECANARY";
    const storageFailure = new Error(storageCanary);

    return Effect.gen(function* () {
      const { client, settled, writes, requireResolution, accountWrite, receiver, services } =
        yield* world(profileCanary);

      yield* requireResolution(sam, "session=sam");
      yield* requireResolution(alex, "session=alex");
      const owner = yield* eventTracer;
      const onboardingEvent = recordingInto({ tracer: owner, spans });
      const configured = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
      const fetch = inEvent(configured, onboardingEvent);
      const model = dyingSends(services, storageFailure);

      const dyingReceiver = yield* receiver(
        capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }),
        "record",
        model,
      );

      const dying = inEvent(dyingReceiver, onboardingEvent);
      const caller = { ...bearer(keyA), cookie: `session=sam; probe=${cookieCanary}` };
      spans.splice(0);

      const retriedByCallerLine = yield* rpcLine(wire(retry(sam, r1)));

      const retriedByCaller = yield* post({ fetch, body: retriedByCallerLine, headers: caller }).pipe(
        Effect.withSpan("caller"),
      );

      const abandonedOutcomeLine = yield* rpcLine(wire(abandon(alex, r2)));
      const abandonedOutcome = yield* post({ fetch, body: abandonedOutcomeLine, headers: caller });
      const wrongLine = yield* rpcLine(wire(retry(sam, r3)));
      const wrong = yield* post({ fetch, body: wrongLine, headers: { ...bearer(wrongKey), cookie: cookieCanary } });

      const foreignCommandIdLine = yield* rpcLine({ ...wire(retry(sam, r3)), commandId: `maintenance:v1:${r3}` });
      const foreignCommandId = yield* post({ fetch, body: foreignCommandIdLine, headers: caller });

      const malformedLine = yield* rpcLine(wire(retry(sam, r3)));

      const malformed = yield* post({
        fetch,
        body: Function.pipe(malformedLine, String.replace('"attempt":1', `"attempt":"${malformedCanary}"`)),
        headers: caller,
      });

      const bodyFailed = yield* serve(
        fetch,
        new Request(`${origin}${CLIENT_MAINTENANCE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/x-ndjson", ...caller },
          body: failingBody(bodyFailure),
          duplex: "half",
        }),
      ).pipe(Effect.map((answer) => answer.status));

      const modelDefectLine = yield* rpcLine(wire(retry(sam, r3)));
      const modelDefect = yield* post({ fetch: dying, body: modelDefectLine, headers: caller });
      const maintenanceSpans = spans.splice(0);
      yield* settled;
      spans.splice(0);
      const ordinary = yield* client.StartOnboarding({ userId: sam }, as("session=sam"));
      const ordinarySpans = spans.splice(0);

      const ordinaryInEvent = yield* client
        .StartOnboarding({ userId: sam }, as("session=sam"))
        .pipe(Effect.provideService(Tracer.Tracer, onboardingEvent));

      const ordinaryInEventSpans = spans.splice(0);

      yield* Effect.annotateCurrentSpan({ control: { displayName: profileCanary } }).pipe(
        Effect.withSpan("control"),
        Effect.provideService(Tracer.Tracer, onboardingEvent),
      );

      const controlSpans = spans.splice(0);
      const samState = yield* accountWrite(sam);
      const alexState = yield* accountWrite(alex);
      const states = { sam: samState, alex: alexState };
      const maybeCallerSpan = Array.findFirst(maintenanceSpans, (span) => span.name === "caller");
      const named = (name: string) => Array.filter(maintenanceSpans, (span) => span.name === name);
      const made = new Set<unknown>(maintenanceSpans);

      expect({
        retriedByCaller,
        callerKeepsItsOutcome: Option.flatMap(maybeCallerSpan, exitOf),
        abandonedOutcome,
        wrong,
        foreignCommandId: foreignCommandId.status,
        malformed: malformed.status,
        bodyFailed,
        modelDefect: modelDefect.status,
        handlers: Array.map(named("ResolveAccountResolution"), failureTagsOf),
        states,
        writes,
        sendOutcomes: Array.map(named(sendSpanName), (span) => span.attributes.get("domain.outcome")),
        decisions: Array.map(named("Domain.decide ClientOnboarding.ResolveAccountResolution"), (span) => [
          span.attributes.get("domain.version"),
          Array.map(span.events, ([event]) => event),
        ]),
        admissions: Array.map(named("MaintenanceAdmission.admit"), failureTagsOf),
        admittedUnderCaller: Option.getOrUndefined(named("MaintenanceAdmission.admit")[0]?.parent ?? Option.none()),
        sendParents: Array.map(named(sendSpanName), (span) => Option.exists(span.parent, (parent) => made.has(parent))),
        foreignParents: Function.pipe(
          maintenanceSpans,
          Array.filter((span) =>
            Option.exists(span.parent, (parent) => Predicate.isTagged(parent, "Span") && !made.has(parent)),
          ),
          Array.map((span) => span.name),
        ),
        leaks: leaksIn(maintenanceSpans, [
          profileCanary,
          keyA,
          wrongKey,
          cookieCanary,
          bodyCanary,
          malformedCanary,
          storageCanary,
          bodyFailure,
          storageFailure,
        ]),
        ordinary: ordinary.reply.state,
        ordinaryKeepsItsProfile: leaksIn(ordinarySpans, [profileCanary]).length > 0,
        ordinaryInEvent: ordinaryInEvent.reply.state,
        ordinaryInEventSpans: ordinaryInEventSpans.length > 0,
        ordinaryInEventLeaks: leaksIn(ordinaryInEventSpans, [profileCanary]),
        controlAttribute: leaksIn(controlSpans, [profileCanary]),
      }).toStrictEqual({
        retriedByCaller: succeeded(exitText("u-sam", retriedText(r1))),
        callerKeepsItsOutcome: Option.some(Exit.succeed(succeeded(exitText("u-sam", retriedText(r1))))),
        abandonedOutcome: succeeded(exitText("u-alex", abandonedText(r2))),
        wrong: unauthorized,
        foreignCommandId: 200,
        malformed: 200,
        bodyFailed: 400,
        modelDefect: 200,
        handlers: [Option.some([]), Option.some([]), Option.some(["Failure"]), Option.some(["Die"])],
        states: {
          sam: "Completed",
          alex: AccountWriteOutcome.cases.Abandoned.make({ attempt: firstAttempt, reason: "missing-user", at: now }),
        },
        writes: ["u-sam", "u-alex", "u-sam"],
        sendOutcomes: ["accepted", "accepted"],
        decisions: [
          [5, ["AccountWriteRetried"]],
          [5, ["AccountWriteAbandoned"]],
        ],
        admissions: [
          Option.some([]),
          Option.some([]),
          Option.some(["Failure"]),
          Option.some([]),
          Option.some([]),
          Option.some([]),
          Option.some([]),
        ],
        admittedUnderCaller: Option.getOrUndefined(maybeCallerSpan),
        sendParents: [true, true],
        foreignParents: [],
        leaks: [],
        ordinary: "completed",
        ordinaryKeepsItsProfile: true,
        ordinaryInEvent: "completed",
        ordinaryInEventSpans: true,
        ordinaryInEventLeaks: [],
        controlAttribute: ["control._attributes.<control>.displayName"],
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
  },
);

const failingDigest =
  (failure: DOMException) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Reflect.defineProperty(crypto.subtle, "digest", { value: () => Promise.reject(failure), configurable: true }),
      ),
      () => self,
      () => Effect.sync(() => Reflect.deleteProperty(crypto.subtle, "digest")),
    );

it.effect(
  "refuses as unavailable before Domain looks up a receipt when the key digest fails, keeping the failure out of its answer, logs and traces",
  () => {
    const { spans, tracer } = traced();
    const digestCanary = "DIGESTCANARY";
    const digestFailure = new DOMException(digestCanary, "OperationError");
    const lines: globalThis.Array<string> = [];

    const capture = Logger.map(Logger.formatLogFmt, (line) => {
      lines.push(line);
    });

    return Effect.gen(function* () {
      const { requireResolution, accountWrite, receiver } = yield* world();
      yield* requireResolution(sam, "session=sam");
      const fetch = yield* receiver(capability({ key: keyA, credentialId: "owner-1", expiresAt: tomorrow }));
      const request = yield* rpcLine(wire(retry(sam, r1)));
      spans.splice(0);

      const whileFailing = yield* post({ fetch, body: request, headers: bearer(keyA) }).pipe(
        failingDigest(digestFailure),
        Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
        Effect.exit,
      );

      const failingSpans = spans.splice(0);
      const sendsWhileFailing = Array.filter(failingSpans, (span) => span.name === sendSpanName).length;
      const afterFailure = yield* accountWrite(sam);
      const recovered = yield* post({ fetch, body: request, headers: bearer(keyA) });

      expect({
        whileFailing,
        sendsWhileFailing,
        afterFailure,
        logged: Array.map(lines, stripLogPrefix),
        leaks: leaksIn(failingSpans, [digestFailure, digestCanary, keyA]),
        recovered,
      }).toStrictEqual({
        whileFailing: Exit.succeed(unavailable),
        sendsWhileFailing: 0,
        afterFailure: resolutionRequired,
        logged: [
          'level=WARN message="Client maintenance digest failed"',
          'level=WARN message="Client maintenance refused" reason=MaintenanceUnavailable',
        ],
        leaks: [],
        recovered: succeeded(exitText("u-sam", retriedText(r1))),
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.scoped);
  },
);

type RequiredByReceiver<Service extends Effect.Services<typeof ClientMaintenanceReceiver.clientMaintenanceReceiver>> =
  Service;

type _NeedsAdmissionAndTheModel = RequiredByReceiver<
  MaintenanceAdmissionModule.MaintenanceAdmission | Internals | CaseTimingsModule.CaseTimings
>;

// @ts-expect-error -- Domain types a model without projections as providing unknown; the receiver must keep its own requirements
type _NeedsNothingElse = RequiredByReceiver<HttpClient.HttpClient>;

type RequiredPerRequest<Service extends Effect.Services<Receiver["fetch"]>> = Service;

type _NeedsOnlyTheRequest = RequiredPerRequest<HttpServerRequest.HttpServerRequest | Scope.Scope>;

// @ts-expect-error -- the model is captured at init, so a request needs only itself and its scope
type _NeedsNoModelPerRequest = RequiredPerRequest<Internals>;
