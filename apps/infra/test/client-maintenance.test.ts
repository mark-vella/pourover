import * as State from "alchemy/State";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Command from "effect/cli/Command";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { expect } from "@effect/vitest";

import {
  MaintenanceHttpClient,
  MaintenanceReceipt,
  clientMaintenanceCommand,
} from "@pourover/client-maintenance/ClientMaintenance";
import { AccountWriteAttempt, firstAttempt } from "@pourover/onboarding/Client/AccountWriteOutcome";
import type { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "@pourover/onboarding/Client/MaintenanceRequestId";
import { MaintenanceDecision } from "@pourover/onboarding/Client/ResolveAccountResolution.command";
import { CLIENT_MAINTENANCE_PATH } from "@pourover/onboarding/ClientMaintenanceApi.api";
import { CLIENT_MAINTENANCE_INSPECT_PATH } from "@pourover/onboarding/ClientMaintenanceInspection";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../src/providers.ts";
import * as DrillStack from "./client-maintenance/DrillStack.ts";
import * as Drill from "./ClientMaintenanceDrill.ts";
import { destroyUnlessKept } from "./Scenario.ts";

const canaries = {
  profile: "R1T4-PROFILE-CANARY-7731",
  email: "r1t4-canary-7731@example.invalid",
  wrongKey: "R1T4wrongKeyCanary7731R1T4wrongKeyCanary7731R1T4",
};

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Cloudflare.state(),
  stage: DrillStack.stage,
});

const ownerRoot = beforeAll(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const maybeConfigured = yield* Config.option(Config.String("CLIENT_MAINTENANCE_DRILL_DIR"));

    if (Option.isSome(maybeConfigured)) {
      return { root: maybeConfigured.value, owned: false };
    }

    const root = yield* fs.makeTempDirectory({ prefix: "r1t4-owner-" });

    return { root, owned: true };
  }),
);

afterAll(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const owner = yield* ownerRoot;
    const maybeRemovable = Option.filter(Option.fromNullishOr(owner), (entry) => entry.owned);

    if (Option.isSome(maybeRemovable)) {
      yield* fs.remove(maybeRemovable.value.root, { recursive: true });
    }
  }),
);

const stageWrite = Semaphore.makeUnsafe(1).withPermits(1);

const stack = beforeAll(
  stageWrite(deploy(DrillStack.stackWith(DrillStack.recording(1)))).pipe(Effect.timeout("840 seconds")),
  {
    timeout: 900_000,
  },
);

afterAll(destroy(DrillStack.stackWith(DrillStack.recording(1))).pipe(stageWrite, destroyUnlessKept), {
  timeout: 1_200_000,
});

const deployed = Effect.flatMap(stack, (output) =>
  Effect.map(
    Effect.all([Effect.fromNullishOr(output.ingress), Effect.fromNullishOr(output.maintenanceKey)], { concurrency: 1 }),
    ([url, key]) => ({
      gateway: output.gateway,
      ingress: url,
      key: Redacted.value(key),
    }),
  ),
);

const keep = Effect.fnUntraced(function* (kind: "cli" | "fault", text: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { root } = yield* ownerRoot;
  const directory = path.join(root, "outputs");

  yield* fs.makeDirectory(directory, { recursive: true });

  const file = yield* fs.makeTempFile({ directory, prefix: `${kind}-`, suffix: ".txt" });

  yield* fs.writeFileString(file, text);
});

const isWorkerRow = (row: State.PersistedState | undefined) =>
  State.isResourceState(row) && row.resourceType === "Cloudflare.Worker";

const BindingItem = Schema.Struct({
  type: Schema.String,
  name: Schema.String.pipe(Schema.optionalKey),
  service: Schema.String.pipe(Schema.optionalKey),
});

const WorkersDev = Schema.Union([
  Schema.Boolean,
  Schema.Struct({
    enabled: Schema.Boolean.pipe(Schema.optionalKey),
    previewsEnabled: Schema.Boolean.pipe(Schema.optionalKey),
  }),
]);

type WorkerRow = typeof WorkerRow.Type;

const WorkerRow = Schema.Struct({
  fqn: Schema.String,
  props: Schema.Struct({
    compatibility: Schema.Struct({ date: Schema.String.pipe(Schema.optionalKey) }).pipe(Schema.optionalKey),
    workersDev: WorkersDev.pipe(Schema.optionalKey),
    observability: Schema.Struct({
      traces: Schema.Struct({ enabled: Schema.Boolean.pipe(Schema.optionalKey) }).pipe(Schema.optionalKey),
    }).pipe(Schema.optionalKey),
  }),
  attr: Schema.Struct({
    workerName: Schema.String,
    urls: Schema.Array(Schema.String),
    hash: Schema.Struct({ metadata: Schema.String.pipe(Schema.optionalKey) }).pipe(Schema.optionalKey),
  }),
  bindings: Schema.Array(
    Schema.Struct({
      data: Schema.Struct({
        bindings: BindingItem.pipe(Schema.Array, Schema.optionalKey),
        env: Schema.JsonObject.pipe(Schema.optionalKey),
      }),
    }),
  ),
});

const decodeWorkerRow = Schema.decodeUnknownEffect(WorkerRow);

const workerFacts = (row: WorkerRow) => {
  const items = Array.flatMap(row.bindings, (binding) => binding.data.bindings ?? []);
  const envNames = Array.flatMap(row.bindings, (binding) => Record.keys(binding.data.env ?? {}));

  return {
    fqn: row.fqn,
    workerName: row.attr.workerName,
    names: Array.sort(
      [
        ...Array.map(items, (item) => `${item.type}:${item.name ?? ""}`),
        ...Array.map(envNames, (name) => `env:${name}`),
      ],
      Order.String,
    ),
    services: Array.flatMap(items, (item) =>
      item.type === "service" && item.service !== undefined ? [item.service] : [],
    ),
    workersDev: row.props.workersDev ?? null,
    compatibilityDate: row.props.compatibility?.date ?? null,
    traces: row.props.observability?.traces?.enabled ?? null,
    urls: row.attr.urls,
    metadataHash: row.attr.hash?.metadata ?? null,
  };
};

type WorkerFacts = ReturnType<typeof workerFacts>;

const deployedGraph = Effect.gen(function* () {
  const makeStore = yield* State.State;
  const store = yield* makeStore;
  const fqns = yield* store.list({ stack: DrillStack.stackName, stage: DrillStack.stage });

  const rows = yield* Effect.forEach(
    fqns,
    (fqn) => store.get({ stack: DrillStack.stackName, stage: DrillStack.stage, fqn }),
    { concurrency: 1 },
  );

  const workers = yield* Effect.forEach(Array.filter(rows, isWorkerRow), (row) => decodeWorkerRow(row), {
    concurrency: 1,
  });

  return { fqns, workers: Array.map(workers, workerFacts) };
});

const byWorker = <A>(workers: ReadonlyArray<WorkerFacts>, read: (worker: WorkerFacts) => A) =>
  Record.fromEntries(Array.map(workers, (worker) => [worker.fqn, read(worker)] as const));

const workerAt = (workers: ReadonlyArray<WorkerFacts>, fqn: string) =>
  Effect.fromOption(Array.findFirst(workers, (worker) => worker.fqn === fqn));

const maintenanceNames = (names: ReadonlyArray<string>) =>
  Array.filter(names, (name) => Function.pipe(name, String.includes("CLIENT_MAINTENANCE_")));

const pastAdmissionClasses = new Set(["decision", "not-applied", "refused-writers-off"]);

const receiverClasses = new Set([...pastAdmissionClasses, "refused-at-admission"]);

const canonical: Drill.Spelling = {
  target: CLIENT_MAINTENANCE_PATH,
  method: "POST",
  contentType: "application/x-ndjson",
  oversized: false,
  upgrade: false,
};

const rawExchange = Effect.fnUntraced(function* (origin: string, text: string) {
  const { hostname } = new URL(origin);

  const socket = yield* NodeSocket.makeTls({
    host: hostname,
    port: 443,
    servername: hostname,
    openTimeout: "10 seconds",
  });

  return yield* Drill.exchangeOver(socket, text);
});

const exchangeAt = (
  origin: string,
  request: {
    readonly spelling: Drill.Spelling;
    readonly body: string;
    readonly headers: globalThis.Record<string, string>;
  },
) => rawExchange(origin, Drill.requestText(request.spelling, new URL(origin).host, request.body, request.headers));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const abandonLine = Effect.fnUntraced(function* (
  userId: string,
  details: { readonly attempt: number; readonly requestId: MaintenanceRequestId },
) {
  const payload = {
    target: UserId.make(userId),
    commandId: maintenanceCommandIdOf(details.requestId),
    input: { action: "abandon", attempt: AccountWriteAttempt.make(details.attempt), requestId: details.requestId },
  };

  const encoded = yield* encodeJson(payload).pipe(Effect.orDie);

  return `{"_tag":"Request","id":"1","tag":"ResolveAccountResolution","payload":${encoded},"headers":[]}\n`;
});

const staleLine = (userId: string) =>
  abandonLine(userId, { attempt: 7, requestId: MaintenanceRequestId.make("f6f6f6f6-6666-4666-b666-666666666666") });

const liveLine = (userId: string) =>
  abandonLine(userId, { attempt: 1, requestId: MaintenanceRequestId.make("a7a7a7a7-7777-4777-8777-777777777777") });

const untilSteady = <E, R>(exchange: Effect.Effect<Drill.Answer, E, R>, accepted: (answer: Drill.Answer) => boolean) =>
  Effect.forEach([1, 2, 3], () => exchange.pipe(Effect.option, Effect.delay("2 seconds")), { concurrency: 1 }).pipe(
    Effect.tap((batch) =>
      Effect.logInfo("Drill poll batch").pipe(
        Effect.annotateLogs({
          classes: Function.pipe(
            batch,
            Array.map(Option.match({ onNone: () => "failed", onSome: Drill.classifyAnswer })),
            Array.join(","),
          ),
        }),
      ),
    ),
    Effect.repeat({ until: Array.every(Option.exists(accepted)) }),
    Effect.map(Array.getSomes),
    Effect.timeout("3 minutes"),
  );

const inspectBody = (userId: string) => encodeJson({ target: userId }).pipe(Effect.orDie);

const cliTransport = Layer.build(MaintenanceHttpClient).pipe(Effect.map(Context.get(HttpClient.HttpClient)));

type Transport = (base: HttpClient.HttpClient) => HttpClient.HttpClient;

const runCli = Effect.fnUntraced(function* (args: ReadonlyArray<string>, transport: Transport = (same) => same) {
  const stdout: globalThis.Array<string> = [];
  const stderr: globalThis.Array<string> = [];

  const record = (into: globalThis.Array<string>) =>
    Sink.forEach((chunk: string | Uint8Array) =>
      Effect.sync(() => into.push(Predicate.isString(chunk) ? chunk : new TextDecoder().decode(chunk))),
    );

  const stdio = Stdio.make({
    args: Effect.succeed([]),
    stdout: () => record(stdout),
    stderr: () => record(stderr),
    stdin: Stream.empty,
  });

  const http = yield* cliTransport;

  const exit = yield* Function.pipe(
    args,
    Command.runWith(clientMaintenanceCommand, { version: "0.0.0" }),
    Effect.updateService(Console.Console, (current) =>
      Object.assign(Object.create(current), {
        log: (...parts: ReadonlyArray<unknown>) =>
          stderr.push(Function.pipe(parts, Array.map(globalThis.String), Array.join(" "))),
        error: (...parts: ReadonlyArray<unknown>) =>
          stderr.push(Function.pipe(parts, Array.map(globalThis.String), Array.join(" "))),
      }),
    ),
    Effect.provideService(Stdio.Stdio, stdio),
    Effect.provideService(HttpClient.HttpClient, transport(http)),
    Effect.exit,
  );

  const code = Exit.isSuccess(exit) ? 0 : exit.cause.pipe(Cause.squash, Runtime.getErrorExitCode);
  const run = { code, stdout: Array.join(stdout, ""), stderr: Array.join(stderr, "\n") };

  yield* keep("cli", `${run.stdout}\n${run.stderr}`);

  return run;
});

const transportError = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description: "r1t4 answer dropped" }),
  });

const dropAnswerAfterCommit: Transport = (http) =>
  HttpClient.make((request) =>
    http.execute(request).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(() => request.pipe(transportError, Effect.fail)),
    ),
  );

const faultBodies: globalThis.Array<string> = [];

const defectAfterCommit: Transport = (http) =>
  HttpClient.make((request) =>
    http.execute(request).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(() => {
        const message = `Error: decided for ${canaries.profile} <${canaries.email}>`;

        return encodeJson(RpcMessage.ResponseDefectEncoded({ name: "Error", message })).pipe(
          Effect.orDie,
          Effect.map((encoded) => {
            const text = `${encoded}\n`;

            faultBodies.push(text);

            return HttpClientResponse.fromWeb(request, new Response(text, { status: 200 }));
          }),
        );
      }),
    ),
  );

const untilReachable = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.retry(self, {
    while: (error) =>
      Predicate.isTagged(error, "RpcClientError") || Predicate.isTagged(error, "AuthenticationUnavailable"),
    schedule: Schedule.spaced("1 second"),
    times: 30,
  });

const clientAs = Effect.fnUntraced(function* (gateway: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${userId}`));

  const protocol = yield* Domain.protocolHttp(`${gateway}/api/onboarding/client`).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie)),
    Layer.build,
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const outcomeOf = (state: ClientOnboardingState | null) => {
  if (state === null) {
    return "none";
  }

  return Predicate.isTagged(state, "Finishing")
    ? `${state.accountWrite._tag} ${state.accountWrite.attempt}`
    : state._tag;
};

const stateOf = Effect.fnUntraced(function* (gateway: string, userId: string) {
  const client = yield* clientAs(gateway, userId);

  return yield* client.ClientProgress.get(UserId.make(userId)).pipe(Effect.map(outcomeOf));
}, Effect.scoped);

const settledState = (gateway: string, target: { readonly userId: string; readonly until: string }) =>
  stateOf(gateway, target.userId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (outcome) => outcome === target.until }),
    Effect.timeout("60 seconds"),
  );

const requireResolution = Effect.fnUntraced(function* (gateway: string, userId: string) {
  const client = yield* clientAs(gateway, userId);
  const target = UserId.make(userId);

  yield* client
    .SaveProfile({ userId: target, profile: { displayName: canaries.profile, countryCode: "MT" } })
    .pipe(untilReachable);
  yield* client.AcceptTerms({ userId: target });
  yield* client.Submit({ userId: target });

  return yield* settledState(gateway, { userId, until: "ResolutionRequired 1" });
}, Effect.scoped);

const ownerFiles = Effect.fnUntraced(function* (
  name: string,
  connection: { readonly ingress: string; readonly credential: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { root } = yield* ownerRoot;
  const directory = path.join(root, name);
  const at = (file: string) => path.join(directory, file);

  const deployment = yield* encodeJson({ url: connection.ingress, stage: DrillStack.stage }).pipe(Effect.orDie);

  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(at("deployment.json"), deployment);
  yield* fs.writeFileString(at("credential"), `${connection.credential}\n`, { mode: 0o600 });

  const prepare = (
    userId: string,
    options: { readonly action: "retry" | "abandon"; readonly attempt: number; readonly request: string },
  ) =>
    runCli([
      "prepare",
      "--deployment",
      at("deployment.json"),
      "--target",
      userId,
      "--action",
      options.action,
      "--expected-attempt",
      `${options.attempt}`,
      "--request-file",
      options.request,
    ]);

  const sendArgs = (request: string, receipt: string) => [
    "send",
    "--deployment",
    at("deployment.json"),
    "--request-file",
    request,
    "--credential-file",
    at("credential"),
    "--receipt-file",
    receipt,
  ];

  const inspect = Effect.fnUntraced(function* (userId: string) {
    const target = yield* encodeJson({ target: userId }).pipe(Effect.orDie);

    yield* fs.writeFileString(at(`${userId}.target.json`), target);

    return yield* runCli([
      "inspect",
      "--deployment",
      at("deployment.json"),
      "--target-file",
      at(`${userId}.target.json`),
      "--credential-file",
      at("credential"),
    ]);
  });

  return { at, prepare, sendArgs, inspect };
});

const readRequestId = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);

  return yield* Function.pipe(
    text,
    Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ requestId: Schema.String }))),
    Effect.map((decoded) => decoded.requestId),
  );
});

const readReceipt = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);

  return yield* Function.pipe(
    text,
    Schema.decodeEffect(MaintenanceReceipt.pipe(Schema.toCodecJson, Schema.fromJsonString)),
  );
});

const fileFacts = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(file);

  if (!exists) {
    return { exists, mode: null };
  }

  const info = yield* fs.stat(file);

  return { exists, mode: (info.mode & 0o777).toString(8) };
});

const absent = { exists: false, mode: null };

const atLine = (stdout: string) => /^at: (.+)$/mu.exec(stdout)?.[1] ?? "";

const decidedLine = (stdout: string) => /^decided at: (.+)$/mu.exec(stdout)?.[1] ?? "";

const caseClock = (openedAt: string) => {
  const opened = DateTime.makeUnsafe(openedAt);

  return Array.join(
    [
      `opened at: ${openedAt}`,
      `review at: ${DateTime.formatIso(DateTime.add(opened, { days: 7 }))}`,
      `expires at: ${DateTime.formatIso(DateTime.add(opened, { days: 30 }))}`,
    ],
    "\n",
  );
};

const firstLines = (stdout: string, count: number) => String.split(stdout, "\n").slice(0, count);

const unconfirmed = (reason: string) =>
  `Unconfirmed (${reason}): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.`;

const notApplied = (rejection: string) =>
  `Not applied: ${rejection}. The stage looked up this request id and holds no decision under it. The request was not resent. A later send of the same file is a first possible acceptance, not a replay.`;

const refusedAtEntry = (refusal: string) =>
  `Refused at entry: ${refusal}. The stage refused this send before it looked up this request; this send recorded nothing, and it says nothing about earlier sends of this file. If an earlier send was unconfirmed, it may have committed: restore access, then inspect or resend the same file unchanged.`;

const receiptView = (receipt: MaintenanceReceipt) => ({
  requestId: receipt.requestId,
  stream: receipt.stream,
  streamVersion: receipt.streamVersion,
  decision: receipt.decision,
});

test(
  "phase 1: the deployed graph has one hop, from the public ingress to the private Onboarding Worker, and only Onboarding holds the capability",
  Effect.gen(function* () {
    const { gateway, ingress } = yield* deployed;
    const { fqns, workers } = yield* deployedGraph;
    const ingressWorker = yield* workerAt(workers, "ClientMaintenance");
    const onboardingWorker = yield* workerAt(workers, "Onboarding");
    const keyless = yield* staleLine("u-drill-graph");

    const edge = yield* Effect.all(
      {
        ingress: exchangeAt(ingress, { spelling: canonical, body: keyless, headers: {} }),
        onboardingSibling: exchangeAt(Drill.siblingWorkersDevOrigin(ingress, onboardingWorker.workerName), {
          spelling: canonical,
          body: keyless,
          headers: {},
        }),
        gateway: exchangeAt(gateway, { spelling: canonical, body: keyless, headers: {} }),
      },
      { concurrency: 1 },
    );

    yield* Effect.logInfo("Client maintenance drill graph").pipe(
      Effect.annotateLogs({
        workerNames: byWorker(workers, (worker) => worker.workerName),
        bindingNames: byWorker(workers, (worker) => Array.join(worker.names, ",")),
        edge: Record.map(edge, (answer) => answer.status),
      }),
    );

    expect({
      workers: Function.pipe(
        workers,
        Array.map((worker) => worker.fqn),
        Array.sort(Order.String),
      ),
      ingressBindings: ingressWorker.names,
      ingressServices: ingressWorker.services,
      bindersOfIngress: Function.pipe(
        workers,
        Array.filter((worker) => worker.services.includes(ingressWorker.workerName)),
        Array.map((worker) => worker.fqn),
      ),
      maintenanceNames: byWorker(workers, (worker) => maintenanceNames(worker.names)),
      workersDev: byWorker(workers, (worker) => worker.workersDev),
      compatibilityDate: byWorker(workers, (worker) => worker.compatibilityDate),
      urls: { ingress: ingressWorker.urls, onboarding: onboardingWorker.urls },
      ingressOnWorkersDev: Function.pipe(new URL(ingress).hostname, String.endsWith(".workers.dev")),
      ingressRowListed: fqns.includes("ClientMaintenance"),
      edge: {
        ingress: Drill.classifyAnswer(edge.ingress),
        onboardingSiblingReachedReceiver: receiverClasses.has(Drill.classifyAnswer(edge.onboardingSibling)),
        gatewayReachedReceiver: receiverClasses.has(Drill.classifyAnswer(edge.gateway)),
      },
    }).toStrictEqual({
      workers: ["Api", "Auth", "ClientMaintenance", "Onboarding"],
      ingressBindings: ["service:Onboarding"],
      ingressServices: [onboardingWorker.workerName],
      bindersOfIngress: [],
      maintenanceNames: {
        Api: [],
        Auth: [],
        ClientMaintenance: [],
        Onboarding: [
          "env:CLIENT_MAINTENANCE_KEY",
          "plain_text:CLIENT_MAINTENANCE_CREDENTIAL_ID",
          "plain_text:CLIENT_MAINTENANCE_EXPIRES_AT",
        ],
      },
      workersDev: {
        Api: { enabled: true, previewsEnabled: false },
        Auth: null,
        ClientMaintenance: { enabled: true, previewsEnabled: false },
        Onboarding: false,
      },
      compatibilityDate: { Api: "2026-08-31", Auth: null, ClientMaintenance: "2026-08-31", Onboarding: "2026-08-31" },
      urls: { ingress: [ingress], onboarding: [] },
      ingressOnWorkersDev: true,
      ingressRowListed: true,
      edge: {
        ingress: "refused-at-admission",
        onboardingSiblingReachedReceiver: false,
        gatewayReachedReceiver: false,
      },
    });
  }),
  { timeout: 120_000 },
);

test(
  "phase 1: the deployed record keeps the explicit trace settings on the gateway, the ingress and the Onboarding Worker",
  Effect.gen(function* () {
    const { workers } = yield* deployedGraph;

    expect(byWorker(workers, (worker) => worker.traces)).toStrictEqual({
      Api: true,
      Auth: null,
      ClientMaintenance: true,
      Onboarding: true,
    });
  }),
  { timeout: 60_000 },
);

test(
  "phase 1: through Cloudflare's edge no near spelling, other method, upgrade or oversized body reaches a decision, a near spelling with a wrong key stops at admission, and the same request with the right key records",
  Effect.gen(function* () {
    const { gateway, ingress, key } = yield* deployed;
    const userId = "u-drill-edge";
    const required = yield* requireResolution(gateway, userId);
    const authorized = { authorization: `Bearer ${key}` };
    const wronglyKeyed = { authorization: `Bearer ${canaries.wrongKey}` };
    const stale = yield* staleLine(userId);
    const live = yield* liveLine(userId);
    const inspected = yield* inspectBody(userId);

    const sendAll = (
      spellings: globalThis.Record<string, Drill.Spelling>,
      options: { readonly line: string; readonly headers: globalThis.Record<string, string> },
    ) =>
      Effect.forEach(
        Record.toEntries(spellings),
        ([name, spelling]) => {
          const body = Function.pipe(spelling.target, String.startsWith(CLIENT_MAINTENANCE_INSPECT_PATH))
            ? inspected
            : options.line;

          return exchangeAt(ingress, { spelling, body, headers: options.headers }).pipe(
            Effect.map((answer) => [name, answer] as const),
          );
        },
        { concurrency: 1 },
      ).pipe(Effect.map(Record.fromEntries));

    const invariant = yield* sendAll(
      Drill.edgeInvariantSpellings(CLIENT_MAINTENANCE_PATH, CLIENT_MAINTENANCE_INSPECT_PATH),
      { line: stale, headers: authorized },
    );

    const dependent = yield* sendAll(Drill.edgeDependentSpellings(CLIENT_MAINTENANCE_PATH), {
      line: live,
      headers: wronglyKeyed,
    });

    const refusals = yield* Effect.all(
      {
        staleKeyed: exchangeAt(ingress, { spelling: canonical, body: stale, headers: authorized }),
        liveWronglyKeyed: exchangeAt(ingress, { spelling: canonical, body: live, headers: wronglyKeyed }),
      },
      { concurrency: 1 },
    );

    const beforeAccepted = yield* stateOf(gateway, userId);
    const accepted = yield* exchangeAt(ingress, { spelling: canonical, body: live, headers: authorized });
    const after = yield* settledState(gateway, { userId, until: "Abandoned 1" });
    const dependentClasses = Record.map(dependent, Drill.classifyAnswer);

    const isUnexplained = (answer: Drill.Answer) =>
      Drill.classifyAnswer(answer) === "other" && (answer.status === 200 || answer.status >= 500);

    yield* Effect.logInfo("Client maintenance drill edge answers").pipe(
      Effect.annotateLogs(
        Record.map(dependent, (answer) => `${answer.status} ${Function.pipe(answer.text, String.slice(0, 120))}`),
      ),
    );

    yield* Effect.logInfo("Client maintenance drill edge classes").pipe(Effect.annotateLogs(dependentClasses));

    expect({
      required,
      invariant: Record.map(invariant, (answer) => [answer.status, answer.text]),
      pastAdmission: Function.pipe(
        dependentClasses,
        Record.filter((answerClass) => pastAdmissionClasses.has(answerClass)),
        Record.keys,
      ),
      unexplainedDependent: Function.pipe(dependent, Record.filter(isUnexplained), Record.keys),
      refusals: Record.map(refusals, Drill.classifyAnswer),
      beforeAccepted,
      accepted: Drill.classifyAnswer(accepted),
      after,
    }).toStrictEqual({
      required: "ResolutionRequired 1",
      invariant: {
        query: [404, ""],
        subPath: [404, ""],
        upperCase: [404, ""],
        inspectSlash: [404, ""],
        publicClient: [404, ""],
        root: [404, ""],
        get: [404, ""],
        put: [404, ""],
        oversized: [413, ""],
        jsonMaintenance: [415, ""],
        ndjsonInspect: [415, ""],
      },
      pastAdmission: [],
      unexplainedDependent: [],
      refusals: { staleKeyed: "not-applied", liveWronglyKeyed: "refused-at-admission" },
      beforeAccepted: "ResolutionRequired 1",
      accepted: "decision",
      after: "Abandoned 1",
    });
  }),
  { timeout: 600_000 },
);

test(
  "phase 1: the CLI inspects, retries and abandons through the deployed ingress with literal receipts, and refuses a conflict, a stale attempt, a missing target and a wrong key",
  Effect.gen(function* () {
    const { gateway, ingress, key } = yield* deployed;
    const fs = yield* FileSystem.FileSystem;
    const owner = yield* ownerFiles("happy", { ingress, credential: key });
    const refusals = yield* ownerFiles("refusals", { ingress, credential: key });
    const wrong = yield* ownerFiles("wrong-key", { ingress, credential: canaries.wrongKey });

    const required = yield* Effect.all(
      [requireResolution(gateway, "u-drill-retry"), requireResolution(gateway, "u-drill-abandon")],
      { concurrency: 1 },
    );

    const inspectedBefore = yield* owner.inspect("u-drill-retry");

    const preparedRetry = yield* owner.prepare("u-drill-retry", {
      action: "retry",
      attempt: 1,
      request: owner.at("retry.request.json"),
    });

    const preparedAbandon = yield* owner.prepare("u-drill-abandon", {
      action: "abandon",
      attempt: 1,
      request: owner.at("abandon.request.json"),
    });

    const retried = yield* runCli(owner.sendArgs(owner.at("retry.request.json"), owner.at("retry.receipt.json")));
    const abandoned = yield* runCli(owner.sendArgs(owner.at("abandon.request.json"), owner.at("abandon.receipt.json")));
    const retryState = yield* settledState(gateway, { userId: "u-drill-retry", until: "ResolutionRequired 2" });
    const abandonState = yield* settledState(gateway, { userId: "u-drill-abandon", until: "Abandoned 1" });
    const inspectedAfter = yield* owner.inspect("u-drill-retry");
    const retryRequestId = yield* readRequestId(owner.at("retry.request.json"));
    const abandonRequestId = yield* readRequestId(owner.at("abandon.request.json"));
    const retryReceipt = yield* readReceipt(owner.at("retry.receipt.json"));
    const abandonReceipt = yield* readReceipt(owner.at("abandon.receipt.json"));

    const original = yield* fs.readFileString(owner.at("retry.request.json"));
    const asAbandon = Function.pipe(original, String.replace('"action":"retry"', '"action":"abandon"'));

    yield* fs.writeFileString(refusals.at("conflict.request.json"), asAbandon, { mode: 0o600 });
    yield* refusals.prepare("u-drill-retry", {
      action: "retry",
      attempt: 1,
      request: refusals.at("stale.request.json"),
    });
    yield* refusals.prepare("u-drill-never", {
      action: "retry",
      attempt: 1,
      request: refusals.at("missing.request.json"),
    });
    yield* refusals.prepare("u-drill-retry", {
      action: "retry",
      attempt: 2,
      request: refusals.at("later.request.json"),
    });

    const conflicted = yield* runCli(
      refusals.sendArgs(refusals.at("conflict.request.json"), refusals.at("conflict.receipt.json")),
    );

    const stale = yield* runCli(
      refusals.sendArgs(refusals.at("stale.request.json"), refusals.at("stale.receipt.json")),
    );

    const missing = yield* runCli(
      refusals.sendArgs(refusals.at("missing.request.json"), refusals.at("missing.receipt.json")),
    );

    const wrongKey = yield* runCli(
      wrong.sendArgs(refusals.at("later.request.json"), refusals.at("later.receipt.json")),
    );

    const refusedReceipts = yield* Effect.forEach(
      ["conflict", "stale", "missing", "later"],
      (name) => fileFacts(refusals.at(`${name}.receipt.json`)),
      { concurrency: 1 },
    );

    const savedModes = yield* Effect.forEach(
      ["retry.request.json", "abandon.request.json", "retry.receipt.json", "abandon.receipt.json"],
      (file) => fileFacts(owner.at(file)),
      { concurrency: 1 },
    );

    const finalState = yield* stateOf(gateway, "u-drill-retry");
    const decidedAt = DateTime.formatIso(retryReceipt.decision.decidedAt);
    const conflict = `Conflict: this request id already holds Retried (attempt 2, decided ${decidedAt}). Nothing new was recorded.`;

    expect({
      required,
      inspectedBefore,
      prepared: [preparedRetry.code, preparedAbandon.code],
      retried,
      abandoned,
      retryReceipt: receiptView(retryReceipt),
      abandonReceipt: receiptView(abandonReceipt),
      states: [retryState, abandonState],
      inspectedAfter,
      savedModes,
      edited: asAbandon !== original,
      conflicted: [conflicted.code, conflicted.stdout, conflicted.stderr],
      stale: [stale.code, stale.stderr],
      missing: [missing.code, missing.stderr],
      wrongKey: [wrongKey.code, wrongKey.stderr],
      refusedReceipts,
      finalState,
    }).toStrictEqual({
      required: ["ResolutionRequired 1", "ResolutionRequired 1"],
      inspectedBefore: {
        code: 0,
        stdout: `stage: cmdrill\noutcome: ResolutionRequired\nattempt: 1\nreason: missing-user\nat: ${atLine(inspectedBefore.stdout)}\n${caseClock(atLine(inspectedBefore.stdout))}\n`,
        stderr: "",
      },
      prepared: [0, 0],
      retried: {
        code: 0,
        stdout: `accepted: Retried\nnext attempt: 2\ndecided at: ${decidedLine(retried.stdout)}\nreceipt: ${owner.at("retry.receipt.json")}\n`,
        stderr: "",
      },
      abandoned: {
        code: 0,
        stdout: `accepted: Abandoned\nabandoned attempt: 1\ndecided at: ${decidedLine(abandoned.stdout)}\nreceipt: ${owner.at("abandon.receipt.json")}\n`,
        stderr: "",
      },
      retryReceipt: {
        requestId: retryRequestId,
        stream: "ClientOnboarding/u-drill-retry",
        streamVersion: 5,
        decision: MaintenanceDecision.cases.Retried.make({
          requestId: retryReceipt.requestId,
          decidedAt: retryReceipt.decision.decidedAt,
          nextAttempt: AccountWriteAttempt.make(2),
        }),
      },
      abandonReceipt: {
        requestId: abandonRequestId,
        stream: "ClientOnboarding/u-drill-abandon",
        streamVersion: 5,
        decision: MaintenanceDecision.cases.Abandoned.make({
          requestId: abandonReceipt.requestId,
          decidedAt: abandonReceipt.decision.decidedAt,
          attempt: firstAttempt,
        }),
      },
      states: ["ResolutionRequired 2", "Abandoned 1"],
      inspectedAfter: {
        code: 0,
        stdout: `stage: cmdrill\noutcome: ResolutionRequired\nattempt: 2\nreason: missing-user\nat: ${atLine(inspectedAfter.stdout)}\n${caseClock(atLine(inspectedBefore.stdout))}\n`,
        stderr: "",
      },
      savedModes: [
        { exists: true, mode: "600" },
        { exists: true, mode: "600" },
        { exists: true, mode: "600" },
        { exists: true, mode: "600" },
      ],
      edited: true,
      conflicted: [3, "", conflict],
      stale: [2, notApplied("MaintenanceNotApplicable")],
      missing: [2, notApplied("MaintenanceTargetMissing")],
      wrongKey: [5, refusedAtEntry("MaintenanceUnauthorized")],
      refusedReceipts: [absent, absent, absent, absent],
      finalState: "ResolutionRequired 2",
    });
  }),
  { timeout: 300_000 },
);

test(
  "phase 1: an answer dropped or replaced after the commit is unconfirmed and saves no receipt, and the unchanged resends return one identical receipt",
  Effect.gen(function* () {
    const { gateway, ingress, key } = yield* deployed;
    const fs = yield* FileSystem.FileSystem;
    const owner = yield* ownerFiles("lost", { ingress, credential: key });

    yield* Effect.all(
      [requireResolution(gateway, "u-drill-lost-retry"), requireResolution(gateway, "u-drill-lost-abandon")],
      { concurrency: 1 },
    );
    yield* owner.prepare("u-drill-lost-retry", {
      action: "retry",
      attempt: 1,
      request: owner.at("retry.request.json"),
    });
    yield* owner.prepare("u-drill-lost-abandon", {
      action: "abandon",
      attempt: 1,
      request: owner.at("abandon.request.json"),
    });

    const retryArgs = owner.sendArgs(owner.at("retry.request.json"), owner.at("retry.receipt.json"));
    const abandonArgs = owner.sendArgs(owner.at("abandon.request.json"), owner.at("abandon.receipt.json"));
    const lostRetry = yield* runCli(retryArgs, dropAnswerAfterCommit);
    const lostAbandon = yield* runCli(abandonArgs, defectAfterCommit);

    yield* Effect.forEach(faultBodies, (body) => keep("fault", body), { concurrency: 1 });

    const afterLoss = yield* Effect.all(
      [fileFacts(owner.at("retry.receipt.json")), fileFacts(owner.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const retryState = yield* settledState(gateway, { userId: "u-drill-lost-retry", until: "ResolutionRequired 2" });
    const abandonState = yield* settledState(gateway, { userId: "u-drill-lost-abandon", until: "Abandoned 1" });
    const resentRetry = yield* runCli(retryArgs);
    const resentAbandon = yield* runCli(abandonArgs);

    const firstTexts = yield* Effect.all(
      [fs.readFileString(owner.at("retry.receipt.json")), fs.readFileString(owner.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const againRetry = yield* runCli(retryArgs);
    const againAbandon = yield* runCli(abandonArgs);

    const againTexts = yield* Effect.all(
      [fs.readFileString(owner.at("retry.receipt.json")), fs.readFileString(owner.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const receipts = yield* Effect.all(
      [readReceipt(owner.at("retry.receipt.json")), readReceipt(owner.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const finalStates = yield* Effect.all(
      [stateOf(gateway, "u-drill-lost-retry"), stateOf(gateway, "u-drill-lost-abandon")],
      { concurrency: 1 },
    );

    expect({
      lost: [
        [lostRetry.code, lostRetry.stderr],
        [lostAbandon.code, lostAbandon.stderr],
      ],
      afterLoss,
      states: [retryState, abandonState],
      resent: [resentRetry.code, resentAbandon.code, againRetry.code, againAbandon.code],
      identical: [againTexts[0] === firstTexts[0], againTexts[1] === firstTexts[1]],
      decisions: Array.map(receipts, (receipt) => [receipt.stream, receipt.streamVersion, receipt.decision._tag]),
      finalStates,
    }).toStrictEqual({
      lost: [
        [4, unconfirmed("transport")],
        [4, unconfirmed("defect")],
      ],
      afterLoss: [absent, absent],
      states: ["ResolutionRequired 2", "Abandoned 1"],
      resent: [0, 0, 0, 0],
      identical: [true, true],
      decisions: [
        ["ClientOnboarding/u-drill-lost-retry", 5, "Retried"],
        ["ClientOnboarding/u-drill-lost-abandon", 5, "Abandoned"],
      ],
      finalStates: ["ResolutionRequired 2", "Abandoned 1"],
    });
  }),
  { timeout: 300_000 },
);

const metadataHashOf = (workers: ReadonlyArray<WorkerFacts>) =>
  Function.pipe(
    workers,
    Array.findFirst((worker) => worker.fqn === "Onboarding"),
    Option.flatMapNullishOr((worker) => worker.metadataHash),
    Option.getOrNull,
  );

test(
  "phase 1: after a redeploy that changes the Onboarding Worker's recorded metadata hash, inspect answers and the accepted requests resent unchanged return byte-identical receipts",
  Effect.gen(function* () {
    const { gateway, ingress, key } = yield* deployed;
    const fs = yield* FileSystem.FileSystem;
    const happy = yield* ownerFiles("happy", { ingress, credential: key });
    const replay = yield* ownerFiles("redeployed", { ingress, credential: key });
    const graphBefore = yield* deployedGraph;

    yield* stageWrite(deploy(DrillStack.stackWith(DrillStack.recording(2))));

    const graphAfter = yield* deployedGraph;
    const before = metadataHashOf(graphBefore.workers);
    const after = metadataHashOf(graphAfter.workers);

    const inspected = yield* happy
      .inspect("u-drill-retry")
      .pipe(
        Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (result) => result.code === 0, times: 30 }),
        Effect.timeout("2 minutes"),
      );

    const replayRetry = yield* runCli(replay.sendArgs(happy.at("retry.request.json"), replay.at("retry.receipt.json")));

    const replayAbandon = yield* runCli(
      replay.sendArgs(happy.at("abandon.request.json"), replay.at("abandon.receipt.json")),
    );

    const original = yield* Effect.all(
      [fs.readFileString(happy.at("retry.receipt.json")), fs.readFileString(happy.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const replayed = yield* Effect.all(
      [fs.readFileString(replay.at("retry.receipt.json")), fs.readFileString(replay.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const states = yield* Effect.all([stateOf(gateway, "u-drill-retry"), stateOf(gateway, "u-drill-abandon")], {
      concurrency: 1,
    });

    expect({
      metadataHash: { before: before !== null, after: after !== null, changed: before !== after },
      inspected: [inspected.code, ...firstLines(inspected.stdout, 3)],
      replays: [replayRetry.code, replayAbandon.code],
      identical: [replayed[0] === original[0], replayed[1] === original[1]],
      states,
    }).toStrictEqual({
      metadataHash: { before: true, after: true, changed: true },
      inspected: [0, "stage: cmdrill", "outcome: ResolutionRequired", "attempt: 2"],
      replays: [0, 0],
      identical: [true, true],
      states: ["ResolutionRequired 2", "Abandoned 1"],
    });
  }),
  { timeout: 900_000 },
);

test(
  "phase 2: writers switched to retry refuse a send at the entry while inspect answers, and removing maintenance takes the ingress and every capability binding away",
  Effect.gen(function* () {
    const { gateway, ingress, key } = yield* deployed;
    const owner = yield* ownerFiles("disable", { ingress, credential: key });
    const userId = "u-drill-lost-retry";

    const keyed = { authorization: `Bearer ${key}` };
    const staleBody = yield* staleLine(userId);
    const staleProbe = exchangeAt(ingress, { spelling: canonical, body: staleBody, headers: keyed });

    yield* owner.prepare(userId, { action: "retry", attempt: 2, request: owner.at("disabled.request.json") });
    yield* stageWrite(deploy(DrillStack.stackWith({ maintenance: "on", writers: "retry", generation: 2 })));

    const writersOff = yield* untilSteady(
      staleProbe,
      (answer) => Drill.classifyAnswer(answer) === "refused-writers-off",
    );

    const refused = yield* runCli(owner.sendArgs(owner.at("disabled.request.json"), owner.at("disabled.receipt.json")));

    const receipt = yield* fileFacts(owner.at("disabled.receipt.json"));
    const inspected = yield* owner.inspect("u-drill-abandon");
    const stateWhileDisabled = yield* stateOf(gateway, userId);

    yield* stageWrite(deploy(DrillStack.stackWith({ maintenance: "removed", generation: 2 })));

    const gone = yield* untilSteady(staleProbe, (answer) => Drill.classifyAnswer(answer) === "other");

    const { fqns, workers } = yield* deployedGraph;
    const finalState = yield* stateOf(gateway, userId);

    yield* Effect.logInfo("Client maintenance drill removed ingress answered").pipe(
      Effect.annotateLogs({
        statuses: Function.pipe(
          gone,
          Array.map((answer) => `${answer.status}`),
          Array.join(","),
        ),
      }),
    );

    expect({
      refused: [refused.code, refused.stderr],
      receipt,
      inspected: [inspected.code, ...firstLines(inspected.stdout, 2)],
      stateWhileDisabled,
      writersOff: Array.map(writersOff, Drill.classifyAnswer),
      gone: Array.map(gone, Drill.classifyAnswer),
      maintenanceRows: Array.filter(fqns, (fqn) => Function.pipe(fqn, String.includes("ClientMaintenance"))),
      maintenanceNames: byWorker(workers, (worker) => maintenanceNames(worker.names)),
      finalState,
    }).toStrictEqual({
      refused: [5, refusedAtEntry("MaintenanceDisabled")],
      receipt: absent,
      inspected: [0, "stage: cmdrill", "outcome: Abandoned"],
      stateWhileDisabled: "ResolutionRequired 2",
      writersOff: ["refused-writers-off", "refused-writers-off", "refused-writers-off"],
      gone: ["other", "other", "other"],
      maintenanceRows: [],
      maintenanceNames: { Api: [], Auth: [], Onboarding: [] },
      finalState: "ResolutionRequired 2",
    });
  }),
  { timeout: 1_800_000 },
);

test(
  "phase 2: no CLI output, request or receipt file holds the key, the wrong key, the profile or the email, which the credentials, the stored state and the injected fault held",
  Effect.gen(function* () {
    const { gateway, key } = yield* deployed;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { root } = yield* ownerRoot;
    const entries = yield* fs.readDirectory(root, { recursive: true });

    const files = yield* Effect.filter(
      Array.map(entries, (entry) => path.join(root, entry)),
      (entry) => Effect.map(fs.stat(entry), (info) => info.type === "File"),
    );

    const textsOf = (keepFile: (file: string) => boolean) =>
      Effect.forEach(Array.filter(files, keepFile), (file) => fs.readFileString(file), { concurrency: 1 });

    const keptAs = (kind: "cli" | "fault") => (file: string) =>
      Function.pipe(path.basename(path.dirname(file)), String.startsWith(`${kind}-`));

    const outputs = yield* textsOf(keptAs("cli"));
    const faults = yield* textsOf(keptAs("fault"));

    const ownerTexts = yield* textsOf(
      (file) =>
        Function.pipe(file, String.endsWith(".request.json")) || Function.pipe(file, String.endsWith(".receipt.json")),
    );

    const credentials = yield* textsOf((file) => path.basename(file) === "credential");
    const client = yield* clientAs(gateway, "u-drill-retry");
    const stored = yield* client.ClientProgress.get(UserId.make("u-drill-retry"));
    const storedText = yield* encodeJson(stored).pipe(Effect.orDie);
    const scanned = { key, wrongKey: canaries.wrongKey, profile: canaries.profile, email: canaries.email };

    expect({
      scanned: [outputs.length > 20, ownerTexts.length > 10],
      outputHits: Drill.canaryHits(scanned, outputs),
      fileHits: Drill.canaryHits(scanned, ownerTexts),
      controls: {
        credentials: Drill.canaryHits(scanned, credentials),
        state: Drill.canaryHits(scanned, [storedText]),
        faults: Drill.canaryHits(scanned, faults),
      },
    }).toStrictEqual({
      scanned: [true, true],
      outputHits: [],
      fileHits: [],
      controls: {
        credentials: ["key", "wrongKey"],
        state: ["profile"],
        faults: ["profile", "email"],
      },
    });
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);
