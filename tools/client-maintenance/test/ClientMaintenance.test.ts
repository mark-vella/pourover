import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Command from "effect/cli/Command";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.make takes Node's createServer as its server factory, and every NodeHttpServer layer is built on it.
import { createServer } from "node:http";

import * as Domain from "@alchemy.run/domain";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { AccountResolutionDisabled } from "@pourover/onboarding/Client/AccountResolutionDisabled.rejection";
import {
  AccountResolutionRequestId,
  AccountWriteAttempt,
  AccountWriteOutcome,
} from "@pourover/onboarding/Client/AccountWriteOutcome";
import { DeletionOutcome } from "@pourover/onboarding/Client/DeleteClientAccount.command";
import { MaintenanceCommandIdRefused } from "@pourover/onboarding/Client/MaintenanceCommandId.middleware";
import { MaintenanceDeletionRefused } from "@pourover/onboarding/Client/MaintenanceDeletionRefused.rejection";
import { MaintenanceNotApplicable } from "@pourover/onboarding/Client/MaintenanceNotApplicable.rejection";
import { MaintenanceTargetMissing } from "@pourover/onboarding/Client/MaintenanceTargetMissing.rejection";
import { MaintenanceDecision } from "@pourover/onboarding/Client/ResolveAccountResolution.command";
import {
  CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH,
  DeletionPreviewRequest,
  DeletionTarget,
} from "@pourover/onboarding/ClientMaintenanceDeletionPreview";
import { CaseDiagnostic } from "@pourover/onboarding/ClientMaintenanceInspection";

import * as ClientMaintenance from "../src/ClientMaintenance.ts";

const credential = String.repeat("k", 64);

const requestId = "0b0b0b0b-1111-4222-8333-444444444444";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

type RequestFileOverrides = { readonly stage?: string | undefined; readonly commandId?: string | undefined };

const requestFileFields = (overrides: RequestFileOverrides = {}) => ({
  version: 1,
  stage: "local_test",
  target: "u-sam",
  action: "retry",
  expectedAttempt: 1,
  requestId,
  commandId: `maintenance:v1:${requestId}:request`,
  ...overrides,
});

const requestFileText = (overrides: RequestFileOverrides = {}) => encodeJson(requestFileFields(overrides));

// The request file `prepare` writes, decoded with every key it must hold and no other.
const decodePreparedRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Finite,
      stage: Schema.String,
      target: Schema.String,
      action: Schema.String,
      expectedAttempt: Schema.Finite,
      requestId: Schema.String,
      commandId: Schema.String,
    }),
  ),
  { onExcessProperty: "error" },
);

// The request file `delete` writes, decoded with every key it must hold and no other.
const decodeDeletionRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Finite,
      stage: Schema.String,
      target: Schema.String,
      operation: Schema.String,
      requestId: Schema.String,
      commandId: Schema.String,
    }),
  ),
  { onExcessProperty: "error" },
);

const decodeRequestTarget = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ target: Schema.Unknown })),
);

const decodeRequestCommandId = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ commandId: Schema.String })),
);

// A sent RPC line's tag and payload, each absent when the line has none.
const decodeSentLine = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      tag: Schema.Unknown.pipe(Schema.optionalKey),
      payload: Schema.Unknown.pipe(Schema.optionalKey),
    }),
  ),
);

const decodeSentCommandId = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ payload: Schema.Struct({ commandId: Schema.String }) })),
);

const decodeSentTarget = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ payload: Schema.Struct({ input: Schema.Struct({ userId: Schema.Unknown }) }) }),
  ),
);

type Answer = {
  readonly status: number;
  readonly text: string;
  readonly contentType?: string | undefined;
  readonly location?: string | undefined;
};

type Received = { readonly url: string; readonly authorization: string | undefined; readonly body: string };

const RequestId = Schema.Union([Schema.String, Schema.Finite]);

const decodeRequestLine = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ id: RequestId })));

const decodeRequestId = (body: string) => decodeRequestLine(String.trim(body)).pipe(Effect.map((line) => line.id));

const Commits = Schema.Array(Schema.Struct({ stream: Schema.String, version: Schema.Int }));

const Resolved = Schema.Struct({
  reply: Schema.Struct({ decision: MaintenanceDecision }),
  stream: Schema.String,
  version: Schema.Int,
  commits: Commits,
});

const Rejection = Schema.Union([
  AccountResolutionDisabled,
  MaintenanceTargetMissing,
  MaintenanceNotApplicable,
  MaintenanceCommandIdRefused,
  Domain.CommandIdReused,
]);

const ExitFrame = Schema.TaggedStruct("Exit", {
  requestId: RequestId,
  exit: Schema.Exit(Resolved, Rejection, Schema.Defect()),
});

const encodeExitFrame = Schema.encodeEffect(ExitFrame.pipe(Schema.toCodecJson, Schema.fromJsonString));

const encodeDiagnostic = Schema.encodeEffect(CaseDiagnostic.pipe(Schema.toCodecJson, Schema.fromJsonString));

// A fixture that fails to decode the request line or encode its frame dies, so the server answers 500.
const answering =
  (exit: Exit.Exit<typeof Resolved.Type, typeof Rejection.Type>) =>
  (body: string): Effect.Effect<Answer> =>
    Effect.gen(function* () {
      const id = yield* decodeRequestId(body);
      const frame = yield* encodeExitFrame(ExitFrame.make({ requestId: id, exit }));

      return { status: 200, text: `${frame}\n` };
    }).pipe(Effect.orDie);

const decisionId = AccountResolutionRequestId.make(requestId);

const retried = MaintenanceDecision.cases.Retried.make({
  requestId: decisionId,
  decidedAt: DateTime.makeUnsafe("2026-11-03T10:00:00.000Z"),
  nextAttempt: AccountWriteAttempt.make(2),
});

const abandoned = MaintenanceDecision.cases.Abandoned.make({
  requestId: decisionId,
  decidedAt: DateTime.makeUnsafe("2026-11-03T09:00:00.000Z"),
  attempt: AccountWriteAttempt.make(1),
});

const accepted = (decision: typeof MaintenanceDecision.Type = retried, stream = "ClientOnboarding/u-sam") =>
  answering(Exit.succeed({ reply: { decision }, stream, version: 5, commits: [{ stream, version: 5 }] }));

const rejected = (rejection: typeof Rejection.Type) => answering(Exit.fail(rejection));

const refusalBody = (status: number, tag: string) => () => ({
  status,
  text: `{"_tag":"${tag}"}`,
  contentType: "application/json",
});

const unconfirmed = (reason: string) =>
  `Unconfirmed (${reason}): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.`;

const refusedAtEntry = (refusal: string) =>
  `Refused at entry: ${refusal}. The stage refused this send before it looked up this request; this send recorded nothing, and it says nothing about earlier sends of this file. If an earlier send was unconfirmed, it may have committed: restore access, then inspect or resend the same file unchanged.`;

const notApplied = (rejection: string) =>
  `Not applied: ${rejection}. The stage looked up this request id and holds no decision under it. The request was not resent. A later send of the same file is a first possible acceptance, not a replay.`;

const canaries = { profile: "PROFILE-CANARY-7731", email: "canary-7731@example.invalid" };

// An answer is the reply itself, or an Effect that builds it from the request body.
type Answering = (body: string) => Answer | Effect.Effect<Answer>;

const answerFor = (answer: Answering, body: string): Effect.Effect<Answer> => {
  const produced = answer(body);

  return Effect.isEffect(produced) ? produced : Effect.succeed(produced);
};

const receiver = Effect.fnUntraced(function* (answers: ReadonlyArray<Answering>) {
  const received = yield* Ref.make<ReadonlyArray<Received>>([]);
  const server = yield* NodeHttpServer.make(createServer, { port: 0, host: "127.0.0.1" });

  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.text;

      const before = yield* Ref.getAndUpdate(received, (previous) => [
        ...previous,
        { url: request.url, authorization: request.headers["authorization"], body },
      ]);

      const answer = answers[Math.min(before.length, answers.length - 1)] ?? accepted();
      const { status, text, contentType = "application/x-ndjson", location } = yield* answerFor(answer, body);

      return HttpServerResponse.text(text, {
        status,
        contentType,
        headers: location === undefined ? {} : { location },
      });
    }),
  );

  return { origin: HttpServer.formatAddress(server.address), received: Ref.get(received) };
});

const runCli = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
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

  const exit = yield* Function.pipe(
    args,
    Command.runWith(ClientMaintenance.clientMaintenanceCommand, { version: "0.0.0" }),
    Effect.updateService(Console.Console, (current) =>
      Object.assign(Object.create(current), {
        log: (...parts: ReadonlyArray<unknown>) => stderr.push(Array.join(Array.map(parts, globalThis.String), " ")),
        error: (...parts: ReadonlyArray<unknown>) => stderr.push(Array.join(Array.map(parts, globalThis.String), " ")),
      }),
    ),
    Effect.provideService(Stdio.Stdio, stdio),
    Effect.exit,
  );

  const code = Exit.isSuccess(exit) ? 0 : exit.cause.pipe(Cause.squash, Runtime.getErrorExitCode);

  return { code, stdout: Array.join(stdout, ""), stderr: Array.join(stderr, "\n") };
});

const files = Effect.fnUntraced(function* (origin: string, request?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const at = (name: string) => path.join(root, name);
  const requestText = yield* request === undefined ? requestFileText() : Effect.succeed(request);
  const deployment = yield* encodeJson({ url: origin, stage: "local_test" });
  const target = yield* encodeJson({ target: "u-sam" });

  yield* fs.writeFileString(at("deployment.json"), deployment);
  yield* fs.writeFileString(at("request.json"), requestText, { mode: 0o600 });
  yield* fs.writeFileString(at("credential"), `${credential}\n`, { mode: 0o600 });
  yield* fs.writeFileString(at("target.json"), target);

  const sendArgs = [
    "send",
    "--deployment",
    at("deployment.json"),
    "--request-file",
    at("request.json"),
    "--credential-file",
    at("credential"),
    "--receipt-file",
    at("receipt.json"),
  ];

  return { at, sendArgs };
});

const modeOf = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.stat(path).pipe(Effect.map((info) => (info.mode & 0o777).toString(8)));
});

const exists = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.exists(path);
});

const textOf = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) => stream.pipe(Stream.decodeText(), Stream.mkString);

const runProcess = Effect.fnUntraced(function* (args: ReadonlyArray<string>, interruptAfter?: Effect.Effect<void>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const main = yield* path.fromFileUrl(new URL("../src/main.ts", import.meta.url));

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make("node", [main, ...args]));

      const output = yield* Effect.forkChild(
        Effect.all([textOf(handle.stdout), textOf(handle.stderr)], { concurrency: 1 }),
      );

      if (interruptAfter !== undefined) {
        yield* interruptAfter;
        yield* handle.kill({ killSignal: "SIGINT" });
      }

      const code = yield* handle.exitCode;
      const [stdout, stderr] = yield* Fiber.join(output);

      return { code, stdout, stderr };
    }),
  );
});

describe("the client-maintenance CLI", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerSecureRandom, ClientMaintenance.MaintenanceHttpClient), {
    excludeTestServices: true,
  })((cli) => {
    cli.effect(
      "prepare mints one lowercase v4 id, writes it mode 0600 with its command id, refuses to overwrite, and sends nothing",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { origin, received } = yield* receiver([accepted()]);
          const { at } = yield* files(origin);
          const args = ["prepare", "--deployment", at("deployment.json"), "--target", "u-ada", "--action", "abandon"];
          const first = yield* runCli([...args, "--expected-attempt", "3", "--request-file", at("new.json")]);
          const text = yield* fs.readFileString(at("new.json"));
          const again = yield* runCli([...args, "--expected-attempt", "3", "--request-file", at("new.json")]);
          const unchanged = yield* fs.readFileString(at("new.json"));
          const prepared = yield* decodePreparedRequest(text);
          const observedMode = yield* modeOf(at("new.json"));
          const observedSent = yield* received;

          expect({
            first: first.code,
            mode: observedMode,
            prepared: {
              ...prepared,
              requestId: "<id>",
              commandId: String.replace(prepared.commandId, prepared.requestId, "<id>"),
            },
            lowercaseV4Id: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              prepared.requestId,
            ),
            again: [again.code, again.stderr],
            unchanged: unchanged === text,
            sent: observedSent,
          }).toStrictEqual({
            first: 0,
            mode: "600",
            prepared: {
              version: 1,
              stage: "local_test",
              target: "u-ada",
              action: "abandon",
              expectedAttempt: 3,
              requestId: "<id>",
              commandId: "maintenance:v1:<id>:request",
            },
            lowercaseV4Id: true,
            again: [1, `Nothing was sent: the request file ${at("new.json")} was refused (exists).`],
            unchanged: true,
            sent: [],
          });
        }).pipe(Effect.scoped),
    );

    cli.effect(
      "send posts the file's exact request with the credential only in Authorization, and saves the receipt mode 0600",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { origin, received } = yield* receiver([accepted()]);
          const { at, sendArgs } = yield* files(origin);
          const run = yield* runCli(sendArgs);
          const [sent] = yield* received;
          const line = yield* decodeSentLine(sent?.body ?? "{}");
          const receiptText = yield* fs.readFileString(at("receipt.json"));
          const receipt = yield* decodeJson(receiptText);
          const observedMode = yield* modeOf(at("receipt.json"));
          const credentialInBody = sent === undefined ? undefined : String.includes(sent.body, credential);

          expect({
            run,
            receipt,
            mode: observedMode,
            sent: { url: sent?.url, authorization: sent?.authorization, payload: line.payload, tag: line.tag },
            credentialInBody,
          }).toStrictEqual({
            run: {
              code: 0,
              stdout: `accepted: Retried\nnext attempt: 2\ndecided at: 2026-11-03T10:00:00.000Z\nreceipt: ${at("receipt.json")}\n`,
              stderr: "",
            },
            receipt: {
              ...requestFileFields(),
              stream: "ClientOnboarding/u-sam",
              streamVersion: 5,
              // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved receipt's decision; nothing is constructed from it.
              decision: { _tag: "Retried", requestId, decidedAt: "2026-11-03T10:00:00.000Z", nextAttempt: 2 },
            },
            mode: "600",
            sent: {
              url: "/maintenance/client-account-resolution/",
              authorization: `Bearer ${credential}`,
              payload: {
                commandId: `maintenance:v1:${requestId}:request`,
                input: { userId: "u-sam", action: "retry", attempt: 1, requestId },
                consistency: "eventual",
              },
              tag: "ResolveAccountResolution",
            },
            credentialInBody: false,
          });
        }).pipe(Effect.scoped),
    );

    cli.effect(
      "an answer lost after the send is unconfirmed, and the unchanged resend carries the same command id and gets the receipt",
      () =>
        Effect.gen(function* () {
          const { origin, received } = yield* receiver([() => ({ status: 200, text: "" }), accepted()]);
          const { at, sendArgs } = yield* files(origin);
          const lost = yield* runCli(sendArgs);
          const savedAfterLoss = yield* exists(at("receipt.json"));
          const resent = yield* runCli(sendArgs);
          const receivedRequests = yield* received;

          const commandIds = yield* Effect.forEach(
            receivedRequests,
            (request) => Effect.map(decodeSentCommandId(request.body), (decoded) => decoded.payload.commandId),
            { concurrency: 1 },
          );

          expect({ lost: [lost.code, lost.stderr], savedAfterLoss, resent: resent.code, commandIds }).toStrictEqual({
            lost: [
              4,
              "Unconfirmed (undecodable): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.",
            ],
            savedAfterLoss: false,
            resent: 0,
            commandIds: [`maintenance:v1:${requestId}:request`, `maintenance:v1:${requestId}:request`],
          });
        }).pipe(Effect.scoped),
    );

    for (const [name, answer, refusal] of [
      ["a 401 refusal body", refusalBody(401, "MaintenanceUnauthorized"), "MaintenanceUnauthorized"],
      ["a 403 refusal body", refusalBody(403, "MaintenanceDisabled"), "MaintenanceDisabled"],
      ["a 503 refusal body", refusalBody(503, "MaintenanceUnavailable"), "MaintenanceUnavailable"],
      ["a command-id refusal frame", rejected(MaintenanceCommandIdRefused.make({})), "MaintenanceCommandIdRefused"],
    ] as const) {
      cli.effect(`${name} is refused at the entry with exit 5, saves no receipt, and is sent exactly once`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* receiver([answer, accepted()]);
          const { at, sendArgs } = yield* files(origin);
          const run = yield* runCli(sendArgs);

          const observedSaved = yield* exists(at("receipt.json"));
          const observedSends = yield* received;

          expect({ run, saved: observedSaved, sends: observedSends.length }).toStrictEqual({
            run: { code: 5, stdout: "", stderr: refusedAtEntry(refusal) },
            saved: false,
            sends: 1,
          });
        }).pipe(Effect.scoped),
      );
    }

    for (const [name, answer, rejection] of [
      ["a not-applicable rejection", rejected(MaintenanceNotApplicable.make({})), "MaintenanceNotApplicable"],
      ["a missing-target rejection", rejected(MaintenanceTargetMissing.make({})), "MaintenanceTargetMissing"],
      ["a writers-off rejection", rejected(AccountResolutionDisabled.make({})), "AccountResolutionDisabled"],
    ] as const) {
      cli.effect(`${name} is not applied with exit 2, saves no receipt, and is sent exactly once`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* receiver([answer, accepted()]);
          const { at, sendArgs } = yield* files(origin);
          const run = yield* runCli(sendArgs);

          const observedSaved = yield* exists(at("receipt.json"));
          const observedSends = yield* received;

          expect({ run, saved: observedSaved, sends: observedSends.length }).toStrictEqual({
            run: { code: 2, stdout: "", stderr: notApplied(rejection) },
            saved: false,
            sends: 1,
          });
        }).pipe(Effect.scoped),
      );
    }

    for (const [name, status] of [
      ["an empty 503 from the ingress", 503],
      ["a 401 without a refusal body", 401],
    ] as const) {
      cli.effect(`${name} is unconfirmed, not a refusal`, () =>
        Effect.gen(function* () {
          const { origin } = yield* receiver([() => ({ status, text: "" })]);
          const { sendArgs } = yield* files(origin);
          const run = yield* runCli(sendArgs);

          expect([run.code, run.stderr]).toStrictEqual([4, unconfirmed("transport")]);
        }).pipe(Effect.scoped),
      );
    }

    for (const [name, answer, reason] of [
      ["an Interrupt frame", answering(Exit.failCause(Cause.interrupt())), "interrupted"],
      [
        "a success whose decision does not decode",
        (body: string) =>
          Effect.map(Function.pipe(body, accepted()), (valid) => ({
            ...valid,
            text: String.replace(valid.text, '"_tag":"Retried"', '"_tag":"Bogus"'),
          })),
        "undecodable",
      ],
    ] as const) {
      cli.effect(`${name} is unconfirmed (${reason}) and saves no receipt`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* receiver([answer]);
          const { at, sendArgs } = yield* files(origin);
          const run = yield* runCli(sendArgs);

          const observedSaved = yield* exists(at("receipt.json"));
          const observedSends = yield* received;

          expect({ run, saved: observedSaved, sends: observedSends.length }).toStrictEqual({
            run: { code: 4, stdout: "", stderr: unconfirmed(reason) },
            saved: false,
            sends: 1,
          });
        }).pipe(Effect.scoped),
      );
    }

    for (const status of [302, 307] as const) {
      cli.effect(
        `a ${status} redirect is not followed, the credential goes nowhere else, and the send is unconfirmed`,
        () =>
          Effect.gen(function* () {
            const elsewhere = yield* receiver([accepted()]);

            const { origin, received } = yield* receiver([
              () => ({ status, text: "", location: `${elsewhere.origin}/maintenance/client-account-resolution/` }),
            ]);

            const { sendArgs } = yield* files(origin);
            const run = yield* runCli(sendArgs);
            const receivedRequests = yield* received;
            const authorizations = Array.map(receivedRequests, (request) => request.authorization);
            const elsewhereReceived = yield* elsewhere.received;

            expect({ run, authorizations, elsewhere: elsewhereReceived }).toStrictEqual({
              run: { code: 4, stdout: "", stderr: unconfirmed("transport") },
              authorizations: [`Bearer ${credential}`],
              elsewhere: [],
            });
          }).pipe(Effect.scoped),
      );
    }

    cli.effect("a receipt file that is the request file is refused before anything is sent", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { origin, received } = yield* receiver([accepted()]);
        const { at, sendArgs } = yield* files(origin);
        const run = yield* runCli([...sendArgs.slice(0, -1), at("request.json")]);

        const observedSends = yield* received;
        const observedRequest = yield* fs.readFileString(at("request.json"));
        const expectedRequest = yield* requestFileText();

        expect({
          run,
          sends: observedSends.length,
          request: observedRequest,
        }).toStrictEqual({
          run: {
            code: 1,
            stdout: "",
            stderr: `Nothing was sent: the receipt file ${at("request.json")} was refused (same-as-request).`,
          },
          sends: 0,
          request: expectedRequest,
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("a receipt that cannot be saved is unconfirmed and leaves no temporary file behind", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { origin } = yield* receiver([accepted()]);
        const { at, sendArgs } = yield* files(origin);

        yield* fs.makeDirectory(at("receipt.json"));

        const run = yield* runCli(sendArgs);
        const root = path.dirname(at("receipt.json"));

        const rootEntries = yield* fs.readDirectory(root);
        const observedInside = yield* fs.readDirectory(at("receipt.json"));

        expect({
          run,
          leftovers: Array.filter(rootEntries, (entry) => String.endsWith(entry, ".tmp")),
          inside: observedInside,
        }).toStrictEqual({
          run: { code: 4, stdout: "", stderr: unconfirmed("receipt-not-saved") },
          leftovers: [],
          inside: [],
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("prepare into a missing directory is unwritable, not an existing file", () =>
      Effect.gen(function* () {
        const { origin } = yield* receiver([accepted()]);
        const { at } = yield* files(origin);
        const missing = at("missing/new.json");

        const run = yield* runCli([
          "prepare",
          "--deployment",
          at("deployment.json"),
          "--target",
          "u-ada",
          "--action",
          "retry",
          "--expected-attempt",
          "1",
          "--request-file",
          missing,
        ]);

        expect(run).toStrictEqual({
          code: 1,
          stdout: "",
          stderr: `Nothing was sent: the request file ${missing} was refused (unwritable).`,
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("a Defect frame is unconfirmed and nothing it carries is printed", () =>
      Effect.gen(function* () {
        const message = `Error: decided ${canaries.profile} for ${canaries.email} with ${credential}`;

        const defectLine = yield* encodeJson(RpcMessage.ResponseDefectEncoded({ name: "Error", message }));
        const defect = () => ({ status: 200, text: `${defectLine}\n` });

        const { origin, received } = yield* receiver([defect]);
        const { at, sendArgs } = yield* files(origin);
        const run = yield* runCli(sendArgs);
        const printed = `${run.stdout}${run.stderr}`;

        const observedSaved = yield* exists(at("receipt.json"));
        const observedSends = yield* received;

        expect({
          run: [run.code, run.stderr],
          saved: observedSaved,
          sends: observedSends.length,
          leaked: Array.filter([canaries.profile, canaries.email, credential], (canary) =>
            String.includes(printed, canary),
          ),
        }).toStrictEqual({
          run: [
            4,
            "Unconfirmed (defect): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.",
          ],
          saved: false,
          sends: 1,
          leaked: [],
        });
      }).pipe(Effect.scoped),
    );

    for (const [name, answer, code, stderr] of [
      [
        "a receipt for another stream",
        accepted(retried, "ClientOnboarding/u-other"),
        4,
        "Unconfirmed (mismatched-receipt): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.",
      ],
      [
        "a receipt for another request id",
        accepted(
          MaintenanceDecision.cases.Retried.make({
            ...retried,
            requestId: AccountResolutionRequestId.make("9c9c9c9c-1111-4222-8333-444444444444"),
          }),
        ),
        4,
        "Unconfirmed (mismatched-receipt): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.",
      ],
      [
        "an earlier abandon under this id",
        accepted(abandoned),
        3,
        "Conflict: this request id already holds Abandoned (attempt 1, decided 2026-11-03T09:00:00.000Z). Nothing new was recorded.",
      ],
      [
        "an earlier retry of another attempt under this id",
        accepted(MaintenanceDecision.cases.Retried.make({ ...retried, nextAttempt: AccountWriteAttempt.make(3) })),
        3,
        "Conflict: this request id already holds Retried (attempt 3, decided 2026-11-03T10:00:00.000Z). Nothing new was recorded.",
      ],
      [
        "a stage that holds this id for another input",
        rejected(Domain.CommandIdReused.make({ commandId: `maintenance:v1:${requestId}:request` })),
        3,
        `Conflict: command id maintenance:v1:${requestId}:request was sent before with another decision. Nothing new was recorded.`,
      ],
    ] as const) {
      cli.effect(`${name} saves no receipt and exits ${code}`, () =>
        Effect.gen(function* () {
          const { origin } = yield* receiver([answer]);
          const { at, sendArgs } = yield* files(origin);
          const run = yield* runCli(sendArgs);

          const observedSaved = yield* exists(at("receipt.json"));

          expect({ run: [run.code, run.stdout, run.stderr], saved: observedSaved }).toStrictEqual({
            run: [code, "", stderr],
            saved: false,
          });
        }).pipe(Effect.scoped),
      );
    }

    for (const [name, overrides, reason] of [
      ["a request file for another stage", { stage: "prod" }, "stage-mismatch"],
      [
        "a request file whose command id is not its request id's",
        { commandId: "maintenance:v1:x:request" },
        "command-id-mismatch",
      ],
    ] as const) {
      cli.effect(`${name} is refused locally and nothing is sent`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* receiver([accepted()]);
          const requestText = yield* requestFileText(overrides);
          const { at, sendArgs } = yield* files(origin, requestText);
          const run = yield* runCli(sendArgs);

          const observedSends = yield* received;

          expect({ run: [run.code, run.stderr], sends: observedSends.length }).toStrictEqual({
            run: [1, `Nothing was sent: the request file ${at("request.json")} was refused (${reason}).`],
            sends: 0,
          });
        }).pipe(Effect.scoped),
      );
    }

    cli.effect(
      "inspect prints the stage and the outcome's fields, posts the target in the body, and nothing else",
      () =>
        Effect.gen(function* () {
          const diagnostic = AccountWriteOutcome.cases.ResolutionRequired.make({
            attempt: AccountWriteAttempt.make(1),
            reason: "missing-user",
            at: DateTime.makeUnsafe("2026-11-03T08:00:00.000Z"),
          });

          const { origin, received } = yield* receiver([
            () =>
              Effect.map(encodeDiagnostic(diagnostic), (text) => ({
                status: 200,
                text,
                contentType: "application/json",
              })).pipe(Effect.orDie),
          ]);

          const { at } = yield* files(origin);

          const run = yield* runCli([
            "inspect",
            "--deployment",
            at("deployment.json"),
            "--target-file",
            at("target.json"),
            "--credential-file",
            at("credential"),
          ]);

          const observedSent = yield* received;

          expect({ run, sent: observedSent }).toStrictEqual({
            run: {
              code: 0,
              stdout:
                "stage: local_test\noutcome: ResolutionRequired\nattempt: 1\nreason: missing-user\nat: 2026-11-03T08:00:00.000Z\n",
              stderr: "",
            },
            sent: [
              {
                url: "/maintenance/client-account-resolution/inspect",
                authorization: `Bearer ${credential}`,
                body: '{"target":"u-sam"}',
              },
            ],
          });
        }).pipe(Effect.scoped),
    );

    for (const [name, answer, printed] of [
      [
        "an open case's clock",
        '{"_tag":"ResolutionRequired","attempt":1,"reason":"missing-user","at":"2026-10-28T09:00:05.000Z","clock":{"openedAt":"2026-10-27T10:00:05.000Z","reviewAt":"2026-11-03T10:00:05.000Z","expiresAt":"2026-11-26T10:00:05.000Z"}}',
        "stage: local_test\noutcome: ResolutionRequired\nattempt: 1\nreason: missing-user\nat: 2026-10-28T09:00:05.000Z\nopened at: 2026-10-27T10:00:05.000Z\nreview at: 2026-11-03T10:00:05.000Z\nexpires at: 2026-11-26T10:00:05.000Z\n",
      ],
      [
        "a resolved case's clock",
        '{"_tag":"Completed","clock":{"openedAt":"2026-10-27T10:00:05.000Z","reviewAt":"2026-11-03T10:00:05.000Z","expiresAt":"2026-11-26T10:00:05.000Z"}}',
        "stage: local_test\noutcome: Completed\nopened at: 2026-10-27T10:00:05.000Z\nreview at: 2026-11-03T10:00:05.000Z\nexpires at: 2026-11-26T10:00:05.000Z\n",
      ],
      [
        "an expired case",
        '{"_tag":"Expired","expiredAt":"2026-11-26T10:00:05.000Z","caseOpenedAt":"2026-10-27T10:00:05.000Z"}',
        "stage: local_test\noutcome: Expired\ncase opened at: 2026-10-27T10:00:05.000Z\nexpired at: 2026-11-26T10:00:05.000Z\n",
      ],
      [
        "a deleted account",
        '{"_tag":"Deleted","requestedAt":"2026-11-02T09:00:00.000Z"}',
        "stage: local_test\noutcome: Deleted\ndeletion requested at: 2026-11-02T09:00:00.000Z\n",
      ],
    ] as const) {
      cli.effect(`inspect prints ${name}`, () =>
        Effect.gen(function* () {
          const { origin } = yield* receiver([() => ({ status: 200, text: answer, contentType: "application/json" })]);
          const { at } = yield* files(origin);

          const run = yield* runCli([
            "inspect",
            "--deployment",
            at("deployment.json"),
            "--target-file",
            at("target.json"),
            "--credential-file",
            at("credential"),
          ]);

          expect(run).toStrictEqual({ code: 0, stdout: printed, stderr: "" });
        }).pipe(Effect.scoped),
      );
    }

    cli.effect("a refused inspect is refused at the entry with exit 5 and reads nothing", () =>
      Effect.gen(function* () {
        const { origin } = yield* receiver([refusalBody(401, "MaintenanceUnauthorized")]);
        const { at } = yield* files(origin);

        const run = yield* runCli([
          "inspect",
          "--deployment",
          at("deployment.json"),
          "--target-file",
          at("target.json"),
          "--credential-file",
          at("credential"),
        ]);

        expect(run).toStrictEqual({
          code: 5,
          stdout: "",
          stderr: "Inspect refused at entry: MaintenanceUnauthorized. Nothing was read.",
        });
      }).pipe(Effect.scoped),
    );

    const reapplyArgs = (at: (name: string) => string) => [
      "reapply",
      "--deployment",
      at("deployment.json"),
      "--target-file",
      at("target.json"),
      "--credential-file",
      at("credential"),
    ];

    cli.effect("reapply prints each ledger entry's outcome and posts the target to the reapply path", () =>
      Effect.gen(function* () {
        const answer = Array.join(
          [
            '{"version":{"before":4,"after":9},"reapplied":[',
            '{"through":8,"mode":"unresolved","recordedAt":"2026-11-03T09:00:00.000Z",',
            '"result":{"_tag":"Erased","counts":{"events":8,"receipts":6,"outbox":0,"scheduled":0,"inbox":1}}},',
            '{"through":12,"mode":"unresolved","recordedAt":"2026-11-04T09:00:00.000Z",',
            '"result":{"_tag":"ReExpired","through":21}},',
            '{"through":14,"mode":"resolved","recordedAt":"2026-11-05T09:00:00.000Z",',
            '"result":{"_tag":"NothingToErase","version":0}},',
            '{"through":20,"mode":"unresolved","recordedAt":"2026-11-06T09:00:00.000Z",',
            '"result":{"_tag":"BehindUnhandled","version":17,"state":"Expired"}}',
            "]}",
          ],
          "",
        );

        const { origin, received } = yield* receiver([
          () => ({ status: 200, text: answer, contentType: "application/json" }),
        ]);

        const { at } = yield* files(origin);
        const run = yield* runCli(reapplyArgs(at));
        const observedSent = yield* received;

        expect({ run, sent: observedSent }).toStrictEqual({
          run: {
            code: 0,
            stdout: Array.join(
              [
                "stage: local_test",
                "version: advanced from 4 to 9",
                "entries: 4",
                "through 8 (unresolved, recorded at 2026-11-03T09:00:00.000Z): erased events 8, receipts 6, outbox 0, scheduled 0, inbox 1",
                "through 12 (unresolved, recorded at 2026-11-04T09:00:00.000Z): restored behind it or onto a different history, expired again through 21; CaseErasure erases and confirms it",
                "through 14 (resolved, recorded at 2026-11-05T09:00:00.000Z): restored to before onboarding started, at version 0; nothing to erase",
                "through 20 (unresolved, recorded at 2026-11-06T09:00:00.000Z): behind or on a different history, the workflow is Expired at version 17 and nothing was erased; reapply cannot settle this state, so report this output",
                "",
              ],
              "\n",
            ),
            stderr: "",
          },
          sent: [
            {
              url: "/maintenance/client-account-resolution/reapply",
              authorization: `Bearer ${credential}`,
              body: '{"target":"u-sam"}',
            },
          ],
        });
      }).pipe(Effect.scoped),
    );

    cli.effect(
      "reapply prints a deletion it erased or deleted again with the auth user's answer, a workflow expiry it expired again, and an older Worker's entry it left as recorded",
      () =>
        Effect.gen(function* () {
          const answer = Array.join(
            [
              '{"version":{"before":4,"after":10},"reapplied":[',
              '{"_tag":"Deletion","through":5,"recordedAt":"2026-11-02T09:00:00.000Z","result":{"_tag":"Erased","counts":{"events":0,"receipts":0,"outbox":0,"scheduled":0,"inbox":0}},"authUser":"not-deletable"},',
              '{"_tag":"Deletion","through":6,"recordedAt":"2026-11-03T09:00:00.000Z","result":{"_tag":"ReDeleted","through":11},"authUser":"deleted"},',
              '{"_tag":"Churn","through":9,"recordedAt":"2026-11-04T09:00:00.000Z","result":{"_tag":"ReExpired","through":11}},',
              '{"_tag":"Deletion","through":10,"recordedAt":"2026-11-05T09:00:00.000Z","result":{"_tag":"NotReapplied"}}',
              "]}",
            ],
            "",
          );

          const { origin } = yield* receiver([() => ({ status: 200, text: answer, contentType: "application/json" })]);
          const { at } = yield* files(origin);
          const run = yield* runCli(reapplyArgs(at));

          expect(run).toStrictEqual({
            code: 0,
            stdout: Array.join(
              [
                "stage: local_test",
                "version: advanced from 4 to 10",
                "entries: 4",
                "through 5 (deletion, recorded at 2026-11-02T09:00:00.000Z): erased events 0, receipts 0, outbox 0, scheduled 0, inbox 0; the auth user is not a client's and was not deleted, so report this output",
                "through 6 (deletion, recorded at 2026-11-03T09:00:00.000Z): restored to before its deletion, deleted again through 11; CaseErasure erases it and deletes the auth user; auth user deleted again, or already gone",
                "through 9 (workflow expiry, recorded at 2026-11-04T09:00:00.000Z): restored behind it or onto a different history, expired again through 11; CaseErasure erases it",
                "through 10 (deletion, recorded at 2026-11-05T09:00:00.000Z): left as recorded by an Onboarding Worker that reapplies only account case entries; a restore may have brought back what it erased, so deploy the current release and run reapply again",
                "",
              ],
              "\n",
            ),
            stderr: "",
          });
        }).pipe(Effect.scoped),
    );

    cli.effect("reapply with no ledger entries prints the version it kept and that it erased nothing", () =>
      Effect.gen(function* () {
        const { origin } = yield* receiver([
          () => ({
            status: 200,
            text: '{"version":{"before":3,"after":3},"reapplied":[]}',
            contentType: "application/json",
          }),
        ]);

        const { at } = yield* files(origin);
        const run = yield* runCli(reapplyArgs(at));

        expect(run).toStrictEqual({
          code: 0,
          stdout: "stage: local_test\nversion: 3, not advanced\nentries: 0\n",
          stderr: "",
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("reapply prints a stranded expiry it confirmed without a ledger entry", () =>
      Effect.gen(function* () {
        const { origin } = yield* receiver([
          () => ({
            status: 200,
            text: '{"version":{"before":8,"after":8},"reapplied":[],"confirmed":8}',
            contentType: "application/json",
          }),
        ]);

        const { at } = yield* files(origin);
        const run = yield* runCli(reapplyArgs(at));

        expect(run).toStrictEqual({
          code: 0,
          stdout: Array.join(
            [
              "stage: local_test",
              "version: 8, not advanced",
              "entries: 0",
              "confirmed: already erased through 8 with no ledger entry; confirmed so the client can start over",
              "",
            ],
            "\n",
          ),
          stderr: "",
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("a refused reapply exits 5 and an unanswered one exits 4, each erasing nothing it reports", () =>
      Effect.gen(function* () {
        const refused = yield* receiver([refusalBody(401, "MaintenanceUnauthorized")]);
        const refusedFiles = yield* files(refused.origin);
        const refusedRun = yield* runCli(reapplyArgs(refusedFiles.at));

        const unanswered = yield* receiver([() => ({ status: 503, text: "" })]);
        const unansweredFiles = yield* files(unanswered.origin);
        const unansweredRun = yield* runCli(reapplyArgs(unansweredFiles.at));

        expect({ refusedRun, unansweredRun }).toStrictEqual({
          refusedRun: {
            code: 5,
            stdout: "",
            stderr: "Reapply refused at entry: MaintenanceUnauthorized. Nothing was erased.",
          },
          unansweredRun: {
            code: 4,
            stdout: "",
            stderr:
              "Reapply got no usable answer (transport). Some entries may have been erased again; running it again is safe.",
          },
        });
      }).pipe(Effect.scoped),
    );

    cli.effect(
      "the process exits 0 accepted, 1 nothing sent, 2 not applied, 3 conflict, 4 unconfirmed and 5 refused at the entry, printing only its outcome",
      () =>
        Effect.gen(function* () {
          const runs = yield* Effect.forEach(
            [
              [accepted()],
              [accepted()],
              [rejected(MaintenanceNotApplicable.make({}))],
              [accepted(abandoned)],
              [() => ({ status: 200, text: "" })],
              [refusalBody(401, "MaintenanceUnauthorized")],
              [rejected(MaintenanceCommandIdRefused.make({}))],
            ] as const,
            (answers, index) =>
              Effect.gen(function* () {
                const { origin } = yield* receiver(answers);

                const requestText = yield* requestFileText(index === 1 ? { stage: "prod" } : {});
                const { sendArgs } = yield* files(origin, requestText);

                const { code, stdout, stderr } = yield* runProcess(sendArgs);

                return { code, stdout: String.split(stdout, "\n")[0], stderr: String.split(stderr, ":")[0] };
              }),
            { concurrency: 1 },
          );

          expect(runs).toStrictEqual([
            { code: 0, stdout: "accepted: Retried", stderr: "" },
            { code: 1, stdout: "", stderr: "Nothing was sent" },
            { code: 2, stdout: "", stderr: "Not applied" },
            { code: 3, stdout: "", stderr: "Conflict" },
            { code: 4, stdout: "", stderr: "Unconfirmed (undecodable)" },
            { code: 5, stdout: "", stderr: "Refused at entry" },
            { code: 5, stdout: "", stderr: "Refused at entry" },
          ]);
        }).pipe(Effect.scoped),
      30_000,
    );

    cli.effect(
      "Ctrl-C while the send waits for its answer prints the unconfirmed guidance and exits 4",
      () =>
        Effect.gen(function* () {
          const received = yield* Ref.make(0);
          const answerHeld = yield* Deferred.make<void>();
          const server = yield* NodeHttpServer.make(createServer, { port: 0, host: "127.0.0.1" });

          yield* server.serve(
            Ref.update(received, (count) => count + 1).pipe(
              Effect.andThen(Deferred.await(answerHeld)),
              Effect.as(HttpServerResponse.empty({ status: 503 })),
            ),
          );

          const { at, sendArgs } = yield* files(HttpServer.formatAddress(server.address));

          const requestArrived = Ref.get(received).pipe(
            Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (count) => count > 0 }),
            Effect.asVoid,
          );

          const run = yield* runProcess(sendArgs, requestArrived);

          yield* Deferred.succeed(answerHeld, undefined);

          const observedSaved = yield* exists(at("receipt.json"));
          const observedSends = yield* Ref.get(received);

          expect({ run, saved: observedSaved, sends: observedSends }).toStrictEqual({
            run: { code: 4, stdout: "", stderr: `${unconfirmed("interrupted")}\n` },
            saved: false,
            sends: 1,
          });
        }).pipe(Effect.scoped),
      20_000,
    );
  });
});

const Deletion = Schema.Struct({
  reply: Schema.Struct({ outcome: DeletionOutcome, requestedAt: Schema.DateTimeUtc }),
  stream: Schema.String,
  version: Schema.Int,
  commits: Commits,
});

const DeletionRejection = Schema.Union([
  MaintenanceDeletionRefused,
  MaintenanceCommandIdRefused,
  Domain.CommandIdReused,
]);

const DeletionExitFrame = Schema.TaggedStruct("Exit", {
  requestId: RequestId,
  exit: Schema.Exit(Deletion, DeletionRejection, Schema.Defect()),
});

const encodeDeletionFrame = Schema.encodeEffect(DeletionExitFrame.pipe(Schema.toCodecJson, Schema.fromJsonString));

// A fixture that fails to decode the request line or encode its frame dies, so the server answers 500.
const deletionAnswer =
  (exit: Exit.Exit<typeof Deletion.Type, typeof DeletionRejection.Type>) =>
  (body: string): Effect.Effect<Answer> =>
    Effect.gen(function* () {
      const id = yield* decodeRequestId(body);
      const frame = yield* encodeDeletionFrame(DeletionExitFrame.make({ requestId: id, exit }));

      return { status: 200, text: `${frame}\n` };
    }).pipe(Effect.orDie);

const requestedAt = DateTime.makeUnsafe("2026-11-08T09:00:00.000Z");

const deletedAs = (outcome: typeof DeletionOutcome.Type, stream = "ClientOnboarding/u-sam") =>
  deletionAnswer(
    Exit.succeed({ reply: { outcome, requestedAt }, stream, version: 3, commits: [{ stream, version: 3 }] }),
  );

const previewJson = (text: string): Answer => ({ status: 200, text, contentType: "application/json" });

/** Resolves the requested user id, or an address to u-sam, as an account of this kind in this state. */
const previewing =
  (account: string, state = '{"_tag":"NotFinishing"}'): ((body: string) => Effect.Effect<Answer>) =>
  (body) =>
    // A preview body that fails to decode dies, so the server answers 500.
    Function.pipe(
      body,
      Schema.decodeEffect(Schema.fromJsonString(DeletionPreviewRequest)),
      Effect.map((decoded) => {
        const userId = DeletionTarget.match(decoded.target, {
          UserId: (target) => target.userId,
          Email: () => "u-sam",
        });

        return previewJson(`{"_tag":"Resolved","userId":"${userId}","account":"${account}","state":${state}}`);
      }),
      Effect.orDie,
    );

const deletionReceiver = Effect.fnUntraced(function* (preview: Answering, sends: ReadonlyArray<Answering>) {
  const received = yield* Ref.make<ReadonlyArray<Received>>([]);
  const server = yield* NodeHttpServer.make(createServer, { port: 0, host: "127.0.0.1" });

  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.text;

      const before = yield* Ref.getAndUpdate(received, (previous) => [
        ...previous,
        { url: request.url, authorization: request.headers["authorization"], body },
      ]);

      const sent = Array.filter(before, (entry) => entry.url !== CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH).length;

      const answer =
        request.url === CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH
          ? preview
          : (sends[Math.min(sent, sends.length - 1)] ?? deletedAs("deleted"));

      const { status, text, contentType = "application/x-ndjson" } = yield* answerFor(answer, body);

      return HttpServerResponse.text(text, { status, contentType });
    }),
  );

  const all = Ref.get(received);

  return {
    origin: HttpServer.formatAddress(server.address),
    previews: Effect.map(all, (requests) =>
      Array.filter(requests, (entry) => entry.url === CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH),
    ),
    received: Effect.map(all, (requests) =>
      Array.filter(requests, (entry) => entry.url !== CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH),
    ),
  };
});

const deletionFiles = Effect.fnUntraced(function* (origin: string) {
  const { at } = yield* files(origin);

  const previewArgs = (target = "u-sam") => [
    "delete",
    target,
    "--deployment",
    at("deployment.json"),
    "--request-file",
    at("deletion.json"),
    "--credential-file",
    at("credential"),
    "--receipt-file",
    at("deletion-receipt.json"),
  ];

  const deleteArgs = (options?: {
    readonly target?: string | undefined;
    readonly confirm?: string | undefined;
    readonly stage?: string | undefined;
  }) => [
    ...previewArgs(options?.target ?? "u-sam"),
    "--confirm",
    options?.confirm ?? "u-sam",
    "--stage",
    options?.stage ?? "local_test",
  ];

  return { at, previewArgs, deleteArgs };
});

const previewedLines = (
  origin: string,
  options?: {
    readonly target?: string | undefined;
    readonly account?: string | undefined;
    readonly state?: string | undefined;
  },
) =>
  `stage: local_test\ningress: ${new URL(origin).host}\ntarget: ${options?.target ?? "u-sam"}\naccount: ${options?.account ?? "client"}\nstate: ${options?.state ?? "NotFinishing"}\n`;

const deletedLines = (input: { readonly origin: string; readonly outcome: string; readonly receiptFile: string }) =>
  `${previewedLines(input.origin)}accepted: ${input.outcome}\ndeletion requested at: 2026-11-08T09:00:00.000Z\nreceipt: ${input.receiptFile}\nnext: the workflow's erase and the auth user's deletion follow in the background; inspect shows Deleted\n`;

const notSent = {
  unconfirmed:
    "Nothing was sent. Check the lines above, then run the same command with --confirm <user id> --stage <stage> to delete this account.",
  notClient: "Nothing was sent: this account is not a client's, and delete deletes only those.",
  nothingToDelete:
    "Nothing was sent: nothing to delete. No auth user holds this target, and no workflow is left to erase.",
  confirmMismatch: "Nothing was sent: --confirm does not name the user id above.",
  stageMismatch: "Nothing was sent: --stage does not name the deployment file's stage.",
  notAnAddress: "Nothing was sent: the target holds an @ but is not an email address.",
};

describe("client-maintenance delete", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerSecureRandom, ClientMaintenance.MaintenanceHttpClient), {
    excludeTestServices: true,
  })((cli) => {
    cli.effect("its help lists every exit a deletion can end with, the conflict included", () =>
      Effect.gen(function* () {
        const run = yield* runCli(["delete", "--help"]);

        expect({
          code: run.code,
          exits: String.includes(
            run.stdout + run.stderr,
            "Exit 0 accepted, 1 nothing sent, 2 not applied, 3 conflict, 4 unconfirmed, 5 refused at the stage's entry.",
          ),
        }).toStrictEqual({
          code: 0,
          exits: true,
        });
      }),
    );

    cli.effect(
      "previews the target without --confirm and --stage: prints the stage, ingress, user id, account and state, writes the request file, and sends no deletion",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { origin, previews, received } = yield* deletionReceiver(previewing("client"), []);
          const { at, previewArgs } = yield* deletionFiles(origin);
          const run = yield* runCli(previewArgs());
          const requestText = yield* fs.readFileString(at("deletion.json"));
          const request = yield* decodeDeletionRequest(requestText);
          const requestMode = yield* modeOf(at("deletion.json"));
          const receipt = yield* exists(at("deletion-receipt.json"));
          const asked = yield* previews;
          const sends = yield* received;

          expect({
            run,
            request: { target: request.target, operation: request.operation, stage: request.stage },
            requestMode,
            asked: Array.map(asked, (entry) => ({ authorization: entry.authorization, body: entry.body })),
            receipt,
            sends: sends.length,
          }).toStrictEqual({
            run: { code: 1, stdout: previewedLines(origin), stderr: notSent.unconfirmed },
            request: { target: "u-sam", operation: "delete", stage: "local_test" },
            requestMode: "600",
            asked: [{ authorization: `Bearer ${credential}`, body: '{"target":{"_tag":"UserId","userId":"u-sam"}}' }],
            receipt: false,
            sends: 0,
          });
        }).pipe(Effect.scoped),
    );

    cli.effect(
      "sends the previewed request file to the deletion path with --confirm and --stage, with the credential only in Authorization, and saves the receipt",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { origin, received } = yield* deletionReceiver(previewing("client"), [deletedAs("deleted")]);
          const { at, previewArgs, deleteArgs } = yield* deletionFiles(origin);
          yield* runCli(previewArgs());
          const previewedRequest = yield* fs.readFileString(at("deletion.json"));
          const run = yield* runCli(deleteArgs());
          const requestText = yield* fs.readFileString(at("deletion.json"));
          const receiptText = yield* fs.readFileString(at("deletion-receipt.json"));
          const receiptMode = yield* modeOf(at("deletion-receipt.json"));
          const request = yield* decodeDeletionRequest(requestText);
          const receipt = yield* decodeJson(receiptText);
          const [sent] = yield* received;
          const line = yield* decodeSentLine(sent?.body ?? "{}");
          const id = request.requestId;
          const credentialInBody = sent === undefined ? undefined : String.includes(sent.body, credential);

          expect({
            run,
            unchanged: requestText === previewedRequest,
            request: { ...request, requestId: "<id>", commandId: String.replace(request.commandId, id, "<id>") },
            lowercaseV4Id: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id),
            receipt,
            receiptMode,
            sent: { url: sent?.url, authorization: sent?.authorization, tag: line.tag, payload: line.payload },
            credentialInBody,
          }).toStrictEqual({
            run: {
              code: 0,
              stdout: deletedLines({
                origin,
                outcome: "deletion recorded",
                receiptFile: at("deletion-receipt.json"),
              }),
              stderr: "",
            },
            unchanged: true,
            request: {
              version: 1,
              stage: "local_test",
              target: "u-sam",
              operation: "delete",
              requestId: "<id>",
              commandId: "maintenance:v1:<id>:request",
            },
            lowercaseV4Id: true,
            receipt: {
              ...request,
              stream: "ClientOnboarding/u-sam",
              streamVersion: 3,
              outcome: "deleted",
              requestedAt: "2026-11-08T09:00:00.000Z",
            },
            receiptMode: "600",
            sent: {
              url: "/maintenance/client-account-deletion/",
              authorization: `Bearer ${credential}`,
              tag: "DeleteClientAccount",
              payload: {
                commandId: `maintenance:v1:${id}:request`,
                input: { userId: "u-sam", requestId: id },
                consistency: "eventual",
              },
            },
            credentialInBody: false,
          });
        }).pipe(Effect.scoped),
    );

    cli.effect("looks an address up, and confirms and deletes the user id it resolves to", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { origin, previews, received } = yield* deletionReceiver(previewing("client"), [deletedAs("deleted")]);
        const { at, previewArgs, deleteArgs } = yield* deletionFiles(origin);
        const previewed = yield* runCli(previewArgs("sam@example.com"));
        const deleted = yield* runCli(deleteArgs({ target: "sam@example.com" }));
        const requestText = yield* fs.readFileString(at("deletion.json"));
        const request = yield* decodeRequestTarget(requestText);
        const asked = yield* previews;
        const [sent] = yield* received;
        const sentLine = yield* decodeSentTarget(sent?.body ?? "{}");

        expect({
          previewed: [previewed.code, previewed.stdout],
          deleted: deleted.code,
          requestTarget: request.target,
          asked: Array.map(asked, (entry) => entry.body),
          sentTarget: sentLine.payload.input.userId,
        }).toStrictEqual({
          previewed: [1, previewedLines(origin)],
          deleted: 0,
          requestTarget: "u-sam",
          asked: [
            '{"target":{"_tag":"Email","email":"sam@example.com"}}',
            '{"target":{"_tag":"Email","email":"sam@example.com"}}',
          ],
          sentTarget: "u-sam",
        });
      }).pipe(Effect.scoped),
    );

    for (const [name, preview, target, stdout, stderr] of [
      [
        "an account that is not a client's",
        previewing("not-client", '{"_tag":"NotStarted"}'),
        "u-sam",
        (origin: string) => previewedLines(origin, { target: "u-sam", account: "not-client", state: "NotStarted" }),
        notSent.notClient,
      ],
      [
        "a user id that names no auth user and no workflow",
        previewing("missing", '{"_tag":"NotStarted"}'),
        "u-sam",
        (origin: string) => previewedLines(origin, { target: "u-sam", account: "missing", state: "NotStarted" }),
        notSent.nothingToDelete,
      ],
      [
        "a user id whose auth user and workflow are already gone",
        previewing("missing", '{"_tag":"Deleted","requestedAt":"2026-11-08T09:00:00.000Z"}'),
        "u-sam",
        (origin: string) => previewedLines(origin, { target: "u-sam", account: "missing", state: "Deleted" }),
        notSent.nothingToDelete,
      ],
      [
        "an address no auth user holds",
        () => previewJson('{"_tag":"NoUser"}'),
        "nobody@example.com",
        (origin: string) => previewedLines(origin, { target: "none", account: "missing", state: "none" }),
        notSent.nothingToDelete,
      ],
    ] as const) {
      cli.effect(`refuses ${name} even when confirmed, writes no request file, and sends nothing`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* deletionReceiver(preview, [deletedAs("deleted")]);
          const { at, deleteArgs } = yield* deletionFiles(origin);
          const run = yield* runCli(deleteArgs({ target }));
          const requestFile = yield* exists(at("deletion.json"));
          const sends = yield* received;

          expect({ run, requestFile, sends: sends.length }).toStrictEqual({
            run: { code: 1, stdout: stdout(origin), stderr },
            requestFile: false,
            sends: 0,
          });
        }).pipe(Effect.scoped),
      );
    }

    cli.effect("sends a deletion for a user id whose auth user is gone but whose workflow is left to erase", () =>
      Effect.gen(function* () {
        const { origin, received } = yield* deletionReceiver(previewing("missing"), [deletedAs("deleted")]);
        const { deleteArgs } = yield* deletionFiles(origin);
        const run = yield* runCli(deleteArgs());
        const sends = yield* received;

        expect({
          code: run.code,
          preview: String.split(run.stdout, "\n").slice(3, 5),
          sends: sends.length,
        }).toStrictEqual({
          code: 0,
          preview: ["account: missing", "state: NotFinishing"],
          sends: 1,
        });
      }).pipe(Effect.scoped),
    );

    for (const [name, args, stderr] of [
      [
        "a --confirm for another user id",
        { target: "u-sam", confirm: "u-alex", stage: "local_test" },
        notSent.confirmMismatch,
      ],
      ["a --stage for another stage", { target: "u-sam", confirm: "u-sam", stage: "prod" }, notSent.stageMismatch],
    ] as const) {
      cli.effect(`refuses ${name} after the preview, and sends nothing`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* deletionReceiver(previewing("client"), [deletedAs("deleted")]);
          const { deleteArgs } = yield* deletionFiles(origin);
          const run = yield* runCli(deleteArgs(args));
          const sends = yield* received;

          expect({ run, sends: sends.length }).toStrictEqual({
            run: { code: 1, stdout: previewedLines(origin), stderr },
            sends: 0,
          });
        }).pipe(Effect.scoped),
      );
    }

    cli.effect("refuses a target with an @ that is not an address before it asks the stage", () =>
      Effect.gen(function* () {
        const { origin, previews, received } = yield* deletionReceiver(previewing("client"), []);
        const { deleteArgs } = yield* deletionFiles(origin);
        const run = yield* runCli(deleteArgs({ target: "sam@" }));
        const asked = yield* previews;
        const sends = yield* received;

        expect({ run, asked: asked.length, sends: sends.length }).toStrictEqual({
          run: { code: 1, stdout: "", stderr: notSent.notAnAddress },
          asked: 0,
          sends: 0,
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("refuses an empty target as an argument error before it writes or asks anything", () =>
      Effect.gen(function* () {
        const { origin, previews, received } = yield* deletionReceiver(previewing("client"), []);
        const { at, deleteArgs } = yield* deletionFiles(origin);
        const run = yield* runCli(deleteArgs({ target: "" }));
        const requestFile = yield* exists(at("deletion.json"));
        const asked = yield* previews;
        const sends = yield* received;
        // Without an ERROR line the slice keeps the last character, as the native indexOf's -1 did.
        const errorAt = Option.getOrElse(String.indexOf(run.stderr, "ERROR"), () => -1);

        expect({
          code: run.code,
          stdout: run.stdout,
          error: String.slice(run.stderr, errorAt),
          requestFile,
          asked: asked.length,
          sends: sends.length,
        }).toStrictEqual({
          code: 1,
          stdout: "",
          error:
            'ERROR\n  Invalid value for argument <user-id-or-email>: "". Expected: Schema validation failed: Expected a value with a length of at least 1',
          requestFile: false,
          asked: 0,
          sends: 0,
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("a connection lost during the send, after the preview answered, is unconfirmed (transport)", () =>
      Effect.gen(function* () {
        const sends = yield* Ref.make(0);
        const server = yield* NodeHttpServer.make(createServer, { port: 0, host: "127.0.0.1" });

        yield* server.serve(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const body = yield* request.text;

            if (request.url === CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH) {
              const { status, text, contentType } = yield* Function.pipe(body, previewing("client"));

              return HttpServerResponse.text(text, { status, contentType });
            }

            yield* Ref.update(sends, (count) => count + 1);
            yield* Effect.sync(() => NodeHttpServerRequest.toIncomingMessage(request).socket.destroy());

            return HttpServerResponse.empty();
          }),
        );

        const origin = HttpServer.formatAddress(server.address);
        const { at, deleteArgs } = yield* deletionFiles(origin);
        const run = yield* runCli(deleteArgs());
        const saved = yield* exists(at("deletion-receipt.json"));
        const observedSends = yield* Ref.get(sends);

        expect({ run, saved, sends: observedSends }).toStrictEqual({
          run: { code: 4, stdout: previewedLines(origin), stderr: unconfirmed("transport") },
          saved: false,
          sends: 1,
        });
      }).pipe(Effect.scoped),
    );

    cli.effect(
      "Ctrl-C while the preview waits writes no request file, sends nothing, and claims no deletion",
      () =>
        Effect.gen(function* () {
          const previews = yield* Ref.make(0);
          const sends = yield* Ref.make(0);
          const server = yield* NodeHttpServer.make(createServer, { port: 0, host: "127.0.0.1" });

          yield* server.serve(
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              const body = yield* request.text;

              if (request.url !== CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH) {
                yield* Ref.update(sends, (count) => count + 1);
                const { status, text } = yield* Function.pipe(body, deletedAs("deleted"));

                return HttpServerResponse.text(text, { status, contentType: "application/x-ndjson" });
              }

              yield* Ref.update(previews, (count) => count + 1);
              // oxlint-disable-next-line no-restricted-properties -- the fake ingress holds the preview open so the real CLI process is still waiting when the test sends Ctrl-C; a listed departure (root AGENTS.md, "Waits in workerd, browser and deployed tests").
              yield* Effect.sleep("1 second");
              const { status, text, contentType } = yield* Function.pipe(body, previewing("client"));

              return HttpServerResponse.text(text, { status, contentType });
            }),
          );

          const { at, deleteArgs } = yield* deletionFiles(HttpServer.formatAddress(server.address));

          const previewArrived = Ref.get(previews).pipe(
            Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (count) => count > 0 }),
            Effect.asVoid,
          );

          const run = yield* runProcess(deleteArgs(), previewArrived);
          const requestFile = yield* exists(at("deletion.json"));
          const observedSends = yield* Ref.get(sends);

          expect({ run, requestFile, sends: observedSends }).toStrictEqual({
            run: { code: 130, stdout: "", stderr: "" },
            requestFile: false,
            sends: 0,
          });
        }).pipe(Effect.scoped),
      20_000,
    );

    for (const [name, preview, code, stderr] of [
      [
        "a 401 refusal body",
        refusalBody(401, "MaintenanceUnauthorized"),
        5,
        "Deletion preview refused at entry: MaintenanceUnauthorized. Nothing was sent.",
      ],
      [
        "an empty 404 from an ingress without the preview",
        () => ({ status: 404, text: "" }),
        4,
        "Deletion preview got no usable answer (transport). Nothing was sent; run it again.",
      ],
    ] as const) {
      cli.effect(`a preview answered with ${name} exits ${code}, writes no request file and sends nothing`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* deletionReceiver(preview, [deletedAs("deleted")]);
          const { at, deleteArgs } = yield* deletionFiles(origin);
          const run = yield* runCli(deleteArgs());
          const requestFile = yield* exists(at("deletion.json"));
          const sends = yield* received;

          expect({ run, requestFile, sends: sends.length }).toStrictEqual({
            run: { code, stdout: "", stderr },
            requestFile: false,
            sends: 0,
          });
        }).pipe(Effect.scoped),
      );
    }

    cli.effect(
      "an answer lost after the send is unconfirmed, and running it again resends the same request and prints the stage's answer",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;

          const { origin, received } = yield* deletionReceiver(previewing("client"), [
            () => ({ status: 200, text: "" }),
            deletedAs("already-deleted"),
          ]);

          const { at, deleteArgs } = yield* deletionFiles(origin);
          const lost = yield* runCli(deleteArgs());
          const savedAfterLoss = yield* exists(at("deletion-receipt.json"));
          const requestAfterLoss = yield* fs.readFileString(at("deletion.json"));
          const resent = yield* runCli(deleteArgs());
          const requestAfterResend = yield* fs.readFileString(at("deletion.json"));
          const receivedRequests = yield* received;

          const commandIds = yield* Effect.forEach(
            receivedRequests,
            (request) => Effect.map(decodeSentCommandId(request.body), (decoded) => decoded.payload.commandId),
            { concurrency: 1 },
          );

          const { commandId } = yield* decodeRequestCommandId(requestAfterLoss);

          expect({
            lost: [lost.code, lost.stderr],
            savedAfterLoss,
            resent,
            unchanged: requestAfterResend === requestAfterLoss,
            commandIds,
          }).toStrictEqual({
            lost: [4, unconfirmed("undecodable")],
            savedAfterLoss: false,
            resent: {
              code: 0,
              stdout: deletedLines({
                origin,
                outcome: "deletion already recorded",
                receiptFile: at("deletion-receipt.json"),
              }),
              stderr: "",
            },
            unchanged: true,
            commandIds: [commandId, commandId],
          });
        }).pipe(Effect.scoped),
    );

    cli.effect("a request file for another user id is refused locally and nothing is sent", () =>
      Effect.gen(function* () {
        const { origin, received } = yield* deletionReceiver(previewing("client"), [deletedAs("deleted")]);
        const { at, deleteArgs } = yield* deletionFiles(origin);
        const first = yield* runCli(deleteArgs());
        const other = yield* runCli(deleteArgs({ target: "u-alex", confirm: "u-alex" }));
        const sends = yield* received;

        expect({ first: first.code, other, sends: sends.length }).toStrictEqual({
          first: 0,
          other: {
            code: 1,
            stdout: previewedLines(origin, { target: "u-alex" }),
            stderr: `Nothing was sent: the request file ${at("deletion.json")} was refused (target-mismatch).`,
          },
          sends: 1,
        });
      }).pipe(Effect.scoped),
    );

    cli.effect("a resolution request file is malformed for delete, and nothing is sent", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { origin, received } = yield* deletionReceiver(previewing("client"), [deletedAs("deleted")]);
        const { at, deleteArgs } = yield* deletionFiles(origin);
        const requestText = yield* requestFileText();

        yield* fs.writeFileString(at("deletion.json"), requestText, { mode: 0o600 });
        const run = yield* runCli(deleteArgs());
        const sends = yield* received;

        expect({ run, sends: sends.length }).toStrictEqual({
          run: {
            code: 1,
            stdout: previewedLines(origin),
            stderr: `Nothing was sent: the request file ${at("deletion.json")} was refused (malformed).`,
          },
          sends: 0,
        });
      }).pipe(Effect.scoped),
    );

    for (const [name, answer, code, stderr] of [
      ["a 401 refusal body", refusalBody(401, "MaintenanceUnauthorized"), 5, refusedAtEntry("MaintenanceUnauthorized")],
      ["a 503 refusal body", refusalBody(503, "MaintenanceUnavailable"), 5, refusedAtEntry("MaintenanceUnavailable")],
      [
        "a command-id refusal frame",
        deletionAnswer(Exit.fail(MaintenanceCommandIdRefused.make({}))),
        5,
        refusedAtEntry("MaintenanceCommandIdRefused"),
      ],
      [
        "a refusal of the sender's authority",
        deletionAnswer(Exit.fail(MaintenanceDeletionRefused.make({}))),
        2,
        notApplied("MaintenanceDeletionRefused"),
      ],
      [
        "a stage that holds this id for another input",
        deletionAnswer(Exit.fail(Domain.CommandIdReused.make({ commandId: "maintenance:v1:reused:request" }))),
        3,
        "Conflict: command id maintenance:v1:reused:request was sent before with another decision. Nothing new was recorded.",
      ],
      [
        "a receipt for another stream",
        deletedAs("deleted", "ClientOnboarding/u-other"),
        4,
        unconfirmed("mismatched-receipt"),
      ],
      ["an empty 404 from an ingress without the path", () => ({ status: 404, text: "" }), 4, unconfirmed("transport")],
    ] as const) {
      cli.effect(`${name} exits ${code}, saves no receipt, and is sent exactly once`, () =>
        Effect.gen(function* () {
          const { origin, received } = yield* deletionReceiver(previewing("client"), [answer, deletedAs("deleted")]);
          const { at, deleteArgs } = yield* deletionFiles(origin);
          const run = yield* runCli(deleteArgs());
          const saved = yield* exists(at("deletion-receipt.json"));
          const sends = yield* received;

          expect({ run, saved, sends: sends.length }).toStrictEqual({
            run: { code, stdout: previewedLines(origin), stderr },
            saved: false,
            sends: 1,
          });
        }).pipe(Effect.scoped),
      );
    }
  });
});
