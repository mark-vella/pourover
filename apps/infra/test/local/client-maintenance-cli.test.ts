import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Command from "effect/cli/Command";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import { captureResourceLog } from "@alchemy.run/test/Core";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { ACCOUNT_RESOLUTION } from "@pourover/backend/onboarding/AccountStatus";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import {
  CLIENT_MAINTENANCE_CREDENTIAL_ID,
  CLIENT_MAINTENANCE_EXPIRES_AT,
  CLIENT_MAINTENANCE_KEY,
  MaintenanceCredentialId,
} from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import ClientMaintenanceIngress from "@pourover/backend/onboarding/maintenance/worker";
import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { RecordingOnboardingWorker } from "@pourover/backend/onboarding/recording/worker";
import {
  MaintenanceHttpClient,
  MaintenanceReceipt,
  clientMaintenanceCommand,
  send,
} from "@pourover/client-maintenance/ClientMaintenance";
import type { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { ClientMaintenanceKey, composeClientMaintenance } from "../../src/composeClientMaintenance.ts";
import { cloudflareDomainProviders } from "../../src/providers.ts";
import { reminderOffsets } from "../composeTestStack.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import NoUsersAuthWorker from "./account-resolution/auth.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const canaries = {
  profile: "R1T3-PROFILE-CANARY-5521",
  email: "r1t3-canary-5521@example.invalid",
  wrongKey: "R1T3wrongKeyCanary5521R1T3wrongKeyCanary5521R1T3",
};

const plainText = (name: string, text: string) => ({ bindings: [{ type: "plain_text" as const, name, text }] });

type Capability = "current" | "expired" | "rotated";

type Settings = { readonly record: boolean; readonly capability: Capability };

const ownerId = MaintenanceCredentialId.make("r1t3-owner");

const rotatedCapability = Effect.gen(function* () {
  const onboarding = yield* OnboardingWorker;
  const ingress = yield* ClientMaintenanceIngress;
  const key = yield* Alchemy.Random("ClientMaintenanceKeyRotated");

  yield* onboarding.bind`${CLIENT_MAINTENANCE_KEY}`({ env: { [CLIENT_MAINTENANCE_KEY]: key.text } });
  yield* onboarding.bind`${CLIENT_MAINTENANCE_CREDENTIAL_ID}`(
    plainText(CLIENT_MAINTENANCE_CREDENTIAL_ID, "r1t3-owner-2"),
  );
  yield* onboarding.bind`${CLIENT_MAINTENANCE_EXPIRES_AT}`(
    plainText(CLIENT_MAINTENANCE_EXPIRES_AT, "2030-01-01T00:00:00.000Z"),
  );

  return { ingress, key: key.text };
});

const capabilityOf = (capability: Capability) => {
  if (capability === "rotated") {
    return rotatedCapability;
  }

  const expiresAt = DateTime.makeUnsafe(
    capability === "current" ? "2030-01-01T00:00:00.000Z" : "2020-01-01T00:00:00.000Z",
  );

  return Effect.all(
    {
      ingress: composeClientMaintenance({ credentialId: ownerId, expiresAt }),
      key: Effect.map(ClientMaintenanceKey, (key) => key.text),
    },
    { concurrency: 1 },
  );
};

const stackName = "PouroverClientMaintenanceCli";

const stackWith = (settings: Settings) =>
  Alchemy.Stack(
    stackName,
    { providers: cloudflareDomainProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const { auth, onboarding, api, maintenance } = yield* Effect.all(
        {
          auth: AuthWorker,
          onboarding: OnboardingWorker,
          api: ApiWorker,
          maintenance: capabilityOf(settings.capability),
        },
        { concurrency: 1 },
      ).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway, Onboarding entry and maintenance ingress against an auth Worker that stores no user.
        Effect.provide(RecordingOnboardingWorker.pipe(Layer.provideMerge(NoUsersAuthWorker))),
      );

      const offsets = yield* reminderOffsetsBinding(reminderOffsets).pipe(Effect.orDie);
      const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

      yield* onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });
      yield* onboarding.bind`PUBLIC_APP_URL`(plainText("PUBLIC_APP_URL", "https://app.example.com"));
      yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
      yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });

      if (settings.record) {
        yield* onboarding.bind`${ACCOUNT_RESOLUTION}`(plainText(ACCOUNT_RESOLUTION, "record"));
      }

      return {
        gateway: api.url.as<string>(),
        ingress: maintenance.ingress.url.as<string>(),
        maintenanceKey: maintenance.key,
      };
    }),
  );

const base = { record: true, capability: "current" } as const;

// Alchemy keeps a local Worker's output in the run's log records, by resource.
const workerLogs = beforeAll(
  Effect.forEach(
    ["Api", "Auth", "Onboarding", "ClientMaintenance"],
    (worker) => Effect.map(captureResourceLog(worker), (read) => ({ worker, read })),
    { concurrency: 1 },
  ),
);

const stack = beforeAll(deploy(stackWith(base)), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(stackWith(base))), { timeout: 120_000 });

const ownerDirectory = beforeAll(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return yield* fs.makeTempDirectory({ prefix: "r1t3-owner-" });
  }),
);

afterAll(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* ownerDirectory;

    yield* fs.remove(root, { recursive: true });
  }),
);

const printed: globalThis.Array<string> = [];

const keysGiven: globalThis.Array<string> = [];

const cliTransport = Effect.map(Layer.build(MaintenanceHttpClient), Context.get(HttpClient.HttpClient));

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
        log: (...parts: ReadonlyArray<unknown>) => stderr.push(Array.join(Array.map(parts, globalThis.String), " ")),
        error: (...parts: ReadonlyArray<unknown>) => stderr.push(Array.join(Array.map(parts, globalThis.String), " ")),
      }),
    ),
    Effect.provideService(Stdio.Stdio, stdio),
    Effect.provideService(HttpClient.HttpClient, transport(http)),
    Effect.exit,
  );

  const code = Exit.isSuccess(exit) ? 0 : exit.cause.pipe(Cause.squash, Runtime.getErrorExitCode);
  const run = { code, stdout: Array.join(stdout, ""), stderr: Array.join(stderr, "\n") };

  printed.push(run.stdout, run.stderr);

  return run;
});

const transportError = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description: "r1t3 answer dropped" }),
  });

const dropAnswerAfterCommit: Transport = (http) =>
  HttpClient.make((request) =>
    http.execute(request).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(() => request.pipe(transportError, Effect.fail)),
    ),
  );

const faultBodies: globalThis.Array<string> = [];

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const defectAfterCommit: Transport = (http) =>
  HttpClient.make((request) =>
    http.execute(request).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(() => {
        const message = `Error: decided for ${canaries.profile} <${canaries.email}>`;

        return encodeJson(RpcMessage.ResponseDefectEncoded({ name: "Error", message })).pipe(Effect.orDie);
      }),
      Effect.map((frame) => {
        const text = `${frame}\n`;

        faultBodies.push(text);

        return HttpClientResponse.fromWeb(request, new Response(text, { status: 200 }));
      }),
    ),
  );

/**
 * Effect's RPC server answers a request whose id is neither a string nor a number with a Defect frame before it
 * dispatches (repos/effect/packages/effect/src/rpc/RpcServer.ts:1043-1052).
 */
const defectBeforeCommit: Transport = (http) =>
  HttpClient.mapRequest(
    http,
    HttpClientRequest.bodyText(
      '{"_tag":"Request","id":true,"tag":"ResolveAccountResolution","payload":{},"headers":[]}\n',
      "application/x-ndjson",
    ),
  );

const hangAfterCommit: Transport = (http) =>
  HttpClient.make((request) =>
    http.execute(request).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(() => Effect.never),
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

  const protocol = yield* Layer.build(
    Domain.protocolHttp(`${gateway}/api/onboarding/client`).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie)),
    ),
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

type Receipt = { readonly stream: string; readonly version: number };

const stateOf = Effect.fnUntraced(function* (input: {
  readonly gateway: string;
  readonly userId: string;
  readonly atLeast?: Receipt | undefined;
}) {
  const client = yield* clientAs(input.gateway, input.userId);

  return yield* client.ClientProgress.get(
    UserId.make(input.userId),
    input.atLeast === undefined ? {} : { atLeast: input.atLeast },
  ).pipe(Effect.map(outcomeOf));
});

const settledState = (input: { readonly gateway: string; readonly userId: string; readonly until: string }) =>
  stateOf({ gateway: input.gateway, userId: input.userId }).pipe(
    Effect.repeat({ schedule: Schedule.spaced("250 millis"), until: (outcome) => outcome === input.until }),
    Effect.timeout("30 seconds"),
  );

const requireResolution = Effect.fnUntraced(function* (gateway: string, userId: string) {
  const client = yield* clientAs(gateway, userId);
  const target = UserId.make(userId);

  yield* client
    .SaveProfile({ userId: target, profile: { displayName: canaries.profile, countryCode: "MT" } })
    .pipe(untilReachable);
  yield* client.AcceptTerms({ userId: target });
  yield* client.Submit({ userId: target });

  return yield* settledState({ gateway, userId, until: "ResolutionRequired 1" });
});

const writesOf = (gateway: string, userId: string) =>
  HttpClient.get(`${gateway}/api/auth/account-writes`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))),
    Effect.map((writes) => Array.filter(writes, (written) => written === userId).length),
  );

const ownerFiles = Effect.fnUntraced(function* (input: {
  readonly name: string;
  readonly ingress: string;
  readonly credential: string;
  readonly root?: Effect.Effect<string, Config.ConfigError> | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parent = yield* input.root ?? ownerDirectory;
  const directory = path.join(parent, input.name);
  const at = (file: string) => path.join(directory, file);

  yield* fs.makeDirectory(directory, { recursive: true });
  const deployment = yield* encodeJson({ url: input.ingress, stage: "local_r1t3" });

  yield* fs.writeFileString(at("deployment.json"), deployment);
  yield* fs.writeFileString(at("credential"), `${input.credential}\n`, { mode: 0o600 });
  keysGiven.push(input.credential);

  const prepare = (options: {
    readonly userId: string;
    readonly action: "retry" | "abandon";
    readonly attempt: number;
    readonly request: string;
  }) =>
    runCli([
      "prepare",
      "--deployment",
      at("deployment.json"),
      "--target",
      options.userId,
      "--action",
      options.action,
      "--expected-attempt",
      `${options.attempt}`,
      "--request-file",
      options.request,
    ]);

  const sendArgs = (options: { readonly request: string; readonly receipt: string }) => [
    "send",
    "--deployment",
    at("deployment.json"),
    "--request-file",
    options.request,
    "--credential-file",
    at("credential"),
    "--receipt-file",
    options.receipt,
  ];

  const inspect = Effect.fnUntraced(function* (userId: string) {
    const target = yield* encodeJson({ target: userId });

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

const decodeJsonObject = Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject));

const decodeReceipt = Schema.decodeEffect(MaintenanceReceipt.pipe(Schema.toCodecJson, Schema.fromJsonString));

const readJson = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);

  return yield* decodeJsonObject(text);
});

const readReceipt = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);

  return yield* decodeReceipt(text);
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

const atLine = (stdout: string) => /^at: (.+)$/mu.exec(stdout)?.[1] ?? "";

const daysAfter = (iso: string, days: number) => DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(iso), { days }));

const clockLines = (openedAt: string) =>
  `opened at: ${openedAt}\nreview at: ${daysAfter(openedAt, 7)}\nexpires at: ${daysAfter(openedAt, 30)}\n`;

const decidedLine = (stdout: string) => /^decided at: (.+)$/mu.exec(stdout)?.[1] ?? "";

const unconfirmed = (reason: string) =>
  `Unconfirmed (${reason}): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.`;

const notApplied = (rejection: string) =>
  `Not applied: ${rejection}. The stage looked up this request id and holds no decision under it. The request was not resent. A later send of the same file is a first possible acceptance, not a replay.`;

const refusedAtEntry = (refusal: string) =>
  `Refused at entry: ${refusal}. The stage refused this send before it looked up this request; this send recorded nothing, and it says nothing about earlier sends of this file. If an earlier send was unconfirmed, it may have committed: restore access, then inspect or resend the same file unchanged.`;

test(
  "prepare, inspect and send a retry and an abandon through the real ingress, and save literal 0600 receipts",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const owner = yield* ownerFiles({ name: "happy", ingress, credential: Redacted.value(maintenanceKey) });

    const required = yield* Effect.all(
      [requireResolution(gateway, "u-cli-retry"), requireResolution(gateway, "u-cli-abandon")],
      { concurrency: 1 },
    );

    const inspectedBefore = yield* owner.inspect("u-cli-retry");

    const preparedRetry = yield* owner.prepare({
      userId: "u-cli-retry",
      action: "retry",
      attempt: 1,
      request: owner.at("retry.request.json"),
    });

    const preparedAbandon = yield* owner.prepare({
      userId: "u-cli-abandon",
      action: "abandon",
      attempt: 1,
      request: owner.at("abandon.request.json"),
    });

    const retried = yield* runCli(
      owner.sendArgs({ request: owner.at("retry.request.json"), receipt: owner.at("retry.receipt.json") }),
    );

    const abandoned = yield* runCli(
      owner.sendArgs({ request: owner.at("abandon.request.json"), receipt: owner.at("abandon.receipt.json") }),
    );

    const retryState = yield* settledState({ gateway, userId: "u-cli-retry", until: "ResolutionRequired 2" });
    const abandonState = yield* settledState({ gateway, userId: "u-cli-abandon", until: "Abandoned 1" });
    const inspectedAfter = yield* owner.inspect("u-cli-retry");
    const retryRequest = yield* readJson(owner.at("retry.request.json"));
    const abandonRequest = yield* readJson(owner.at("abandon.request.json"));
    const retryReceipt = yield* readJson(owner.at("retry.receipt.json"));
    const abandonReceipt = yield* readJson(owner.at("abandon.receipt.json"));

    const modes = yield* Effect.forEach(
      ["retry.request.json", "abandon.request.json", "retry.receipt.json", "abandon.receipt.json"],
      (file) => fileFacts(owner.at(file)),
      { concurrency: 1 },
    );

    const observedWrites = yield* writesOf(gateway, "u-cli-retry");

    expect({
      required,
      inspectedBefore,
      prepared: [preparedRetry.code, preparedAbandon.code],
      retried,
      abandoned,
      retryReceipt,
      abandonReceipt,
      states: [retryState, abandonState],
      writes: observedWrites,
      inspectedAfter,
      modes,
    }).toStrictEqual({
      required: ["ResolutionRequired 1", "ResolutionRequired 1"],
      inspectedBefore: {
        code: 0,
        stdout: `stage: local_r1t3\noutcome: ResolutionRequired\nattempt: 1\nreason: missing-user\nat: ${atLine(inspectedBefore.stdout)}\n${clockLines(atLine(inspectedBefore.stdout))}`,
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
        ...retryRequest,
        stream: "ClientOnboarding/u-cli-retry",
        streamVersion: 5,
        decision: {
          // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved receipt's decision; nothing is constructed from it.
          _tag: "Retried",
          requestId: retryRequest["requestId"],
          decidedAt: decidedLine(retried.stdout),
          nextAttempt: 2,
        },
      },
      abandonReceipt: {
        ...abandonRequest,
        stream: "ClientOnboarding/u-cli-abandon",
        streamVersion: 5,
        decision: {
          // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved receipt's decision; nothing is constructed from it.
          _tag: "Abandoned",
          requestId: abandonRequest["requestId"],
          decidedAt: decidedLine(abandoned.stdout),
          attempt: 1,
        },
      },
      states: ["ResolutionRequired 2", "Abandoned 1"],
      writes: 2,
      inspectedAfter: {
        code: 0,
        stdout: `stage: local_r1t3\noutcome: ResolutionRequired\nattempt: 2\nreason: missing-user\nat: ${atLine(inspectedAfter.stdout)}\n${clockLines(atLine(inspectedBefore.stdout))}`,
        stderr: "",
      },
      modes: [
        { exists: true, mode: "600" },
        { exists: true, mode: "600" },
        { exists: true, mode: "600" },
        { exists: true, mode: "600" },
      ],
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

const restartDirectory = Effect.gen(function* () {
  const root = yield* ownerDirectory;

  return yield* Config.String("CLIENT_MAINTENANCE_RESTART_DIR").pipe(Config.withDefault(root));
});

test(
  "restart phase 1: a retry is decided, and its request and receipt files are kept for a later runtime",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;

    const owner = yield* ownerFiles({
      name: "restart",
      ingress,
      credential: Redacted.value(maintenanceKey),
      root: restartDirectory,
    });

    yield* requireResolution(gateway, "u-cli-restart");

    const prepared = yield* owner.prepare({
      userId: "u-cli-restart",
      action: "retry",
      attempt: 1,
      request: owner.at("retry.request.json"),
    });

    const sent = yield* runCli(
      owner.sendArgs({ request: owner.at("retry.request.json"), receipt: owner.at("retry.receipt.json") }),
    );

    const state = yield* settledState({ gateway, userId: "u-cli-restart", until: "ResolutionRequired 2" });
    const receipt = yield* fileFacts(owner.at("retry.receipt.json"));

    expect({
      prepared: prepared.code,
      sent: [sent.code, String.split(sent.stdout, "\n")[0]],
      state,
      receipt,
    }).toStrictEqual({
      prepared: 0,
      sent: [0, "accepted: Retried"],
      state: "ResolutionRequired 2",
      receipt: { exists: true, mode: "600" },
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

test(
  "restart phase 2: the unchanged request file resent to a later runtime returns the identical receipt and records nothing",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const fs = yield* FileSystem.FileSystem;

    const owner = yield* ownerFiles({
      name: "restart",
      ingress,
      credential: Redacted.value(maintenanceKey),
      root: restartDirectory,
    });

    const request = yield* fs.readFileString(owner.at("retry.request.json"));
    const original = yield* fs.readFileString(owner.at("retry.receipt.json"));
    const stateBefore = yield* stateOf({ gateway, userId: "u-cli-restart" }).pipe(untilReachable);

    const inspected = yield* owner
      .inspect("u-cli-restart")
      .pipe(Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (run) => run.code === 0, times: 30 }));

    const writesBefore = yield* writesOf(gateway, "u-cli-restart");

    const resent = yield* runCli(
      owner.sendArgs({ request: owner.at("retry.request.json"), receipt: owner.at("retry.resent.receipt.json") }),
    );

    const replayed = yield* fs.readFileString(owner.at("retry.resent.receipt.json"));
    const requestAfter = yield* fs.readFileString(owner.at("retry.request.json"));
    const writesAfter = yield* writesOf(gateway, "u-cli-restart");
    const observedState = yield* stateOf({ gateway, userId: "u-cli-restart" });

    expect({
      stateBefore,
      inspected: [inspected.code, ...String.split(inspected.stdout, "\n").slice(0, 3)],
      resent: [resent.code, String.split(resent.stdout, "\n")[0]],
      replayedBytesEqualOriginal: replayed === original,
      requestUnchanged: requestAfter === request,
      stateAfter: observedState,
      writesUnchanged: writesAfter === writesBefore,
    }).toStrictEqual({
      stateBefore: "ResolutionRequired 2",
      inspected: [0, "stage: local_r1t3", "outcome: ResolutionRequired", "attempt: 2"],
      resent: [0, "accepted: Retried"],
      replayedBytesEqualOriginal: true,
      requestUnchanged: true,
      stateAfter: "ResolutionRequired 2",
      writesUnchanged: true,
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

test(
  "an answer lost after the commit is unconfirmed, and the unchanged resend gets the original receipt with no second decision",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const owner = yield* ownerFiles({ name: "lost", ingress, credential: Redacted.value(maintenanceKey) });

    yield* Effect.all(
      [requireResolution(gateway, "u-cli-lost-retry"), requireResolution(gateway, "u-cli-lost-abandon")],
      { concurrency: 1 },
    );

    yield* owner.prepare({
      userId: "u-cli-lost-retry",
      action: "retry",
      attempt: 1,
      request: owner.at("retry.request.json"),
    });

    yield* owner.prepare({
      userId: "u-cli-lost-abandon",
      action: "abandon",
      attempt: 1,
      request: owner.at("abandon.request.json"),
    });

    const retryArgs = owner.sendArgs({
      request: owner.at("retry.request.json"),
      receipt: owner.at("retry.receipt.json"),
    });

    const abandonArgs = owner.sendArgs({
      request: owner.at("abandon.request.json"),
      receipt: owner.at("abandon.receipt.json"),
    });

    const lostRetry = yield* runCli(retryArgs, dropAnswerAfterCommit);
    const lostAbandon = yield* runCli(abandonArgs, dropAnswerAfterCommit);

    const afterLoss = yield* Effect.all(
      [fileFacts(owner.at("retry.receipt.json")), fileFacts(owner.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const retryState = yield* settledState({ gateway, userId: "u-cli-lost-retry", until: "ResolutionRequired 2" });
    const abandonState = yield* settledState({ gateway, userId: "u-cli-lost-abandon", until: "Abandoned 1" });
    const writesBefore = yield* writesOf(gateway, "u-cli-lost-retry");
    const resentAt = yield* DateTime.now;
    const resentRetry = yield* runCli(retryArgs);
    const resentAbandon = yield* runCli(abandonArgs);
    const retryReceipt = yield* readReceipt(owner.at("retry.receipt.json"));
    const abandonReceipt = yield* readReceipt(owner.at("abandon.receipt.json"));
    const againRetry = yield* runCli(retryArgs);
    const againAbandon = yield* runCli(abandonArgs);
    const retryReceiptAgain = yield* readReceipt(owner.at("retry.receipt.json"));
    const abandonReceiptAgain = yield* readReceipt(owner.at("abandon.receipt.json"));

    const decidedBeforeResend = Array.map([retryReceipt, abandonReceipt], (receipt) =>
      DateTime.isLessThan(receipt.decision.decidedAt, resentAt),
    );

    const writesAfterResend = yield* writesOf(gateway, "u-cli-lost-retry");
    const finalRetryState = yield* stateOf({ gateway, userId: "u-cli-lost-retry" });
    const finalAbandonState = yield* stateOf({ gateway, userId: "u-cli-lost-abandon" });

    expect({
      lost: [
        [lostRetry.code, lostRetry.stderr],
        [lostAbandon.code, lostAbandon.stderr],
      ],
      afterLoss,
      states: [retryState, abandonState],
      writes: [writesBefore, writesAfterResend],
      resent: [resentRetry.code, resentAbandon.code, againRetry.code, againAbandon.code],
      versions: [retryReceipt.streamVersion, abandonReceipt.streamVersion],
      tags: [retryReceipt.decision._tag, abandonReceipt.decision._tag],
      identical: [retryReceiptAgain, abandonReceiptAgain],
      decidedBeforeResend,
      finalStates: [finalRetryState, finalAbandonState],
    }).toStrictEqual({
      lost: [
        [4, unconfirmed("transport")],
        [4, unconfirmed("transport")],
      ],
      afterLoss: [
        { exists: false, mode: null },
        { exists: false, mode: null },
      ],
      states: ["ResolutionRequired 2", "Abandoned 1"],
      writes: [2, 2],
      resent: [0, 0, 0, 0],
      versions: [5, 5],
      tags: ["Retried", "Abandoned"],
      identical: [retryReceipt, abandonReceipt],
      decidedBeforeResend: [true, true],
      finalStates: ["ResolutionRequired 2", "Abandoned 1"],
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

test(
  "the same request id with another action or attempt is a conflict, and records nothing",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const fs = yield* FileSystem.FileSystem;
    const owner = yield* ownerFiles({ name: "happy", ingress, credential: Redacted.value(maintenanceKey) });
    const original = yield* fs.readFileString(owner.at("retry.request.json"));
    const asAbandon = Function.pipe(original, String.replace('"action":"retry"', '"action":"abandon"'));
    const asAttempt2 = Function.pipe(original, String.replace('"expectedAttempt":1', '"expectedAttempt":2'));

    yield* fs.writeFileString(owner.at("conflict-action.request.json"), asAbandon, { mode: 0o600 });
    yield* fs.writeFileString(owner.at("conflict-attempt.request.json"), asAttempt2, { mode: 0o600 });

    const byAction = yield* runCli(
      owner.sendArgs({
        request: owner.at("conflict-action.request.json"),
        receipt: owner.at("conflict-action.receipt.json"),
      }),
    );

    const byAttempt = yield* runCli(
      owner.sendArgs({
        request: owner.at("conflict-attempt.request.json"),
        receipt: owner.at("conflict-attempt.receipt.json"),
      }),
    );

    // beta.88 refuses another input under a sent command id before any decision, so the answer names only the id
    // (`CommandIdReused`, @alchemy.run/domain/src/Command.ts:89-96).
    const sentRequest = yield* readJson(owner.at("retry.request.json"));
    const sentCommandId = sentRequest["commandId"];
    const conflict = `Conflict: command id ${Predicate.isString(sentCommandId) ? sentCommandId : "missing"} was sent before with another decision. Nothing new was recorded.`;

    const conflictActionFacts = yield* fileFacts(owner.at("conflict-action.receipt.json"));
    const conflictAttemptFacts = yield* fileFacts(owner.at("conflict-attempt.receipt.json"));
    const observedRetryState = yield* stateOf({ gateway, userId: "u-cli-retry" });
    const observedRetryWrites = yield* writesOf(gateway, "u-cli-retry");

    expect({
      edited: [asAbandon !== original, asAttempt2 !== original],
      byAction: [byAction.code, byAction.stdout, byAction.stderr],
      byAttempt: [byAttempt.code, byAttempt.stdout, byAttempt.stderr],
      receipts: [conflictActionFacts, conflictAttemptFacts],
      state: observedRetryState,
      writes: observedRetryWrites,
    }).toStrictEqual({
      edited: [true, true],
      byAction: [3, "", conflict],
      byAttempt: [3, "", conflict],
      receipts: [
        { exists: false, mode: null },
        { exists: false, mode: null },
      ],
      state: "ResolutionRequired 2",
      writes: 2,
    });
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

test(
  "a Defect frame, a deadline and a transport failure are unconfirmed and print nothing they carry; a resend reconciles a committed one",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const key = Redacted.value(maintenanceKey);
    const owner = yield* ownerFiles({ name: "unconfirmed", ingress, credential: key });
    const closed = yield* ownerFiles({ name: "closed", ingress: "http://localhost:9", credential: key });

    yield* Effect.all(
      [
        requireResolution(gateway, "u-cli-defect-pre"),
        requireResolution(gateway, "u-cli-defect-post"),
        requireResolution(gateway, "u-cli-deadline"),
      ],
      { concurrency: 1 },
    );

    yield* owner.prepare({
      userId: "u-cli-defect-pre",
      action: "abandon",
      attempt: 1,
      request: owner.at("pre.request.json"),
    });

    yield* owner.prepare({
      userId: "u-cli-defect-post",
      action: "abandon",
      attempt: 1,
      request: owner.at("post.request.json"),
    });

    yield* owner.prepare({
      userId: "u-cli-deadline",
      action: "abandon",
      attempt: 1,
      request: owner.at("deadline.request.json"),
    });

    yield* closed.prepare({
      userId: "u-cli-deadline",
      action: "abandon",
      attempt: 1,
      request: closed.at("closed.request.json"),
    });

    const preArgs = owner.sendArgs({ request: owner.at("pre.request.json"), receipt: owner.at("pre.receipt.json") });
    const postArgs = owner.sendArgs({ request: owner.at("post.request.json"), receipt: owner.at("post.receipt.json") });
    const pre = yield* runCli(preArgs, defectBeforeCommit);
    const preState = yield* stateOf({ gateway, userId: "u-cli-defect-pre" });
    const post = yield* runCli(postArgs, defectAfterCommit);
    const postState = yield* settledState({ gateway, userId: "u-cli-defect-post", until: "Abandoned 1" });
    const http = yield* cliTransport;

    const deadline = yield* send({
      deploymentFile: owner.at("deployment.json"),
      requestFile: owner.at("deadline.request.json"),
      credentialFile: owner.at("credential"),
      receiptFile: owner.at("deadline.receipt.json"),
      deadline: Duration.seconds(3),
    }).pipe(Effect.provideService(HttpClient.HttpClient, hangAfterCommit(http)), Effect.flip);

    printed.push(deadline.message);

    const deadlineState = yield* settledState({ gateway, userId: "u-cli-deadline", until: "Abandoned 1" });

    const transport = yield* runCli(
      closed.sendArgs({ request: closed.at("closed.request.json"), receipt: closed.at("closed.receipt.json") }),
    );

    const receiptsAfterFaults = yield* Effect.all(
      [
        fileFacts(owner.at("pre.receipt.json")),
        fileFacts(owner.at("post.receipt.json")),
        fileFacts(owner.at("deadline.receipt.json")),
        fileFacts(closed.at("closed.receipt.json")),
      ],
      { concurrency: 1 },
    );

    const resentPre = yield* runCli(preArgs);
    const resentPost = yield* runCli(postArgs);

    const resentDeadline = yield* runCli(
      owner.sendArgs({ request: owner.at("deadline.request.json"), receipt: owner.at("deadline.receipt.json") }),
    );

    const outputs = Array.flatMap([pre, post, transport], (run) => [run.stdout, run.stderr]);

    const leaked = Array.filter([canaries.profile, canaries.email, key], (canary) =>
      Array.some([...outputs, deadline.message], (text) => Function.pipe(text, String.includes(canary))),
    );

    expect({
      pre: [pre.code, pre.stderr, preState],
      post: [post.code, post.stderr, postState],
      deadline: [deadline._tag, deadline.message, deadlineState],
      transport: [transport.code, transport.stderr],
      receiptsAfterFaults,
      faultCarriedCanaries: Array.some(
        faultBodies,
        (body) =>
          Function.pipe(body, String.includes(canaries.profile)) &&
          Function.pipe(body, String.includes(canaries.email)),
      ),
      leaked,
      resent: [resentPre.code, resentPost.code, resentDeadline.code],
      resentTags: Array.map(
        [resentPre.stdout, resentPost.stdout, resentDeadline.stdout],
        (stdout) => String.split(stdout, "\n")[0],
      ),
    }).toStrictEqual({
      pre: [4, unconfirmed("defect"), "ResolutionRequired 1"],
      post: [4, unconfirmed("defect"), "Abandoned 1"],
      deadline: ["MaintenanceUnconfirmed", unconfirmed("deadline"), "Abandoned 1"],
      transport: [4, unconfirmed("transport")],
      receiptsAfterFaults: [
        { exists: false, mode: null },
        { exists: false, mode: null },
        { exists: false, mode: null },
        { exists: false, mode: null },
      ],
      faultCarriedCanaries: true,
      leaked: [],
      resent: [0, 0, 0],
      resentTags: ["accepted: Abandoned", "accepted: Abandoned", "accepted: Abandoned"],
    });
  }).pipe(Effect.scoped),
  { timeout: 180_000 },
);

test(
  "a stale attempt and a missing target are not applied, a wrong key is refused at the entry, a missing key is refused before sending, and none records anything",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const owner = yield* ownerFiles({ name: "refusals", ingress, credential: Redacted.value(maintenanceKey) });
    const wrong = yield* ownerFiles({ name: "wrong-key", ingress, credential: canaries.wrongKey });
    const noKey = yield* ownerFiles({ name: "no-key", ingress, credential: "" });

    yield* requireResolution(gateway, "u-cli-later");

    yield* owner.prepare({
      userId: "u-cli-retry",
      action: "retry",
      attempt: 1,
      request: owner.at("stale.request.json"),
    });

    yield* owner.prepare({
      userId: "u-cli-never",
      action: "retry",
      attempt: 1,
      request: owner.at("missing.request.json"),
    });

    yield* owner.prepare({
      userId: "u-cli-later",
      action: "retry",
      attempt: 1,
      request: owner.at("later.request.json"),
    });

    const stale = yield* runCli(
      owner.sendArgs({ request: owner.at("stale.request.json"), receipt: owner.at("stale.receipt.json") }),
    );

    const missing = yield* runCli(
      owner.sendArgs({ request: owner.at("missing.request.json"), receipt: owner.at("missing.receipt.json") }),
    );

    const wrongKey = yield* runCli(
      wrong.sendArgs({ request: owner.at("later.request.json"), receipt: owner.at("later.receipt.json") }),
    );

    const noKeySent = yield* runCli(
      noKey.sendArgs({ request: owner.at("later.request.json"), receipt: owner.at("later.receipt.json") }),
    );

    const never = yield* owner.inspect("u-cli-never");

    const observedReceipts = yield* Effect.all(
      [
        fileFacts(owner.at("stale.receipt.json")),
        fileFacts(owner.at("missing.receipt.json")),
        fileFacts(owner.at("later.receipt.json")),
      ],
      { concurrency: 1 },
    );

    const retryState = yield* stateOf({ gateway, userId: "u-cli-retry" });
    const laterState = yield* stateOf({ gateway, userId: "u-cli-later" });
    const retryWrites = yield* writesOf(gateway, "u-cli-retry");
    const laterWrites = yield* writesOf(gateway, "u-cli-later");

    expect({
      stale: [stale.code, stale.stderr],
      missing: [missing.code, missing.stderr],
      wrongKey: [wrongKey.code, wrongKey.stderr],
      noKey: [noKeySent.code, noKeySent.stderr],
      receipts: observedReceipts,
      states: [retryState, laterState],
      never: never.stdout,
      writes: [retryWrites, laterWrites],
    }).toStrictEqual({
      stale: [2, notApplied("MaintenanceNotApplicable")],
      missing: [2, notApplied("MaintenanceTargetMissing")],
      wrongKey: [5, refusedAtEntry("MaintenanceUnauthorized")],
      noKey: [1, `Nothing was sent: the credential file ${noKey.at("credential")} was refused (malformed).`],
      receipts: [
        { exists: false, mode: null },
        { exists: false, mode: null },
        { exists: false, mode: null },
      ],
      states: ["ResolutionRequired 2", "ResolutionRequired 1"],
      never: "stage: local_r1t3\noutcome: NotStarted\n",
      writes: [2, 1],
    });
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

const workerdPids = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory("/proc");
  const pids = Array.filter(entries, (entry) => /^\d+$/u.test(entry));

  const named = yield* Effect.forEach(
    pids,
    (pid) =>
      fs.readFileString(`/proc/${pid}/comm`).pipe(
        Effect.map((comm) => (String.trim(comm) === "workerd" ? [pid] : [])),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: 1 },
  );

  return Array.flatten(named);
});

test(
  "writers off and an expired key are refused at the entry, also for a committed request, a confirmed deletion is admitted with writers off after its preview, a rotated key refuses the old one, and the replaced runtime returns the original receipts",
  Effect.gen(function* () {
    const { gateway, ingress, maintenanceKey } = yield* stack;
    const fs = yield* FileSystem.FileSystem;
    const oldKey = Redacted.value(maintenanceKey);
    const owner = yield* ownerFiles({ name: "refusals", ingress, credential: oldKey });
    const happy = yield* ownerFiles({ name: "happy", ingress, credential: oldKey });

    const laterArgs = owner.sendArgs({
      request: owner.at("later.request.json"),
      receipt: owner.at("later.receipt.json"),
    });

    const probeArgs = owner.sendArgs({
      request: owner.at("missing.request.json"),
      receipt: owner.at("probe.receipt.json"),
    });

    const pidsBefore = yield* workerdPids;

    const servedWhen = (args: ReadonlyArray<string>, refusal: string) =>
      runCli(args).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("500 millis"),
          until: (run) => Function.pipe(run.stderr, String.includes(refusal)),
          times: 60,
        }),
      );

    yield* deploy(stackWith({ record: false, capability: "current" }));
    const writersOffProbe = yield* servedWhen(probeArgs, "MaintenanceDisabled");
    const writersOff = yield* runCli(laterArgs);

    const deleteArgs = (target: string, ...confirmation: ReadonlyArray<string>) => [
      "delete",
      target,
      "--deployment",
      owner.at("deployment.json"),
      "--request-file",
      owner.at(`${target}.delete.request.json`),
      "--credential-file",
      owner.at("credential"),
      "--receipt-file",
      owner.at(`${target}.delete.receipt.json`),
      ...confirmation,
    ];

    const deleting = yield* clientAs(gateway, "u-cli-delete");
    const started = yield* deleting.StartOnboarding({ userId: UserId.make("u-cli-delete") }).pipe(untilReachable);
    const previewedWhileOff = yield* runCli(deleteArgs("u-cli-delete"));
    const stateAfterPreview = yield* stateOf({ gateway, userId: "u-cli-delete", atLeast: started });

    const deletedWhileOff = yield* runCli(
      deleteArgs("u-cli-delete", "--confirm", "u-cli-delete", "--stage", "local_r1t3"),
    );

    const deletedState = yield* settledState({ gateway, userId: "u-cli-delete", until: "Deleted" });

    const nothingToDelete = yield* runCli(
      deleteArgs("u-cli-nobody", "--confirm", "u-cli-nobody", "--stage", "local_r1t3"),
    );

    yield* deploy(stackWith({ record: true, capability: "expired" }));
    const expiredProbe = yield* servedWhen(probeArgs, "MaintenanceUnauthorized");
    const expired = yield* runCli(laterArgs);

    const expiredCommitted = yield* runCli(
      owner.sendArgs({
        request: happy.at("retry.request.json"),
        receipt: owner.at("expired-committed.receipt.json"),
      }),
    );

    const stateWhileRefused = yield* stateOf({ gateway, userId: "u-cli-later" });
    const rotated = yield* deploy(stackWith({ record: true, capability: "rotated" }));
    const newKey = Redacted.value(rotated.maintenanceKey);
    const pidsAfter = yield* workerdPids;
    const renewed = yield* ownerFiles({ name: "renewed", ingress: rotated.ingress, credential: newKey });

    const rotatedProbe = yield* servedWhen(
      renewed.sendArgs({ request: owner.at("missing.request.json"), receipt: renewed.at("probe.receipt.json") }),
      "MaintenanceTargetMissing",
    );

    const oldKeyRefused = yield* runCli(laterArgs);

    const replayRetry = yield* runCli(
      renewed.sendArgs({ request: happy.at("retry.request.json"), receipt: renewed.at("retry.receipt.json") }),
    );

    const replayAbandon = yield* runCli(
      renewed.sendArgs({ request: happy.at("abandon.request.json"), receipt: renewed.at("abandon.receipt.json") }),
    );

    const firstAcceptance = yield* runCli(
      renewed.sendArgs({ request: owner.at("later.request.json"), receipt: renewed.at("later.receipt.json") }),
    );

    const original = yield* Effect.all(
      [fs.readFileString(happy.at("retry.receipt.json")), fs.readFileString(happy.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const replayed = yield* Effect.all(
      [fs.readFileString(renewed.at("retry.receipt.json")), fs.readFileString(renewed.at("abandon.receipt.json"))],
      { concurrency: 1 },
    );

    const renewedRetryState = yield* stateOf({ gateway, userId: "u-cli-retry" });
    const renewedAbandonState = yield* stateOf({ gateway, userId: "u-cli-abandon" });
    const settledLaterState = yield* settledState({ gateway, userId: "u-cli-later", until: "ResolutionRequired 2" });
    const renewedRetryWrites = yield* writesOf(gateway, "u-cli-retry");
    const renewedLaterWrites = yield* writesOf(gateway, "u-cli-later");

    expect({
      keysDiffer: newKey !== oldKey,
      probes: [writersOffProbe.code, expiredProbe.code, rotatedProbe.code],
      writersOff: [writersOff.code, writersOff.stderr],
      previewedWhileOff: [previewedWhileOff.code, previewedWhileOff.stdout, previewedWhileOff.stderr],
      stateAfterPreview,
      deletedWhileOff: [deletedWhileOff.code, ...String.split(deletedWhileOff.stdout, "\n").slice(0, 6)],
      deletedState,
      nothingToDelete: [
        nothingToDelete.code,
        String.split(nothingToDelete.stdout, "\n").slice(3, 5),
        nothingToDelete.stderr,
      ],
      expired: [expired.code, expired.stderr],
      expiredCommitted: [expiredCommitted.code, expiredCommitted.stderr],
      stateWhileRefused,
      oldKeyRefused: [oldKeyRefused.code, oldKeyRefused.stderr],
      replays: [replayRetry.code, replayAbandon.code],
      replayedBytesEqualOriginal: replayed[0] === original[0] && replayed[1] === original[1],
      runtimeReplaced: Array.some(pidsBefore, (pid) => !pidsAfter.includes(pid)),
      firstAcceptance: [firstAcceptance.code, String.split(firstAcceptance.stdout, "\n")[0]],
      states: [renewedRetryState, renewedAbandonState, settledLaterState],
      writes: [renewedRetryWrites, renewedLaterWrites],
    }).toStrictEqual({
      keysDiffer: true,
      probes: [5, 5, 2],
      writersOff: [5, refusedAtEntry("MaintenanceDisabled")],
      previewedWhileOff: [
        1,
        `stage: local_r1t3\ningress: ${new URL(ingress).host}\ntarget: u-cli-delete\naccount: missing\nstate: NotFinishing\n`,
        "Nothing was sent. Check the lines above, then run the same command with --confirm <user id> --stage <stage> to delete this account.",
      ],
      stateAfterPreview: "NeedsProfile",
      deletedWhileOff: [
        0,
        "stage: local_r1t3",
        `ingress: ${new URL(ingress).host}`,
        "target: u-cli-delete",
        "account: missing",
        "state: NotFinishing",
        "accepted: deletion recorded",
      ],
      deletedState: "Deleted",
      nothingToDelete: [
        1,
        ["account: missing", "state: NotStarted"],
        "Nothing was sent: nothing to delete. No auth user holds this target, and no workflow is left to erase.",
      ],
      expired: [5, refusedAtEntry("MaintenanceUnauthorized")],
      expiredCommitted: [5, refusedAtEntry("MaintenanceUnauthorized")],
      stateWhileRefused: "ResolutionRequired 1",
      oldKeyRefused: [5, refusedAtEntry("MaintenanceUnauthorized")],
      replays: [0, 0],
      replayedBytesEqualOriginal: true,
      runtimeReplaced: true,
      firstAcceptance: [0, "accepted: Retried"],
      states: ["ResolutionRequired 2", "Abandoned 1", "ResolutionRequired 2"],
      writes: [2, 2],
    });

    yield* Effect.logInfo("r1t3 workerd pids").pipe(
      Effect.annotateLogs({ before: Array.join(pidsBefore, ","), after: Array.join(pidsAfter, ",") }),
    );
  }).pipe(Effect.scoped),
  { timeout: 300_000 },
);

// A capture keeps its last 5,000 records and drops older ones (`RESOURCE_LOG_LIMIT`,
// `@alchemy.run/test/src/Core.ts:433`, `:455`). A record may span several lines, so a capture with this many lines
// may have dropped some, and the scan fails rather than read a narrowed log.
const CAPTURE_LIMIT = 5_000;

const workerdLogs = Effect.gen(function* () {
  const captures = yield* workerLogs;

  return yield* Effect.forEach(
    captures,
    (capture) => Effect.map(capture.read, (text) => ({ worker: capture.worker, text })),
    { concurrency: 1 },
  );
});

test(
  "no CLI output, request or receipt file holds the key, the profile or the email, which the credential, state and fault held",
  Effect.gen(function* () {
    const { gateway, maintenanceKey } = yield* stack;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* ownerDirectory;
    const directories = yield* fs.readDirectory(root);

    const listings = yield* Effect.forEach(
      directories,
      (directory) =>
        Effect.map(fs.readDirectory(path.join(root, directory)), (names) =>
          Array.map(names, (name) => path.join(root, directory, name)),
        ),
      { concurrency: 1 },
    );

    const files = Array.flatten(listings);

    const ownerTexts = yield* Effect.forEach(
      Array.filter(
        files,
        (file) =>
          Function.pipe(file, String.endsWith(".request.json")) ||
          Function.pipe(file, String.endsWith(".receipt.json")),
      ),
      (file) => fs.readFileString(file),
      { concurrency: 1 },
    );

    const credentials = yield* Effect.forEach(
      Array.filter(files, (file) => Function.pipe(file, String.endsWith("credential"))),
      (file) => fs.readFileString(file),
      { concurrency: 1 },
    );

    const client = yield* clientAs(gateway, "u-cli-retry");
    const stored = yield* client.ClientProgress.get(UserId.make("u-cli-retry"));
    const storedText = yield* encodeJson(stored);

    const keys = Function.pipe(
      [Redacted.value(maintenanceKey), ...keysGiven],
      Array.filter((key) => key !== ""),
      Array.dedupe,
    );

    const hitsAmong = (canaryList: ReadonlyArray<string>) => (texts: ReadonlyArray<string>) =>
      Array.filter(canaryList, (canary) => Array.some(texts, (text) => Function.pipe(text, String.includes(canary))));

    const hits = hitsAmong([...keys, canaries.profile, canaries.email]);

    const logs = yield* workerdLogs;
    const logTexts = Array.map(logs, (entry) => entry.text);

    const logsHolding = (marker: string) =>
      Array.filter(logs, (entry) => Function.pipe(entry.text, String.includes(marker))).length;

    yield* Effect.logInfo("r1t3 workerd logs scanned").pipe(
      Effect.annotateLogs({
        files: Function.pipe(
          logs,
          Array.map((entry) => `${entry.worker} ${String.split(entry.text, "\n").length} lines`),
          Array.join(", "),
        ),
      }),
    );

    expect({
      scanned: [printed.length > 20, ownerTexts.length > 10],
      printedHits: hits(printed),
      fileHits: hits(ownerTexts),
      controls: {
        credentialHoldsKeys: Array.every(keys, (key) => hits(credentials).includes(key)),
        keysScanned: keys.length,
        stateHoldsProfile: Function.pipe(storedText, String.includes(canaries.profile)),
        faultHeldEmail: hits(faultBodies),
      },
      workerdLogs: {
        atCaptureLimit: Function.pipe(
          logs,
          Array.filter((entry) => String.split(entry.text, "\n").length >= CAPTURE_LIMIT),
          Array.map((entry) => entry.worker),
        ),
        keyOrProfileHits: Function.pipe(logTexts, hitsAmong([...keys, canaries.profile])),
        bearer: Array.some(logTexts, (text) => /bearer/iu.test(text)),
        ownerAdmitted: logsHolding("credentialId: r1t3-owner\n") > 0,
        rotatedOwnerAdmitted: logsHolding("credentialId: r1t3-owner-2") > 0,
        ingressAnswered: logsHolding("Client maintenance ingress answered") > 0,
      },
    }).toStrictEqual({
      scanned: [true, true],
      printedHits: [],
      fileHits: [],
      controls: {
        credentialHoldsKeys: true,
        keysScanned: 3,
        stateHoldsProfile: true,
        faultHeldEmail: [canaries.profile, canaries.email],
      },
      workerdLogs: {
        atCaptureLimit: [],
        keyOrProfileHits: [],
        bearer: false,
        ownerAdmitted: true,
        rotatedOwnerAdmitted: true,
        ingressAnswered: true,
      },
    });
  }).pipe(Effect.scoped),
  { timeout: 60_000 },
);
