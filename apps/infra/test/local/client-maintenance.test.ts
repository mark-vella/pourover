import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { ACCOUNT_RESOLUTION } from "@pourover/backend/onboarding/AccountStatus";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import ClientMaintenanceIngress from "@pourover/backend/onboarding/maintenance/worker";
import { ACCOUNT_CASE_TIMINGS, caseTimingsBinding } from "@pourover/backend/onboarding/recording/CaseTimings";
import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { RecordingOnboardingWorker } from "@pourover/backend/onboarding/recording/worker";
import { AccountWriteAttempt, firstAttempt } from "@pourover/onboarding/Client/AccountWriteOutcome";
import type { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "@pourover/onboarding/Client/MaintenanceRequestId";
import { MaintenanceDecision } from "@pourover/onboarding/Client/ResolveAccountResolution.command";
import { CLIENT_MAINTENANCE_PATH, ClientMaintenanceApi } from "@pourover/onboarding/ClientMaintenanceApi.api";
import { CLIENT_MAINTENANCE_INSPECT_PATH } from "@pourover/onboarding/ClientMaintenanceInspection";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import {
  ClientMaintenanceKey,
  type ClientMaintenanceSettings,
  composeClientMaintenance,
} from "../../src/composeClientMaintenance.ts";
import { cloudflareDomainProviders } from "../../src/providers.ts";
import { exchangeOver } from "../ClientMaintenanceDrill.ts";
import { reminderOffsets } from "../composeTestStack.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import NoUsersAuthWorker from "./account-resolution/auth.ts";
import NaturalTelemetryProbe from "./client-maintenance/natural.ts";
import OwnerTelemetryProbe from "./client-maintenance/owner.ts";
import { type SpanSummary, canaries, defectTargets } from "./client-maintenance/telemetry.ts";

const inspectedTimings = { review: 3600, finalNotice: 7200, expiry: 10_800 } as const;

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const stackName = "PouroverClientMaintenance";

const plainText = (name: string, text: string) => ({ bindings: [{ type: "plain_text" as const, name, text }] });

type Settings = { readonly record: boolean; readonly capability: boolean };

const synthetic = {
  credentialId: MaintenanceCredentialId.make("r1t2-owner"),
  expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
} satisfies ClientMaintenanceSettings;

const stackWith = ({ record, capability }: Settings) =>
  Alchemy.Stack(
    stackName,
    { providers: cloudflareDomainProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const { auth, onboarding, api, ingress } = yield* Effect.all(
        {
          auth: AuthWorker,
          onboarding: OnboardingWorker,
          api: ApiWorker,
          ingress: capability ? composeClientMaintenance(synthetic) : ClientMaintenanceIngress,
        },
        { concurrency: 1 },
      ).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway, Onboarding entry and maintenance ingress against an auth Worker that stores no user.
        Effect.provide(RecordingOnboardingWorker.pipe(Layer.provideMerge(NoUsersAuthWorker))),
      );

      const keyOfStack = capability
        ? Effect.map(ClientMaintenanceKey, ({ text }) => text)
        : Effect.succeed(Redacted.make(""));

      const maintenanceKey = yield* keyOfStack;

      const owner = yield* OwnerTelemetryProbe;
      const natural = yield* NaturalTelemetryProbe;
      const offsets = yield* reminderOffsetsBinding(reminderOffsets).pipe(Effect.orDie);
      const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

      const timings = yield* caseTimingsBinding(inspectedTimings).pipe(Effect.orDie);

      yield* onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });
      yield* onboarding.bind`${ACCOUNT_CASE_TIMINGS}`({ bindings: [timings] });
      yield* onboarding.bind`PUBLIC_APP_URL`(plainText("PUBLIC_APP_URL", "https://app.example.com"));
      yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
      yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });

      if (record) {
        yield* onboarding.bind`${ACCOUNT_RESOLUTION}`(plainText(ACCOUNT_RESOLUTION, "record"));
      }

      return {
        gateway: api.url.as<string>(),
        ingress: ingress.url.as<string>(),
        onboarding: onboarding.url.as<string>(),
        maintenanceKey,
        owner: owner.url.as<string>(),
        natural: natural.url.as<string>(),
      };
    }),
  );

const stack = beforeAll(deploy(stackWith({ record: true, capability: true })), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(stackWith({ record: true, capability: true }))), { timeout: 120_000 });

const untilReachable = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.retry(self, {
    while: (error) =>
      Predicate.isTagged(error, "RpcClientError") || Predicate.isTagged(error, "AuthenticationUnavailable"),
    schedule: Schedule.spaced("1 second"),
    times: 30,
  });

const clientAs = Effect.fnUntraced(function* (url: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const cookie = `session=${userId}; probe=${canaries.cookie}`;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", cookie));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(url).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const maintenanceAs = Effect.fnUntraced(function* (url: string, key: string) {
  const http = yield* HttpClient.HttpClient;
  const withKey = HttpClient.mapRequest(http, HttpClientRequest.setHeader("authorization", `Bearer ${key}`));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(`${url}${CLIENT_MAINTENANCE_PATH}`).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, withKey)),
    ),
  );

  return yield* Effect.provideContext(ClientMaintenanceApi.client, protocol);
});

const outcomeOf = (state: ClientOnboardingState | null) =>
  state === null
    ? "none"
    : Predicate.isTagged(state, "Finishing")
      ? `${state.accountWrite._tag} ${state.accountWrite.attempt}`
      : state._tag;

const profileOf = (state: ClientOnboardingState | null) =>
  Predicate.isTagged(state, "Finishing") || Predicate.isTagged(state, "Completed") ? state.profile.displayName : null;

const profile = { displayName: canaries.profile, countryCode: "MT" } as const;

const requireResolution = Effect.fnUntraced(function* (url: string, userId: string) {
  const client = yield* clientAs(url, userId);
  const target = UserId.make(userId);

  yield* client.SaveProfile({ userId: target, profile }).pipe(untilReachable);
  yield* client.AcceptTerms({ userId: target });
  yield* client.Submit({ userId: target });

  const required = yield* client.ClientProgress.get(target).pipe(
    Effect.map(outcomeOf),
    Effect.repeat({ schedule: Schedule.spaced("250 millis"), until: (outcome) => outcome === "ResolutionRequired 1" }),
    Effect.timeout("30 seconds"),
  );

  return { client, target, required };
});

const request = (action: "retry" | "abandon", userId: string, requestId: MaintenanceRequestId) => ({
  commandId: maintenanceCommandIdOf(requestId),
  input: { userId: UserId.make(userId), action, attempt: firstAttempt, requestId },
});

const asCall = ({ commandId, input }: ReturnType<typeof request>) => [input, { commandId }] as const;

const waitFor = ({ stream, version }: { readonly stream: string; readonly version: number }) => ({ stream, version });

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const rpcLine = (payload: ReturnType<typeof request>) =>
  encodeJson(payload).pipe(
    Effect.orDie,
    Effect.map(
      (json) => `{"_tag":"Request","id":"1","tag":"ResolveAccountResolution","payload":${json},"headers":[]}\n`,
    ),
  );

const ndjson = "application/x-ndjson";

type Sent = { readonly method?: "POST" | "GET" | "PUT"; readonly contentType?: string };

const raw = Effect.fnUntraced(
  function* (url: string, body: string, headers: globalThis.Record<string, string>, sent: Sent = {}) {
    const { method = "POST", contentType = ndjson } = sent;

    const outgoing = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.setHeaders({ "content-type": contentType, ...headers }),
      method === "GET" ? (same) => same : HttpClientRequest.bodyText(body, contentType),
    );

    const response = yield* HttpClient.execute(outgoing);
    const text = yield* response.text;

    return { status: response.status, text };
  },
  Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
);

const registryNotFound = /^Worker "[a-z0-9-]+" not found\. Make sure the worker is running locally\.$/u;

const isEntryUnreachable = ({ status, text }: { readonly status: number; readonly text: string }) =>
  status === 503 && (text === "" || registryNotFound.test(text));

const inspectBody = (userId: string) => encodeJson({ target: userId }).pipe(Effect.orDie);

const inspect = (ingress: string, userId: string, headers: globalThis.Record<string, string>) =>
  inspectBody(userId).pipe(
    Effect.flatMap((body) =>
      raw(`${ingress}${CLIENT_MAINTENANCE_INSPECT_PATH}`, body, headers, {
        contentType: "application/json",
      }),
    ),
  );

/**
 * Sends one HTTP/1.1 request with this exact request target and headers. A URL-parsing client resolves dot segments,
 * `%2e` and backslashes before it sends, and undici refuses an `upgrade` header (lib/core/request.js:546-547).
 */
const rawTarget = Effect.fnUntraced(function* (
  origin: string,
  target: string,
  body: string,
  headers: globalThis.Record<string, string> = {},
) {
  const { hostname, host, port } = new URL(origin);
  const socket = yield* NodeSocket.makeNet({ host: hostname, port: Number(port) });

  return yield* exchangeOver(
    socket,
    Array.join(
      [
        `POST ${target} HTTP/1.1`,
        `host: ${host}`,
        `content-type: ${ndjson}`,
        `content-length: ${body.length}`,
        "connection: close",
        ...Array.map(Record.toEntries(headers), ([name, value]) => `${name}: ${value}`),
        "",
        body,
      ],
      "\r\n",
    ),
  );
});

const writesOf = (gateway: string) =>
  HttpClient.get(`${gateway}/api/auth/account-writes`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))),
  );

const retryId = MaintenanceRequestId.make("c3c3c3c3-3333-4333-8333-333333333333");

const abandonId = MaintenanceRequestId.make("d4d4d4d4-4444-4444-9444-444444444444");

const nearId = MaintenanceRequestId.make("e5e5e5e5-5555-4555-a555-555555555555");

const decodeAt = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ at: Schema.String })));

const secondsAfter = (iso: string, seconds: number) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(iso), { seconds }));

const modelCaseTimings = { review: 604_800, expiry: 2_592_000 } as const;

const resolutionRequiredAt = Effect.fnUntraced(function* (
  attempt: number,
  text: string,
  openedAt: string,
  timings: { readonly review: number; readonly expiry: number } = inspectedTimings,
) {
  const { at } = yield* decodeAt(text);

  return (
    `{"_tag":"ResolutionRequired","attempt":${attempt},"reason":"missing-user","at":"${at}",` +
    `"clock":{"openedAt":"${openedAt}","reviewAt":"${secondsAfter(openedAt, timings.review)}",` +
    `"expiresAt":"${secondsAfter(openedAt, timings.expiry)}"}}`
  );
});

test(
  "the real ingress carries an admitted retry, abandon and inspect into the recording Onboarding entry",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const key = Redacted.value(maintenanceKey);
    const viaGateway = `${gateway}/api/onboarding/client`;
    const sam = yield* requireResolution(viaGateway, "u-maint-sam");
    const ada = yield* requireResolution(viaGateway, "u-maint-ada");
    const authorized = { authorization: `Bearer ${key}` };

    const samBefore = yield* inspect(ingress, "u-maint-sam", authorized);
    const nobody = yield* inspect(ingress, "u-maint-nobody", authorized);
    const never = yield* inspect(ingress, "u-maint-never-started", authorized);
    const nobodyClient = yield* clientAs(viaGateway, "u-maint-nobody");
    const nobodyStart = yield* nobodyClient.StartOnboarding({ userId: UserId.make("u-maint-nobody") });

    const maintenance = yield* maintenanceAs(ingress, key);
    const retried = yield* maintenance.ResolveAccountResolution(...asCall(request("retry", "u-maint-sam", retryId)));

    const abandoned = yield* maintenance.ResolveAccountResolution(
      ...asCall(request("abandon", "u-maint-ada", abandonId)),
    );

    const samAfter = yield* sam.client.ClientProgress.get(sam.target, { atLeast: waitFor(retried) }).pipe(
      Effect.repeat({ schedule: Schedule.spaced("250 millis"), until: (state) => outcomeOf(state) !== "Pending 2" }),
      Effect.timeout("30 seconds"),
    );

    const adaAfter = yield* ada.client.ClientProgress.get(ada.target, { atLeast: waitFor(abandoned) });
    const samInspected = yield* inspect(ingress, "u-maint-sam", authorized);
    const adaInspected = yield* inspect(ingress, "u-maint-ada", authorized);
    const replayed = yield* maintenance.ResolveAccountResolution(...asCall(request("retry", "u-maint-sam", retryId)));

    // Another decision under the same request id is refused and recorded nowhere (beta.88's command fingerprint).
    const reused = yield* maintenance
      .ResolveAccountResolution(...asCall(request("abandon", "u-maint-sam", retryId)))
      .pipe(Effect.flip);

    const samAfterReuse = yield* inspect(ingress, "u-maint-sam", authorized);
    const writes = yield* writesOf(gateway);
    const decisionOf = ({ reply, stream, version }: typeof retried) => ({ decision: reply.decision, stream, version });
    const answers = [samBefore, nobody, samInspected, adaInspected];
    const samOpened = yield* decodeAt(samBefore.text);
    const samBeforeText = yield* resolutionRequiredAt(1, samBefore.text, samOpened.at);
    const samInspectedText = yield* resolutionRequiredAt(2, samInspected.text, samOpened.at);

    expect({
      required: [sam.required, ada.required],
      samBefore,
      nobody,
      never,
      nobodyStart: [nobodyStart.reply.state, nobodyStart.version],
      retried: decisionOf(retried),
      abandoned: decisionOf(abandoned),
      replayed: decisionOf(replayed),
      reused,
      samAfterReuse,
      samInspected,
      adaInspected: { status: adaInspected.status, tag: String.split(adaInspected.text, '"')[3] },
      sam: [outcomeOf(samAfter), profileOf(samAfter)],
      ada: [outcomeOf(adaAfter), profileOf(adaAfter)],
      writes: Array.filter(writes, (userId) => userId === "u-maint-sam").length,
      profileInAnyAnswer: Array.some(answers, ({ text }) => String.includes(canaries.profile)(text)),
    }).toStrictEqual({
      required: ["ResolutionRequired 1", "ResolutionRequired 1"],
      samBefore: { status: 200, text: samBeforeText },
      nobody: { status: 200, text: '{"_tag":"NotStarted"}' },
      never: { status: 200, text: '{"_tag":"NotStarted"}' },
      nobodyStart: ["in-progress", 1],
      retried: {
        decision: MaintenanceDecision.cases.Retried.make({
          requestId: retryId,
          decidedAt: retried.reply.decision.decidedAt,
          nextAttempt: AccountWriteAttempt.make(2),
        }),
        stream: "ClientOnboarding/u-maint-sam",
        version: 5,
      },
      abandoned: {
        decision: MaintenanceDecision.cases.Abandoned.make({
          requestId: abandonId,
          decidedAt: abandoned.reply.decision.decidedAt,
          attempt: firstAttempt,
        }),
        stream: "ClientOnboarding/u-maint-ada",
        version: 5,
      },
      replayed: decisionOf(retried),
      reused: Domain.CommandIdReused.make({ commandId: maintenanceCommandIdOf(retryId) }),
      samAfterReuse: { status: 200, text: samInspectedText },
      samInspected: { status: 200, text: samInspectedText },
      adaInspected: { status: 200, tag: "Abandoned" },
      sam: ["ResolutionRequired 2", canaries.profile],
      ada: ["Abandoned 1", canaries.profile],
      writes: 2,
      profileInAnyAnswer: false,
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

test(
  "the ingress refuses every near spelling, other method, upgrade and oversized body before the hop, and records nothing",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const userId = "u-maint-near-path";
    const { client, target } = yield* requireResolution(`${gateway}/api/onboarding/client`, userId);
    const authorized = { authorization: `Bearer ${Redacted.value(maintenanceKey)}` };
    const line = yield* rpcLine(request("abandon", userId, nearId));
    const inspectText = yield* inspectBody(userId);
    const at = (path: string, sent?: Sent, body = line) => raw(`${ingress}${path}`, body, authorized, sent);
    const unkeyedAt = (path: string, sent?: Sent, body = line) => raw(`${ingress}${path}`, body, {}, sent);

    const answers = yield* Effect.all(
      {
        emptySegment: at(`${CLIENT_MAINTENANCE_PATH}//`),
        innerEmptySegment: at("/maintenance//client-account-resolution"),
        encodedSlash: at("/maintenance%2Fclient-account-resolution"),
        encodedTrailingSlash: at(`${CLIENT_MAINTENANCE_PATH}%2F`),
        lowercaseEncodedSlash: at(`${CLIENT_MAINTENANCE_PATH}%2f`),
        encodedLetter: at("/%6Daintenance/client-account-resolution"),
        query: at(`${CLIENT_MAINTENANCE_PATH}?x=1`),
        subPath: at(`${CLIENT_MAINTENANCE_PATH}/retry`),
        upperCase: at("/Maintenance/client-account-resolution"),
        inspectSlash: at(`${CLIENT_MAINTENANCE_INSPECT_PATH}/`, { contentType: "application/json" }, inspectText),
        publicClient: at("/api/onboarding/client"),
        publicClientSlash: at("/api/onboarding/client/"),
        root: at("/"),
        get: unkeyedAt(CLIENT_MAINTENANCE_PATH, { method: "GET" }),
        put: unkeyedAt(CLIENT_MAINTENANCE_PATH, { method: "PUT" }),
        oversized: unkeyedAt(CLIENT_MAINTENANCE_PATH, {}, `${line}${String.repeat(2048)(" ")}`),
        oversizedInspect: unkeyedAt(
          CLIENT_MAINTENANCE_INSPECT_PATH,
          { contentType: "application/json" },
          `${inspectText}${String.repeat(2048)(" ")}`,
        ),
        ndjsonInspect: unkeyedAt(CLIENT_MAINTENANCE_INSPECT_PATH, {}, inspectText),
        jsonMaintenance: unkeyedAt(CLIENT_MAINTENANCE_PATH, { contentType: "application/json" }),
      },
      { concurrency: 1 },
    );

    const unkeyed = yield* rpcLine(request("abandon", userId, nearId));
    const origin = new URL(ingress).origin;

    const rawTargets = yield* Effect.all(
      {
        dotSegment: rawTarget(origin, "/maintenance/./client-account-resolution", unkeyed),
        dotDotSegment: rawTarget(origin, "/maintenance/x/../client-account-resolution", unkeyed),
        encodedDot: rawTarget(origin, "/maintenance/%2e/client-account-resolution", unkeyed),
        backslash: rawTarget(origin, "/maintenance\\client-account-resolution", unkeyed),
        emptySegment: rawTarget(origin, `${CLIENT_MAINTENANCE_PATH}//`, unkeyed),
        upgrade: rawTarget(origin, CLIENT_MAINTENANCE_PATH, line, { upgrade: "websocket" }),
      },
      { concurrency: 1 },
    );

    const after = yield* client.ClientProgress.get(target);

    expect({
      answers: Record.map(answers, ({ status, text }) => [status, text]),
      rawTargets: Record.map(rawTargets, ({ status, text }) => [status, text]),
      after: outcomeOf(after),
    }).toStrictEqual({
      answers: {
        emptySegment: [404, ""],
        innerEmptySegment: [404, ""],
        encodedSlash: [404, ""],
        encodedTrailingSlash: [404, ""],
        lowercaseEncodedSlash: [404, ""],
        encodedLetter: [404, ""],
        query: [404, ""],
        subPath: [404, ""],
        upperCase: [404, ""],
        inspectSlash: [404, ""],
        publicClient: [404, ""],
        publicClientSlash: [404, ""],
        root: [404, ""],
        get: [404, ""],
        put: [404, ""],
        oversized: [413, ""],
        oversizedInspect: [413, ""],
        ndjsonInspect: [415, ""],
        jsonMaintenance: [415, ""],
      },
      rawTargets: {
        dotSegment: [401, '{"_tag":"MaintenanceUnauthorized"}'],
        dotDotSegment: [401, '{"_tag":"MaintenanceUnauthorized"}'],
        encodedDot: [401, '{"_tag":"MaintenanceUnauthorized"}'],
        backslash: [401, '{"_tag":"MaintenanceUnauthorized"}'],
        emptySegment: [404, ""],
        upgrade: [404, ""],
      },
      after: "ResolutionRequired 1",
    });
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

test(
  "inspect through the ingress refuses a missing, wrong or non-bearer key, and discloses nothing",
  Effect.gen(function* () {
    const { gateway, ingress } = yield* stack;
    const userId = "u-maint-inspect-refused";
    yield* requireResolution(`${gateway}/api/onboarding/client`, userId);

    const refusals = yield* Effect.all(
      {
        noKey: inspect(ingress, userId, {}),
        wrongKey: inspect(ingress, userId, { authorization: `Bearer ${canaries.key}` }),
        notBearer: inspect(ingress, userId, { authorization: canaries.key }),
      },
      { concurrency: 1 },
    );

    expect(Record.map(refusals, ({ status, text }) => [status, text])).toStrictEqual({
      noKey: [401, '{"_tag":"MaintenanceUnauthorized"}'],
      wrongKey: [401, '{"_tag":"MaintenanceUnauthorized"}'],
      notBearer: [401, '{"_tag":"MaintenanceUnauthorized"}'],
    });
  }).pipe(Effect.scoped),
  { timeout: 90_000 },
);

test(
  "a Defect frame from the Onboarding entry reaches the client through the ingress unchanged, with its status",
  Effect.gen(function* () {
    const { ingress, onboarding, maintenanceKey } = yield* stack;
    const authorized = { authorization: `Bearer ${Redacted.value(maintenanceKey)}` };
    const nonStringId = '{"_tag":"Request","id":true,"tag":"ResolveAccountResolution","payload":{},"headers":[]}\n';
    const direct = yield* raw(`${onboarding}${CLIENT_MAINTENANCE_PATH}`, nonStringId, authorized);
    const viaIngress = yield* raw(`${ingress}${CLIENT_MAINTENANCE_PATH}`, nonStringId, authorized);

    expect({ direct, viaIngress }).toStrictEqual({
      direct: { status: 200, text: '{"_tag":"Defect","defect":"Invalid request id: true"}\n' },
      viaIngress: direct,
    });
  }).pipe(Effect.scoped),
  { timeout: 60_000 },
);

type ComposedCredentialId<Id extends ClientMaintenanceSettings["credentialId"]> = Id;

type _DecodedIdComposes = ComposedCredentialId<MaintenanceCredentialId>;

// @ts-expect-error -- a plain string is not a MaintenanceCredentialId, so no unchecked id reaches composition
type _PlainStringDoesNot = ComposedCredentialId<string>;

test(
  "the credential id schema the Onboarding Worker decodes refuses misshaped ids, and composition types require it",
  Effect.sync(() => {
    const constructed = Record.map(
      { upperCase: "Owner-1", space: "owner 1", underscore: "owner_1", synthetic: "r1t2-owner" },
      (credentialId) => Option.isSome(MaintenanceCredentialId.makeOption(credentialId)),
    );

    expect(constructed).toStrictEqual({ upperCase: false, space: false, underscore: false, synthetic: true });
  }),
);

const decodeStateRow = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ kind: Schema.Literal("action") }), Schema.Struct({ resourceType: Schema.String })]),
  ),
);

const WorkerState = Schema.Struct({
  logicalId: Schema.String,
  props: Schema.optionalKey(Schema.Struct({ workersDev: Schema.optionalKey(Schema.Unknown) })),
  attr: Schema.Struct({ workerName: Schema.String }),
  bindings: Schema.Array(
    Schema.Struct({
      sid: Schema.String,
      data: Schema.Struct({
        bindings: Schema.Struct({
          type: Schema.String,
          name: Schema.String,
          service: Schema.optionalKey(Schema.Unknown),
        }).pipe(Schema.Array, Schema.optionalKey),
        env: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    }),
  ),
});

type WorkerState = typeof WorkerState.Type;

const decodeWorkerState = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerState));

const workerStateIn = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);
  const row = yield* decodeStateRow(text);

  if (!("resourceType" in row) || row.resourceType !== "Cloudflare.Worker") {
    return Option.none<WorkerState>();
  }

  const worker = yield* decodeWorkerState(text);

  return Option.some(worker);
});

// The stage this file deploys to, as Test.make resolves it, so another run's leftover stage is never read.
const resolvedWorkers = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(".alchemy", "state", stackName, Test.defaultStage());
  const names = yield* fs.readDirectory(root);

  const files = Array.map(
    Array.filter(names, (name) => String.endsWith(".json")(name) && name !== "__stack_output__.json"),
    (name) => path.join(root, name),
  );

  const workers = yield* Effect.forEach(files, workerStateIn, { concurrency: 1 });

  return Array.getSomes(workers);
}).pipe(
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test reads the stack's local Alchemy state from disk; it provides Node's filesystem there.
  Effect.provide(NodeServices.layer),
);

const bindingsOf = ({ bindings }: WorkerState) =>
  Array.sort(
    Array.flatMap(bindings, ({ data }) => [
      ...Array.map(data.bindings ?? [], ({ type, name }) => `${type}:${name}`),
      ...Array.map(Record.keys(data.env ?? {}), (name) => `env:${name}`),
    ]),
    String.Order,
  );

const isMaintenanceBinding = (binding: string) => String.includes(":CLIENT_MAINTENANCE_")(binding);

const maintenanceHolders = (workers: ReadonlyArray<WorkerState>) =>
  Record.filter(
    Record.fromEntries(
      Array.map(workers, (worker) => [worker.logicalId, Array.filter(bindingsOf(worker), isMaintenanceBinding)]),
    ),
    Array.isArrayNonEmpty,
  );

test(
  "the resolved graph binds the ingress to the Onboarding Worker alone, and nothing to the ingress",
  Effect.gen(function* () {
    yield* stack;
    const workers = yield* resolvedWorkers;
    const ingress = Array.findFirst(workers, ({ logicalId }) => logicalId === "ClientMaintenance");
    const ingressName = Option.map(ingress, ({ attr }) => attr.workerName);

    const bindsIngress = Array.map(
      Array.filter(
        workers,
        ({ logicalId, bindings }) =>
          logicalId !== "ClientMaintenance" &&
          Array.some(
            bindings,
            ({ sid, data }) =>
              sid === "ClientMaintenance" ||
              Array.some(
                data.bindings ?? [],
                ({ name, service }) =>
                  name === "ClientMaintenance" || Option.exists(ingressName, (workerName) => workerName === service),
              ),
          ),
      ),
      ({ logicalId }) => logicalId,
    );

    const graph = Record.fromEntries(
      Array.map(workers, (worker) => [
        worker.logicalId,
        {
          workersDev: worker.props?.workersDev ?? null,
          services: Array.filter(bindingsOf(worker), (binding) => String.startsWith("service:")(binding)),
        },
      ]),
    );

    const none = { services: [], workersDev: null };

    expect({
      ingress: Option.map(ingress, bindingsOf),
      bindsIngress,
      maintenanceHolders: maintenanceHolders(workers),
      graph,
    }).toStrictEqual({
      ingress: Option.some(["service:Onboarding"]),
      bindsIngress: [],
      maintenanceHolders: {
        Onboarding: [
          "env:CLIENT_MAINTENANCE_KEY",
          "plain_text:CLIENT_MAINTENANCE_CREDENTIAL_ID",
          "plain_text:CLIENT_MAINTENANCE_EXPIRES_AT",
        ],
      },
      graph: {
        Api: {
          services: ["service:Auth", "service:Onboarding"],
          workersDev: { enabled: true, previewsEnabled: false },
        },
        Auth: none,
        ClientMaintenance: { services: ["service:Onboarding"], workersDev: { enabled: true, previewsEnabled: false } },
        Onboarding: { services: ["service:Auth"], workersDev: false },
        OnboardingTelemetryNatural: none,
        OnboardingTelemetryOwner: none,
      },
    });
  }).pipe(Effect.scoped),
  { timeout: 60_000 },
);

const SpansAnswer = Schema.Struct({
  summaries: Schema.Array(
    Schema.Struct({
      event: Schema.Finite,
      name: Schema.String,
      ctor: Schema.String,
      runInContext: Schema.Boolean,
      ends: Schema.Finite,
      nativeEndUnchanged: Schema.Boolean,
      exit: Schema.String,
      exitHits: Schema.Array(Schema.String),
      spanHits: Schema.Array(Schema.String),
    }),
  ),
  logs: Schema.Array(Schema.String),
  logHits: Schema.Array(Schema.String),
  logCauses: Schema.Array(Schema.String),
  defects: Schema.Array(
    Schema.Struct({ target: Schema.String, inDurableObject: Schema.Boolean, objectName: Schema.NullOr(Schema.String) }),
  ),
});

const spansOf = (url: string) =>
  HttpClient.get(`${url}/spans`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(SpansAnswer)),
  );

const decideName = "Domain.decide ClientOnboarding.ResolveAccountResolution";

const drive = Effect.fnUntraced(function* (url: string, userId: string, requestId: MaintenanceRequestId) {
  const { client, target } = yield* requireResolution(url, userId);
  const maintenance = yield* maintenanceAs(url, canaries.key);

  const [decided, concurrent] = yield* Effect.all(
    [
      maintenance.ResolveAccountResolution(...asCall(request("abandon", userId, requestId))),
      client.ClientProgress.get(target),
    ],
    { concurrency: 2 },
  );

  const inspected = yield* inspect(url, userId, { authorization: `Bearer ${canaries.key}` });
  yield* HttpClient.get(`${url}/control`);
  const after = yield* client.ClientProgress.get(target, { atLeast: waitFor(decided) });
  const answer = yield* HttpClient.get(`${url}/spans`).pipe(Effect.flatMap((response) => response.json));
  const { summaries, logs } = yield* Schema.decodeUnknownEffect(SpansAnswer)(answer);
  const named = (name: string) => Array.filter(summaries, (summary) => summary.name === name);

  return {
    decided: [decided.reply.decision._tag, decided.reply.decision.requestId, decided.stream, decided.version],
    concurrent: concurrent?._tag ?? null,
    inspected: [
      inspected.status,
      String.split(inspected.text, '"')[3],
      String.includes(canaries.profile)(inspected.text),
    ],
    after: [outcomeOf(after), profileOf(after)],
    summaries,
    named,
    logs,
  };
});

const eventsOf = (summaries: ReadonlyArray<SpanSummary>, name: string) =>
  Array.dedupe(
    Array.map(
      Array.filter(summaries, (summary) => summary.name === name),
      ({ event }) => event,
    ),
  );

test(
  "under the Onboarding event tracer no Worker or Durable Object span ends with an Exit holding the profile, which the natural tracer keeps",
  Effect.gen(function* () {
    const { owner, natural } = yield* stack;
    const ownerId = MaintenanceRequestId.make("f6f6f6f6-6666-4666-8666-666666666666");
    const ownerRun = yield* drive(owner, "u-telemetry-owner", ownerId);
    const naturalId = MaintenanceRequestId.make("a7a7a7a7-7777-4777-9777-777777777777");
    const naturalRun = yield* drive(natural, "u-telemetry-natural", naturalId);

    const exitHitsOf = (run: typeof ownerRun) =>
      Array.flatMap(run.summaries, ({ name, exitHits }) => Array.map(exitHits, (hit) => `${name}: ${hit}`));

    const admissionEvents = eventsOf(ownerRun.summaries, "MaintenanceAdmission.admit");
    const decideEvents = eventsOf(ownerRun.summaries, decideName);

    expect({
      decided: [ownerRun.decided, naturalRun.decided],
      concurrent: [ownerRun.concurrent, naturalRun.concurrent],
      inspected: [ownerRun.inspected, naturalRun.inspected],
      after: ownerRun.after,
      naturalAfter: naturalRun.after,
      ownerExitHits: exitHitsOf(ownerRun),
      naturalDecideKeepsProfile: Array.some(naturalRun.named(decideName), ({ exitHits }) =>
        Array.some(exitHits, (hit) => String.startsWith("profile@")(hit)),
      ),
      ownerDecide: Array.map(ownerRun.named(decideName), ({ exit, ends, ctor, runInContext }) => [
        exit,
        ends,
        ctor,
        runInContext,
      ]),
      decideInItsOwnEvent:
        decideEvents.length === 1 && !Array.some(admissionEvents, (event) => decideEvents.includes(event)),
      everyEndedOnce: Array.every(ownerRun.summaries, ({ ends }) => ends === 1),
      nativeEndUnchanged: Array.every(ownerRun.summaries, ({ nativeEndUnchanged }) => nativeEndUnchanged),
      everyCloudflareSpan: Array.every(ownerRun.summaries, ({ ctor, runInContext }) => ctor === "Span" && runInContext),
      controlAttributeSeen: Array.some(ownerRun.named("r1t1.control"), ({ spanHits }) =>
        Array.some(spanHits, (hit) => String.startsWith("profile@")(hit)),
      ),
      keyOrCookieAnywhere: Array.flatMap(ownerRun.summaries, ({ spanHits }) =>
        Array.filter(spanHits, (hit) => !String.startsWith("profile@")(hit)),
      ),
      telemetryBuildWarning: Array.some(ownerRun.logs, (line) =>
        String.includes("Failed to build telemetry layer")(line),
      ),
      logsCarryCanary: Array.some(ownerRun.logs, (line) =>
        Array.some(Record.values(canaries), (canary) => String.includes(canary)(line)),
      ),
    }).toStrictEqual({
      decided: [
        ["Abandoned", ownerId, "ClientOnboarding/u-telemetry-owner", 5],
        ["Abandoned", naturalId, "ClientOnboarding/u-telemetry-natural", 5],
      ],
      concurrent: ["Finishing", "Finishing"],
      inspected: [
        [200, "Abandoned", false],
        [200, "Abandoned", false],
      ],
      after: ["Abandoned 1", canaries.profile],
      naturalAfter: ["Abandoned 1", canaries.profile],
      ownerExitHits: [],
      naturalDecideKeepsProfile: true,
      ownerDecide: [["void", 1, "Span", true]],
      decideInItsOwnEvent: true,
      everyEndedOnce: true,
      nativeEndUnchanged: true,
      everyCloudflareSpan: true,
      controlAttributeSeen: true,
      keyOrCookieAnywhere: [],
      telemetryBuildWarning: false,
      logsCarryCanary: false,
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

const canaryNames = (text: string) =>
  Array.filter(Record.keys(canaries), (name) => String.includes(canaries[name])(text));

const decodeDefectLine = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.TaggedStruct("Defect", { defect: Schema.Struct({ name: Schema.String, message: Schema.String }) }),
  ),
);

const faulted = Effect.fnUntraced(function* (url: string, userId: string, requestId: MaintenanceRequestId) {
  yield* requireResolution(url, userId);
  const before = yield* spansOf(url);

  const line = yield* rpcLine(request("abandon", userId, requestId));

  const response = yield* raw(`${url}${CLIENT_MAINTENANCE_PATH}`, line, {
    authorization: `Bearer ${canaries.key}`,
  });

  const defectLine = yield* decodeDefectLine(String.trimEnd(response.text));
  const afterFault = yield* inspect(url, userId, { authorization: `Bearer ${canaries.key}` });
  const maintenance = yield* maintenanceAs(url, canaries.key);
  const resent = yield* maintenance.ResolveAccountResolution(...asCall(request("abandon", userId, requestId)));
  const after = yield* spansOf(url);
  const summaries = Array.drop(after.summaries, before.summaries.length);
  const exitHits = Array.flatMap(summaries, ({ name, exitHits: hits }) => Array.map(hits, (hit) => `${name}: ${hit}`));
  const spanHits = Array.flatMap(summaries, ({ name, spanHits: hits }) => Array.map(hits, (hit) => `${name}: ${hit}`));
  const defectEvents = eventsOf(summaries, "r1t1.do-defect");
  const admissionEvents = eventsOf(summaries, "MaintenanceAdmission.admit");

  return {
    response: {
      status: response.status,
      defect: defectLine.defect.name,
      message: defectLine.defect.message,
      canaries: canaryNames(defectLine.defect.message),
    },
    afterFault,
    resent: [resent.reply.decision._tag, resent.reply.decision.requestId, resent.stream, resent.version],
    defects: Array.filter(after.defects, (defect) => defect.target === userId),
    defectSpans: Array.map(
      Array.filter(summaries, ({ name }) => name === "r1t1.do-defect"),
      ({ exit, ends }) => [exit, ends],
    ),
    defectOutsideAdmissionEvents:
      defectEvents.length === 1 &&
      admissionEvents.length > 0 &&
      !Array.some(admissionEvents, (event) => defectEvents.includes(event)),
    exitHits,
    spanHits,
    logHits: Array.drop(after.logHits, before.logHits.length),
    logs: Array.drop(after.logs, before.logs.length),
    logCauses: Array.drop(after.logCauses, before.logCauses.length),
  };
});

test(
  "a data-bearing defect thrown inside the aggregate Durable Object records nothing and ends no owner span or log line holding it",
  Effect.gen(function* () {
    const { owner, natural } = yield* stack;
    const [ownerTarget, naturalTarget] = defectTargets;
    const ownerId = MaintenanceRequestId.make("b8b8b8b8-8888-4888-a888-888888888888");
    const naturalId = MaintenanceRequestId.make("c9c9c9c9-9999-4999-b999-999999999999");
    const ownerRun = yield* faulted(owner, ownerTarget, ownerId);
    const naturalRun = yield* faulted(natural, naturalTarget, naturalId);

    const afterFaultTexts = yield* Effect.forEach(
      [ownerRun.afterFault, naturalRun.afterFault],
      ({ text }) =>
        decodeAt(text).pipe(Effect.flatMap(({ at }) => resolutionRequiredAt(1, text, at, modelCaseTimings))),
      { concurrency: 1 },
    );

    const summarizeCause = (line: string) => ({
      firstLine: Option.getOrUndefined(Array.head(String.split(line, "\n"))),
      hasFrame: String.includes("\n    at ")(line),
    });

    expect({
      response: [ownerRun.response, naturalRun.response],
      spanHits: ownerRun.spanHits,
      // Without OnboardingLogCauses the Worker's console gets the defect, profile included.
      logHits: [ownerRun.logHits, Array.map(naturalRun.logHits, String.replace(/@log\d+\./u, "@log."))],
      logs: [ownerRun.logs, naturalRun.logs],
      logCauses: [Array.map(ownerRun.logCauses, summarizeCause), naturalRun.logCauses],
      afterFault: [ownerRun.afterFault, naturalRun.afterFault],
      resent: [ownerRun.resent, naturalRun.resent],
      defects: [ownerRun.defects, naturalRun.defects],
      defectSpans: [ownerRun.defectSpans, naturalRun.defectSpans],
      defectOutsideAdmissionEvents: [ownerRun.defectOutsideAdmissionEvents, naturalRun.defectOutsideAdmissionEvents],
      ownerExitHits: ownerRun.exitHits,
      naturalExitHoldsDefect: Array.some(naturalRun.exitHits, (hit) =>
        String.startsWith("r1t1.do-defect: error@")(hit),
      ),
    }).toStrictEqual({
      // beta.88 answers a defect as Domain's own internal error, and logs the cause instead
      // (`redactCause`, @alchemy.run/domain/src/internal.ts:31-54).
      response: [
        { status: 200, defect: "Error", message: "Internal server error", canaries: [] },
        { status: 200, defect: "Error", message: "Internal server error", canaries: [] },
      ],
      spanHits: [],
      logHits: [[], ["profile@log.cause.reasons.0.defect.message", "error@log.cause.reasons.0.defect.message"]],
      logCauses: [
        [
          { firstLine: "Domain object call failed: Die Object (defect, value redacted)", hasFrame: true },
          {
            firstLine: "Domain: a request failed with an undeclared error: Die Error (defect, value redacted)",
            hasFrame: true,
          },
        ],
        ["Domain: a request failed with an undeclared error: Die <value>"],
      ],
      logs: [
        [
          "Info Client maintenance admitted",
          "Info r1t1 DO fault armed",
          "Error Domain object call failed",
          "Error Domain: a request failed with an undeclared error",
          "Info Client maintenance admitted",
          "Info Client maintenance admitted",
        ],
        [
          "Info Client maintenance admitted",
          "Info r1t1 DO fault armed",
          "Error Domain: a request failed with an undeclared error",
          "Info Client maintenance admitted",
          "Info Client maintenance admitted",
        ],
      ],
      afterFault: Array.map(afterFaultTexts, (text) => ({ status: 200, text })),
      resent: [
        ["Abandoned", ownerId, `ClientOnboarding/${ownerTarget}`, 5],
        ["Abandoned", naturalId, `ClientOnboarding/${naturalTarget}`, 5],
      ],
      defects: [
        [
          {
            target: ownerTarget,
            inDurableObject: true,
            objectName: `Onboarding.ClientOnboardingAggregate/${ownerTarget}`,
          },
        ],
        [
          {
            target: naturalTarget,
            inDurableObject: true,
            objectName: `Onboarding.ClientOnboardingAggregate/${naturalTarget}`,
          },
        ],
      ],
      defectSpans: [[["failure", 1]], [["failure", 1]]],
      defectOutsideAdmissionEvents: [true, true],
      ownerExitHits: [],
      naturalExitHoldsDefect: true,
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

test(
  "without a capability the ingress reaches an entry that answers maintenance 503 and serves clients, and without record it refuses commands 403 and still inspects",
  Effect.gen(function* () {
    const line = yield* rpcLine(request("abandon", "u-maint-ada", nearId));

    const unset = yield* deploy(stackWith({ record: true, capability: false }));

    const unsetAnswer = yield* raw(`${unset.ingress}${CLIENT_MAINTENANCE_PATH}`, line, {
      authorization: `Bearer ${canaries.key}`,
    }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: (answer) => answer.status === 503 && !isEntryUnreachable(answer),
        times: 60,
      }),
    );

    const client = yield* clientAs(`${unset.gateway}/api/onboarding/client`, "u-maint-ada");
    const read = yield* client.ClientProgress.get(UserId.make("u-maint-ada")).pipe(untilReachable);
    const unsetGraph = yield* resolvedWorkers;

    const writersOff = yield* deploy(stackWith({ record: false, capability: true }));
    const authorized = { authorization: `Bearer ${Redacted.value(writersOff.maintenanceKey)}` };

    const writersOffAnswer = yield* raw(`${writersOff.ingress}${CLIENT_MAINTENANCE_PATH}`, line, authorized).pipe(
      Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: ({ status }) => status === 403, times: 60 }),
    );

    const writersOffInspect = yield* inspect(writersOff.ingress, "u-maint-ada", authorized);

    const writersOffWrongKey = yield* inspect(writersOff.ingress, "u-maint-ada", {
      authorization: `Bearer ${canaries.key}`,
    });

    expect({
      unset: unsetAnswer,
      clientRead: outcomeOf(read),
      unsetMaintenanceHolders: maintenanceHolders(unsetGraph),
      writersOff: writersOffAnswer,
      writersOffInspect: {
        status: writersOffInspect.status,
        tag: String.split(writersOffInspect.text, '"')[3],
        holdsProfile: String.includes(canaries.profile)(writersOffInspect.text),
      },
      writersOffWrongKey,
    }).toStrictEqual({
      unset: { status: 503, text: '{"_tag":"MaintenanceUnavailable"}' },
      clientRead: "Abandoned 1",
      unsetMaintenanceHolders: {},
      writersOff: { status: 403, text: '{"_tag":"MaintenanceDisabled"}' },
      writersOffInspect: { status: 200, tag: "Abandoned", holdsProfile: false },
      writersOffWrongKey: { status: 401, text: '{"_tag":"MaintenanceUnauthorized"}' },
    });
  }).pipe(Effect.scoped),
  { timeout: 240_000 },
);
