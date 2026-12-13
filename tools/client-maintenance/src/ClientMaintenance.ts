import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";

import { EmailAddress } from "@pourover/mail";
import { AccountWriteAttempt } from "@pourover/onboarding/Client/AccountWriteOutcome";
import type { ErasureCounts } from "@pourover/onboarding/Client/CaseStore.external";
import { DeletionOutcome } from "@pourover/onboarding/Client/DeleteClientAccount.command";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "@pourover/onboarding/Client/MaintenanceRequestId";
import { MaintenanceDecision } from "@pourover/onboarding/Client/ResolveAccountResolution.command";
import { CLIENT_MAINTENANCE_PATH, ClientMaintenanceApi } from "@pourover/onboarding/ClientMaintenanceApi.api";
import {
  CLIENT_MAINTENANCE_DELETION_PATH,
  ClientMaintenanceDeletionApi,
} from "@pourover/onboarding/ClientMaintenanceDeletionApi.api";
import {
  CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH,
  DeletionPreview,
  DeletionPreviewRequest,
  DeletionTarget,
} from "@pourover/onboarding/ClientMaintenanceDeletionPreview";
import {
  CLIENT_MAINTENANCE_INSPECT_PATH,
  CaseDiagnostic,
  InspectRequest,
} from "@pourover/onboarding/ClientMaintenanceInspection";
import {
  type AuthUserDeletion,
  CLIENT_MAINTENANCE_REAPPLY_PATH,
  ReappliedErasure,
  ReapplyAnswer,
  ReapplyRequest,
} from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientMaintenanceRefusal } from "@pourover/onboarding/ClientMaintenanceRefusal";
import { UserId } from "@pourover/onboarding/UserId";

const EXIT_CODES = { accepted: 0, local: 1, notApplied: 2, conflict: 3, unconfirmed: 4, refusedAtEntry: 5 } as const;

const isLoopback = (url: URL) =>
  url.hostname === "localhost" || String.endsWith(url.hostname, ".localhost") || url.hostname === "127.0.0.1";

type Deployment = {
  readonly url: URL;
  readonly stage: string;
};

const Deployment = Schema.Struct({ url: Schema.URLFromString, stage: Schema.NonEmptyString });

type Action = "retry" | "abandon";

const Action = Schema.Literals(["retry", "abandon"]);

/** Protected maintenance request file written by `prepare` and sent unchanged by `send`. */
export type MaintenanceRequestFile = {
  readonly version: 1;
  readonly stage: string;
  readonly target: UserId;
  readonly action: Action;
  readonly expectedAttempt: AccountWriteAttempt;
  readonly requestId: MaintenanceRequestId;
  readonly commandId: string;
};

/** Schema for {@link MaintenanceRequestFile}. */
export const MaintenanceRequestFile = Schema.Struct({
  version: Schema.Literal(1),
  stage: Schema.NonEmptyString,
  target: UserId,
  action: Action,
  expectedAttempt: AccountWriteAttempt,
  requestId: MaintenanceRequestId,
  commandId: Schema.String,
});

/** Saved maintenance receipt combining the sent request with the stage's recorded decision. */
export type MaintenanceReceipt = MaintenanceRequestFile & {
  readonly stream: string;
  readonly streamVersion: number;
  readonly decision: typeof MaintenanceDecision.Type;
};

/** Schema for {@link MaintenanceReceipt}. */
export const MaintenanceReceipt = Schema.Struct({
  ...MaintenanceRequestFile.fields,
  stream: Schema.String,
  streamVersion: Schema.Int,
  decision: MaintenanceDecision,
});

type DeletionRequestFile = {
  readonly version: 1;
  readonly stage: string;
  readonly target: UserId;
  readonly operation: "delete";
  readonly requestId: MaintenanceRequestId;
  readonly commandId: string;
};

const DeletionRequestFile = Schema.Struct({
  version: Schema.Literal(1),
  stage: Schema.NonEmptyString,
  target: UserId,
  operation: Schema.Literal("delete"),
  requestId: MaintenanceRequestId,
  commandId: Schema.String,
});

type DeletionReceipt = DeletionRequestFile & {
  readonly stream: string;
  readonly streamVersion: number;
  readonly outcome: typeof DeletionOutcome.Type;
  readonly requestedAt: DateTime.Utc;
};

const DeletionReceipt = Schema.Struct({
  ...DeletionRequestFile.fields,
  stream: Schema.String,
  streamVersion: Schema.Int,
  outcome: DeletionOutcome,
  requestedAt: Schema.DateTimeUtc,
});

const decodeTargetFile = Schema.decodeUnknownEffect(Schema.fromJsonString(InspectRequest));

type LocalInputFile = "deployment" | "request" | "credential" | "target" | "receipt";

type NotAppliedRejection =
  | "AccountResolutionDisabled"
  | "MaintenanceTargetMissing"
  | "MaintenanceNotApplicable"
  | "MaintenanceDeletionRefused";

type UnconfirmedReason =
  | "transport"
  | "deadline"
  | "undecodable"
  | "defect"
  | "interrupted"
  | "mismatched-receipt"
  | "receipt-not-saved";

const UnansweredReason = Schema.Literals(["transport", "deadline", "undecodable"]);

class LocalInputInvalid extends Schema.TaggedError<LocalInputInvalid, { readonly brand: unique symbol }>()(
  "LocalInputInvalid",
  {
    file: Schema.Literals(["deployment", "request", "credential", "target", "receipt"]),
    path: Schema.String,
    reason: Schema.Literals([
      "unreadable",
      "malformed",
      "exists",
      "unwritable",
      "insecure-url",
      "stage-mismatch",
      "command-id-mismatch",
      "same-as-request",
      "target-mismatch",
    ]),
  },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.local;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Nothing was sent: the ${this.file} file ${this.path} was refused (${this.reason}).`;
  }
}

class MaintenanceNotApplied extends Schema.TaggedError<MaintenanceNotApplied, { readonly brand: unique symbol }>()(
  "MaintenanceNotApplied",
  {
    rejection: Schema.Literals([
      "AccountResolutionDisabled",
      "MaintenanceTargetMissing",
      "MaintenanceNotApplicable",
      "MaintenanceDeletionRefused",
    ]),
  },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.notApplied;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Not applied: ${this.rejection}. The stage looked up this request id and holds no decision under it. The request was not resent. A later send of the same file is a first possible acceptance, not a replay.`;
  }
}

const EntryRefusal = Schema.Literals([
  "MaintenanceUnauthorized",
  "MaintenanceDisabled",
  "MaintenanceUnavailable",
  "MaintenanceCommandIdRefused",
]);

class MaintenanceRefusedAtEntry extends Schema.TaggedError<
  MaintenanceRefusedAtEntry,
  { readonly brand: unique symbol }
>()("MaintenanceRefusedAtEntry", { refusal: EntryRefusal }) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.refusedAtEntry;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Refused at entry: ${this.refusal}. The stage refused this send before it looked up this request; this send recorded nothing, and it says nothing about earlier sends of this file. If an earlier send was unconfirmed, it may have committed: restore access, then inspect or resend the same file unchanged.`;
  }
}

class InspectRefused extends Schema.TaggedError<InspectRefused, { readonly brand: unique symbol }>()("InspectRefused", {
  refusal: EntryRefusal,
}) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.refusedAtEntry;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Inspect refused at entry: ${this.refusal}. Nothing was read.`;
  }
}

class MaintenanceRequestConflict extends Schema.TaggedError<
  MaintenanceRequestConflict,
  { readonly brand: unique symbol }
>()("MaintenanceRequestConflict", { decision: MaintenanceDecision }) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.conflict;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    const attempt = MaintenanceDecision.match(this.decision, {
      Retried: (retried) => retried.nextAttempt,
      Abandoned: (abandoned) => abandoned.attempt,
    });

    return `Conflict: this request id already holds ${this.decision._tag} (attempt ${attempt}, decided ${DateTime.formatIso(this.decision.decidedAt)}). Nothing new was recorded.`;
  }
}

class MaintenanceRequestReused extends Schema.TaggedError<
  MaintenanceRequestReused,
  { readonly brand: unique symbol }
>()("MaintenanceRequestReused", { commandId: Schema.String }) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.conflict;
  override readonly [Runtime.errorReported] = false;

  // The stage keys a request's receipt by its own workflow, so only another decision for that target reuses the id.
  override get message() {
    return `Conflict: command id ${this.commandId} was sent before with another decision. Nothing new was recorded.`;
  }
}

class MaintenanceUnconfirmed extends Schema.TaggedError<MaintenanceUnconfirmed, { readonly brand: unique symbol }>()(
  "MaintenanceUnconfirmed",
  {
    reason: Schema.Literals([
      "transport",
      "deadline",
      "undecodable",
      "defect",
      "interrupted",
      "mismatched-receipt",
      "receipt-not-saved",
    ]),
  },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.unconfirmed;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Unconfirmed (${this.reason}): the decision may have been recorded. Resend the same request file unchanged, or inspect the target.`;
  }
}

class InspectUnanswered extends Schema.TaggedError<InspectUnanswered, { readonly brand: unique symbol }>()(
  "InspectUnanswered",
  { reason: UnansweredReason },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.unconfirmed;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Inspect got no usable answer (${this.reason}). It records nothing; run it again.`;
  }
}

class ReapplyRefused extends Schema.TaggedError<ReapplyRefused, { readonly brand: unique symbol }>()("ReapplyRefused", {
  refusal: EntryRefusal,
}) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.refusedAtEntry;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Reapply refused at entry: ${this.refusal}. Nothing was erased.`;
  }
}

class ReapplyUnanswered extends Schema.TaggedError<ReapplyUnanswered, { readonly brand: unique symbol }>()(
  "ReapplyUnanswered",
  { reason: UnansweredReason },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.unconfirmed;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Reapply got no usable answer (${this.reason}). Some entries may have been erased again; running it again is safe.`;
  }
}

class PreviewRefused extends Schema.TaggedError<PreviewRefused, { readonly brand: unique symbol }>()("PreviewRefused", {
  refusal: EntryRefusal,
}) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.refusedAtEntry;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Deletion preview refused at entry: ${this.refusal}. Nothing was sent.`;
  }
}

class PreviewUnanswered extends Schema.TaggedError<PreviewUnanswered, { readonly brand: unique symbol }>()(
  "PreviewUnanswered",
  { reason: UnansweredReason },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.unconfirmed;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `Deletion preview got no usable answer (${this.reason}). Nothing was sent; run it again.`;
  }
}

class DeletionNotSent extends Schema.TaggedError<DeletionNotSent, { readonly brand: unique symbol }>()(
  "DeletionNotSent",
  {
    reason: Schema.Literals([
      "not-an-address",
      "not-client",
      "nothing-to-delete",
      "unconfirmed",
      "confirm-mismatch",
      "stage-mismatch",
    ]),
  },
) {
  override readonly [Runtime.errorExitCode] = EXIT_CODES.local;
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return Match.value(this.reason).pipe(
      Match.when("not-an-address", () => "Nothing was sent: the target holds an @ but is not an email address."),
      Match.when(
        "not-client",
        () => "Nothing was sent: this account is not a client's, and delete deletes only those.",
      ),
      Match.when(
        "nothing-to-delete",
        () => "Nothing was sent: nothing to delete. No auth user holds this target, and no workflow is left to erase.",
      ),
      Match.when(
        "unconfirmed",
        () =>
          "Nothing was sent. Check the lines above, then run the same command with --confirm <user id> --stage <stage> to delete this account.",
      ),
      Match.when("confirm-mismatch", () => "Nothing was sent: --confirm does not name the user id above."),
      Match.when("stage-mismatch", () => "Nothing was sent: --stage does not name the deployment file's stage."),
      Match.exhaustive,
    );
  }
}

/** HTTP client layer for maintenance requests that never follows redirects automatically. */
export const MaintenanceHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit)({ redirect: "manual" })),
);

const DEFAULT_DEADLINE = Duration.seconds(20);

const readJsonFile = Effect.fnUntraced(function* <A>(input: {
  readonly file: LocalInputFile;
  readonly path: string;
  readonly decode: (text: string) => Effect.Effect<A, Schema.SchemaError>;
}) {
  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(input.path)
    .pipe(Effect.mapError(() => LocalInputInvalid.make({ file: input.file, path: input.path, reason: "unreadable" })));

  return yield* input
    .decode(text)
    .pipe(Effect.mapError(() => LocalInputInvalid.make({ file: input.file, path: input.path, reason: "malformed" })));
});

const readDeployment = (path: string) =>
  readJsonFile({
    file: "deployment",
    path,
    decode: Schema.decodeUnknownEffect(Schema.fromJsonString(Deployment)),
  }).pipe(
    Effect.filterOrFail(
      (deployment) =>
        deployment.url.protocol === "https:" || (deployment.url.protocol === "http:" && isLoopback(deployment.url)),
      () => LocalInputInvalid.make({ file: "deployment", path, reason: "insecure-url" }),
    ),
  );

const readCredential = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(path)
    .pipe(Effect.mapError(() => LocalInputInvalid.make({ file: "credential", path, reason: "unreadable" })));

  return yield* Function.pipe(
    String.trim(text),
    Schema.decodeEffect(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/))),
    Effect.mapBoth({
      onSuccess: Redacted.make,
      onFailure: () => LocalInputInvalid.make({ file: "credential", path, reason: "malformed" }),
    }),
  );
});

const RequestFileJson = MaintenanceRequestFile.pipe(Schema.toCodecJson, Schema.fromJsonString);

const ReceiptJson = MaintenanceReceipt.pipe(Schema.toCodecJson, Schema.fromJsonString);

const DeletionRequestJson = DeletionRequestFile.pipe(Schema.toCodecJson, Schema.fromJsonString);

const DeletionReceiptJson = DeletionReceipt.pipe(Schema.toCodecJson, Schema.fromJsonString);

type RequestFile = {
  readonly stage: string;
  readonly requestId: MaintenanceRequestId;
  readonly commandId: string;
};

const readRequest = <A extends RequestFile>(input: {
  readonly path: string;
  readonly deployment: Deployment;
  readonly decode: (text: string) => Effect.Effect<A, Schema.SchemaError>;
}) =>
  readJsonFile({ file: "request", path: input.path, decode: input.decode }).pipe(
    Effect.filterOrFail(
      (request) => request.commandId === maintenanceCommandIdOf(request.requestId),
      () => LocalInputInvalid.make({ file: "request", path: input.path, reason: "command-id-mismatch" }),
    ),
    Effect.filterOrFail(
      (request) => request.stage === input.deployment.stage,
      () => LocalInputInvalid.make({ file: "request", path: input.path, reason: "stage-mismatch" }),
    ),
  );

const writeProtected = Effect.fnUntraced(function* (path: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const secureRandom = yield* SecureRandom.SecureRandom;
  const suffix = yield* secureRandom.uuidV4();
  const temporary = paths.join(paths.dirname(path), `.${paths.basename(path)}.${suffix}.tmp`);

  yield* fs.writeFileString(temporary, text, { flag: "wx", mode: 0o600 });

  yield* fs.chmod(temporary, 0o600).pipe(
    Effect.andThen(fs.rename(temporary, path)),
    Effect.onError(() => Effect.ignore(fs.remove(temporary))),
  );
});

type PrepareOptions = {
  readonly deploymentFile: string;
  readonly target: UserId;
  readonly action: Action;
  readonly expectedAttempt: AccountWriteAttempt;
  readonly requestFile: string;
};

const prepare = Effect.fn("ClientMaintenance.prepare")(function* (options: PrepareOptions) {
  const fs = yield* FileSystem.FileSystem;
  const secureRandom = yield* SecureRandom.SecureRandom;
  const deployment = yield* readDeployment(options.deploymentFile);
  const minted = yield* secureRandom.uuidV4();
  const requestId = yield* Function.pipe(minted, Schema.decodeEffect(MaintenanceRequestId), Effect.orDie);

  const request = MaintenanceRequestFile.make({
    version: 1,
    stage: deployment.stage,
    target: options.target,
    action: options.action,
    expectedAttempt: options.expectedAttempt,
    requestId,
    commandId: maintenanceCommandIdOf(requestId),
  });

  const text = yield* Function.pipe(request, Schema.encodeEffect(RequestFileJson), Effect.orDie);

  const refused = (reason: "exists" | "unwritable") => () =>
    LocalInputInvalid.make({ file: "request", path: options.requestFile, reason });

  yield* fs
    .writeFileString(options.requestFile, `${text}\n`, { flag: "wx", mode: 0o600 })
    .pipe(Effect.catchReason("PlatformError", "AlreadyExists", refused("exists"), refused("unwritable")));

  return request;
});

type Answer = Data.TaggedEnum<{
  None: {};
  Status: { readonly status: number };
  Refusal: { readonly refusal: typeof ClientMaintenanceRefusal.Type };
}>;

const Answer = Data.taggedEnum<Answer>();

const refusalStatus = { MaintenanceUnauthorized: 401, MaintenanceDisabled: 403, MaintenanceUnavailable: 503 } as const;

const answerOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ClientMaintenanceRefusal)),
    Effect.map((refusal): Answer =>
      refusalStatus[refusal._tag] === response.status
        ? Answer.Refusal({ refusal })
        : Answer.Status({ status: response.status }),
    ),
    Effect.orElseSucceed((): Answer => Answer.Status({ status: response.status })),
  );

const authorizedClient = Effect.fnUntraced(function* (credential: Redacted.Redacted) {
  const http = yield* HttpClient.HttpClient;
  const answered = yield* Ref.make<Answer>(Answer.None());

  const client = http.pipe(
    HttpClient.mapRequest(HttpClientRequest.bearerToken(credential)),
    HttpClient.tap((response) =>
      response.status === 200
        ? Ref.set(answered, Answer.Status({ status: 200 }))
        : Effect.flatMap(answerOf(response), (answer) => Ref.set(answered, answer)),
    ),
    HttpClient.filterStatusOk,
  );

  return { client, answered: Ref.get(answered) };
});

const unconfirmedSend = (answer: Answer): Effect.Effect<never, MaintenanceRefusedAtEntry | MaintenanceUnconfirmed> =>
  Answer.$match(answer, {
    None: () => MaintenanceUnconfirmed.make({ reason: "transport" }),
    Status: (entry) => MaintenanceUnconfirmed.make({ reason: entry.status === 200 ? "undecodable" : "transport" }),
    Refusal: (entry) => MaintenanceRefusedAtEntry.make({ refusal: entry.refusal._tag }),
  });

const unansweredInspect = (answer: Answer): Effect.Effect<never, InspectRefused | InspectUnanswered> =>
  Answer.$match(answer, {
    None: () => InspectUnanswered.make({ reason: "transport" }),
    Status: (entry) => InspectUnanswered.make({ reason: entry.status === 200 ? "undecodable" : "transport" }),
    Refusal: (entry) => InspectRefused.make({ refusal: entry.refusal._tag }),
  });

const unansweredReapply = (answer: Answer): Effect.Effect<never, ReapplyRefused | ReapplyUnanswered> =>
  Answer.$match(answer, {
    None: () => ReapplyUnanswered.make({ reason: "transport" }),
    Status: (entry) => ReapplyUnanswered.make({ reason: entry.status === 200 ? "undecodable" : "transport" }),
    Refusal: (entry) => ReapplyRefused.make({ refusal: entry.refusal._tag }),
  });

/** Input file paths and optional deadline for {@link send}. */
export type SendOptions = {
  readonly deploymentFile: string;
  readonly requestFile: string;
  readonly credentialFile: string;
  readonly receiptFile: string;
  readonly deadline?: Duration.Duration | undefined;
};

const isTargetStream = (input: { readonly target: UserId; readonly stream: string; readonly version: number }) =>
  input.stream === `ClientOnboarding/${input.target}` && Number.isInteger(input.version) && input.version >= 1;

const receiptOf = Effect.fnUntraced(function* (input: {
  readonly request: MaintenanceRequestFile;
  readonly stream: string;
  readonly version: number;
  readonly decision: typeof MaintenanceDecision.Type;
}) {
  if (
    !isTargetStream({ target: input.request.target, stream: input.stream, version: input.version }) ||
    input.decision.requestId !== input.request.requestId
  ) {
    return yield* MaintenanceUnconfirmed.make({ reason: "mismatched-receipt" });
  }

  const sameDecision = MaintenanceDecision.match(input.decision, {
    Retried: (retried) => input.request.action === "retry" && retried.nextAttempt === input.request.expectedAttempt + 1,
    Abandoned: (abandoned) => input.request.action === "abandon" && abandoned.attempt === input.request.expectedAttempt,
  });

  if (!sameDecision) {
    return yield* MaintenanceRequestConflict.make({ decision: input.decision });
  }

  return MaintenanceReceipt.make({
    ...input.request,
    stream: input.stream,
    streamVersion: input.version,
    decision: input.decision,
  });
});

type CliServices = FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom | HttpClient.HttpClient;

type SendError =
  | LocalInputInvalid
  | MaintenanceNotApplied
  | MaintenanceRefusedAtEntry
  | MaintenanceRequestConflict
  | MaintenanceRequestReused
  | MaintenanceUnconfirmed;

const connect = Effect.fnUntraced(function* (options: SendOptions) {
  const paths = yield* Path.Path;

  if (paths.resolve(options.receiptFile) === paths.resolve(options.requestFile)) {
    return yield* LocalInputInvalid.make({ file: "receipt", path: options.receiptFile, reason: "same-as-request" });
  }

  const deployment = yield* readDeployment(options.deploymentFile);

  const request = yield* readRequest({
    path: options.requestFile,
    deployment,
    decode: Schema.decodeUnknownEffect(RequestFileJson),
  });

  const credential = yield* readCredential(options.credentialFile);
  const { client, answered } = yield* authorizedClient(credential);

  const protocol = yield* Layer.build(
    Domain.protocolHttp(new URL(CLIENT_MAINTENANCE_PATH, deployment.url).href).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    ),
  );

  const maintenance = yield* Effect.provideContext(ClientMaintenanceApi.client, protocol);

  return { request, maintenance, answered };
});

const unconfirmed = (reason: UnconfirmedReason) => MaintenanceUnconfirmed.make({ reason });

const notApplied = (rejection: NotAppliedRejection) => MaintenanceNotApplied.make({ rejection });

const refusedCommandId = () => MaintenanceRefusedAtEntry.make({ refusal: "MaintenanceCommandIdRefused" });

const reusedRequest = (error: Domain.CommandIdReused) => MaintenanceRequestReused.make({ commandId: error.commandId });

// Only a command sent with consistency "strong" waits for its views; the CLI sends every command eventual.
const unexpectedTimeout = (timeout: Domain.ConsistencyTimeout) => Effect.die(timeout);

const answeredWithin =
  (deadline: Duration.Duration | undefined) =>
  <A, E, R>(call: Effect.Effect<A, E, R>) =>
    call.pipe(
      Effect.timeoutOrElse({ duration: deadline ?? DEFAULT_DEADLINE, orElse: () => unconfirmed("deadline") }),
      Effect.interruptible,
      Effect.catchCauseIf(Cause.hasInterruptsOnly, () => unconfirmed("interrupted")),
      Effect.catchDefect((defect) => unconfirmed(Schema.isSchemaError(defect) ? "undecodable" : "defect")),
    );

/** Sends a prepared maintenance request unchanged to the stage and writes its mode-0600 receipt. */
export const send = Effect.fn("ClientMaintenance.send")(function* (
  options: SendOptions,
): Effect.fn.Return<MaintenanceReceipt, SendError, CliServices | Scope.Scope> {
  const { request, maintenance, answered } = yield* Effect.interruptible(connect(options));

  const answer = yield* maintenance
    .ResolveAccountResolution(
      {
        userId: request.target,
        action: request.action,
        attempt: request.expectedAttempt,
        requestId: request.requestId,
      },
      { commandId: request.commandId },
    )
    .pipe(
      Effect.catchTags({
        RpcClientError: () => Effect.flatMap(answered, unconfirmedSend),
        MaintenanceCommandIdRefused: refusedCommandId,
        CommandIdReused: reusedRequest,
        ConsistencyTimeout: unexpectedTimeout,
        AccountResolutionDisabled: () => notApplied("AccountResolutionDisabled"),
        MaintenanceTargetMissing: () => notApplied("MaintenanceTargetMissing"),
        MaintenanceNotApplicable: () => notApplied("MaintenanceNotApplicable"),
      }),
      answeredWithin(options.deadline),
    );

  const receipt = yield* receiptOf({
    request,
    stream: answer.stream,
    version: answer.version,
    decision: answer.reply.decision,
  });

  const text = yield* Function.pipe(receipt, Schema.encodeEffect(ReceiptJson), Effect.orDie);

  yield* writeProtected(options.receiptFile, `${text}\n`).pipe(
    Effect.mapError(() => MaintenanceUnconfirmed.make({ reason: "receipt-not-saved" })),
  );

  return receipt;
}, Effect.scoped);

const printed = Effect.fnUntraced(function* (lines: ReadonlyArray<string>) {
  const stdio = yield* Stdio.Stdio;

  yield* Stream.run(Stream.make(`${Array.join(lines, "\n")}\n`), stdio.stdout());
});

type DeleteOptions = {
  readonly target: string;
  readonly deploymentFile: string;
  readonly requestFile: string;
  readonly credentialFile: string;
  readonly receiptFile: string;
  readonly confirm: Option.Option<string>;
  readonly stage: Option.Option<string>;
  readonly deadline?: Duration.Duration | undefined;
};

/**
 * Classifies a target string as a user id or an email address.
 *
 * Better Auth's default ids are `[a-zA-Z0-9]` only (@better-auth/core dist/utils/id.mjs:3-5), so an `@` names an
 * address.
 */
const deletionTargetOf = (target: string) =>
  !String.includes(target, "@")
    ? Effect.succeed(DeletionTarget.cases.UserId.make({ userId: UserId.make(target) }))
    : Effect.filterOrFail(Effect.succeed(target), Schema.is(EmailAddress), () =>
        DeletionNotSent.make({ reason: "not-an-address" }),
      ).pipe(Effect.map((email) => DeletionTarget.cases.Email.make({ email })));

const unansweredPreview = (answer: Answer): Effect.Effect<never, PreviewRefused | PreviewUnanswered> =>
  Answer.$match(answer, {
    None: () => PreviewUnanswered.make({ reason: "transport" }),
    Status: (entry) => PreviewUnanswered.make({ reason: entry.status === 200 ? "undecodable" : "transport" }),
    Refusal: (entry) => PreviewRefused.make({ refusal: entry.refusal._tag }),
  });

const previewLines = (deployment: Deployment, preview: DeletionPreview) => [
  `stage: ${deployment.stage}`,
  `ingress: ${deployment.url.host}`,
  ...DeletionPreview.match(preview, {
    Resolved: (resolved) => [
      `target: ${resolved.userId}`,
      `account: ${resolved.account}`,
      `state: ${resolved.state._tag}`,
    ],
    NoUser: () => ["target: none", "account: missing", "state: none"],
  }),
];

const deletableTarget = (preview: DeletionPreview) =>
  DeletionPreview.match(preview, {
    NoUser: () => DeletionNotSent.make({ reason: "nothing-to-delete" }),
    Resolved: (resolved) => {
      if (resolved.account === "not-client") {
        return DeletionNotSent.make({ reason: "not-client" });
      }

      const workflowLeft =
        !Predicate.isTagged(resolved.state, "NotStarted") && !Predicate.isTagged(resolved.state, "Deleted");

      return resolved.account === "missing" && !workflowLeft
        ? DeletionNotSent.make({ reason: "nothing-to-delete" })
        : Effect.succeed(resolved.userId);
    },
  });

type DeletionTargetInput = {
  readonly options: DeleteOptions;
  readonly deployment: Deployment;
  readonly target: UserId;
};

const deletionRequest = Effect.fnUntraced(function* (input: DeletionTargetInput) {
  const fs = yield* FileSystem.FileSystem;
  const secureRandom = yield* SecureRandom.SecureRandom;

  const saved = yield* fs
    .exists(input.options.requestFile)
    .pipe(
      Effect.mapError(() =>
        LocalInputInvalid.make({ file: "request", path: input.options.requestFile, reason: "unreadable" }),
      ),
    );

  if (saved) {
    return yield* readRequest({
      path: input.options.requestFile,
      deployment: input.deployment,
      decode: Schema.decodeUnknownEffect(DeletionRequestJson),
    }).pipe(
      Effect.filterOrFail(
        (request) => request.target === input.target,
        () => LocalInputInvalid.make({ file: "request", path: input.options.requestFile, reason: "target-mismatch" }),
      ),
    );
  }

  const minted = yield* secureRandom.uuidV4();
  const requestId = yield* Function.pipe(minted, Schema.decodeEffect(MaintenanceRequestId), Effect.orDie);

  const request = DeletionRequestFile.make({
    version: 1,
    stage: input.deployment.stage,
    target: input.target,
    operation: "delete",
    requestId,
    commandId: maintenanceCommandIdOf(requestId),
  });

  const text = yield* Function.pipe(request, Schema.encodeEffect(DeletionRequestJson), Effect.orDie);

  const refused = (reason: "exists" | "unwritable") => () =>
    LocalInputInvalid.make({ file: "request", path: input.options.requestFile, reason });

  yield* fs
    .writeFileString(input.options.requestFile, `${text}\n`, { flag: "wx", mode: 0o600 })
    .pipe(Effect.catchReason("PlatformError", "AlreadyExists", refused("exists"), refused("unwritable")));

  return request;
});

const confirmation = (input: DeletionTargetInput) => {
  if (Option.isNone(input.options.confirm) || Option.isNone(input.options.stage)) {
    return DeletionNotSent.make({ reason: "unconfirmed" });
  }

  if (input.options.confirm.value !== input.target) {
    return DeletionNotSent.make({ reason: "confirm-mismatch" });
  }

  return input.options.stage.value === input.deployment.stage
    ? Effect.void
    : DeletionNotSent.make({ reason: "stage-mismatch" });
};

type DeleteError =
  | PlatformError.PlatformError
  | LocalInputInvalid
  | DeletionNotSent
  | PreviewRefused
  | PreviewUnanswered
  | MaintenanceNotApplied
  | MaintenanceRefusedAtEntry
  | MaintenanceRequestReused
  | MaintenanceUnconfirmed;

const deleteAccount = Effect.fn("ClientMaintenance.delete")(function* (
  options: DeleteOptions,
): Effect.fn.Return<DeletionReceipt, DeleteError, CliServices | Stdio.Stdio | Scope.Scope> {
  const paths = yield* Path.Path;

  if (paths.resolve(options.receiptFile) === paths.resolve(options.requestFile)) {
    return yield* LocalInputInvalid.make({ file: "receipt", path: options.receiptFile, reason: "same-as-request" });
  }

  const deployment = yield* readDeployment(options.deploymentFile);
  const credential = yield* readCredential(options.credentialFile);
  const target = yield* deletionTargetOf(options.target);
  const { client, answered } = yield* authorizedClient(credential);

  const body = yield* Function.pipe(
    { target },
    Schema.encodeEffect(Schema.fromJsonString(DeletionPreviewRequest)),
    Effect.orDie,
  );

  const preview = yield* client
    .execute(
      HttpClientRequest.post(new URL(CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH, deployment.url)).pipe(
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(DeletionPreview)),
      Effect.timeoutOrElse({
        duration: options.deadline ?? DEFAULT_DEADLINE,
        orElse: () => PreviewUnanswered.make({ reason: "deadline" }),
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.flatMap(answered, unansweredPreview),
        SchemaError: () => PreviewUnanswered.make({ reason: "undecodable" }),
      }),
      Effect.interruptible,
    );

  yield* printed(previewLines(deployment, preview));

  const userId = yield* deletableTarget(preview);
  const request = yield* deletionRequest({ options, deployment, target: userId });

  yield* confirmation({ options, deployment, target: userId });

  const sender = yield* authorizedClient(credential);

  const protocol = yield* Layer.build(
    Domain.protocolHttp(new URL(CLIENT_MAINTENANCE_DELETION_PATH, deployment.url).href).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, sender.client)),
    ),
  );

  const owner = yield* Effect.provideContext(ClientMaintenanceDeletionApi.client, protocol);

  const answer = yield* owner
    .DeleteClientAccount({ userId: request.target, requestId: request.requestId }, { commandId: request.commandId })
    .pipe(
      Effect.catchTags({
        RpcClientError: () => Effect.flatMap(sender.answered, unconfirmedSend),
        MaintenanceCommandIdRefused: refusedCommandId,
        CommandIdReused: reusedRequest,
        ConsistencyTimeout: unexpectedTimeout,
        MaintenanceDeletionRefused: () => notApplied("MaintenanceDeletionRefused"),
      }),
      answeredWithin(options.deadline),
      Effect.filterOrFail(
        (received) => isTargetStream({ target: request.target, stream: received.stream, version: received.version }),
        () => MaintenanceUnconfirmed.make({ reason: "mismatched-receipt" }),
      ),
    );

  const receipt = DeletionReceipt.make({
    ...request,
    stream: answer.stream,
    streamVersion: answer.version,
    outcome: answer.reply.outcome,
    requestedAt: answer.reply.requestedAt,
  });

  const text = yield* Function.pipe(receipt, Schema.encodeEffect(DeletionReceiptJson), Effect.orDie);

  yield* writeProtected(options.receiptFile, `${text}\n`).pipe(
    Effect.mapError(() => MaintenanceUnconfirmed.make({ reason: "receipt-not-saved" })),
  );

  return receipt;
}, Effect.scoped);

type InspectOptions = {
  readonly deploymentFile: string;
  readonly targetFile: string;
  readonly credentialFile: string;
  readonly deadline?: Duration.Duration | undefined;
};

type Inspected = { readonly stage: string; readonly diagnostic: CaseDiagnostic };

const inspect = Effect.fn("ClientMaintenance.inspect")(function* (
  options: InspectOptions,
): Effect.fn.Return<Inspected, LocalInputInvalid | InspectRefused | InspectUnanswered, CliServices> {
  const deployment = yield* readDeployment(options.deploymentFile);
  const { target } = yield* readJsonFile({ file: "target", path: options.targetFile, decode: decodeTargetFile });
  const credential = yield* readCredential(options.credentialFile);
  const { client, answered } = yield* authorizedClient(credential);

  const body = yield* Function.pipe(
    { target },
    Schema.encodeEffect(Schema.fromJsonString(InspectRequest)),
    Effect.orDie,
  );

  const response = yield* client
    .execute(
      HttpClientRequest.post(new URL(CLIENT_MAINTENANCE_INSPECT_PATH, deployment.url)).pipe(
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(CaseDiagnostic)),
      Effect.timeoutOrElse({
        duration: options.deadline ?? DEFAULT_DEADLINE,
        orElse: () => InspectUnanswered.make({ reason: "deadline" }),
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.flatMap(answered, unansweredInspect),
        SchemaError: () => InspectUnanswered.make({ reason: "undecodable" }),
      }),
    );

  return { stage: deployment.stage, diagnostic: response };
});

type Reapplied = { readonly stage: string } & ReapplyAnswer;

const reapply = Effect.fn("ClientMaintenance.reapply")(function* (
  options: InspectOptions,
): Effect.fn.Return<Reapplied, LocalInputInvalid | ReapplyRefused | ReapplyUnanswered, CliServices> {
  const deployment = yield* readDeployment(options.deploymentFile);
  const { target } = yield* readJsonFile({ file: "target", path: options.targetFile, decode: decodeTargetFile });
  const credential = yield* readCredential(options.credentialFile);
  const { client, answered } = yield* authorizedClient(credential);

  const body = yield* Function.pipe(
    { target },
    Schema.encodeEffect(Schema.fromJsonString(ReapplyRequest)),
    Effect.orDie,
  );

  const answer = yield* client
    .execute(
      HttpClientRequest.post(new URL(CLIENT_MAINTENANCE_REAPPLY_PATH, deployment.url)).pipe(
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(ReapplyAnswer)),
      Effect.timeoutOrElse({
        duration: options.deadline ?? DEFAULT_DEADLINE,
        orElse: () => ReapplyUnanswered.make({ reason: "deadline" }),
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.flatMap(answered, unansweredReapply),
        SchemaError: () => ReapplyUnanswered.make({ reason: "undecodable" }),
      }),
    );

  return { stage: deployment.stage, ...answer };
});

const countsLine = (counts: ErasureCounts) =>
  `events ${counts.events}, receipts ${counts.receipts}, outbox ${counts.outbox}, scheduled ${counts.scheduled}, inbox ${counts.inbox}`;

const versionLine = (version: { readonly before: number; readonly after: number }) =>
  version.before === version.after
    ? `version: ${version.after}, not advanced`
    : `version: advanced from ${version.before} to ${version.after}`;

const authUserLines: Record<AuthUserDeletion, string> = {
  deleted: "; auth user deleted again, or already gone",
  "not-deletable": "; the auth user is not a client's and was not deleted, so report this output",
};

const reappliedLines = (reapplied: Reapplied) => {
  const confirmedLines =
    reapplied.confirmed === undefined
      ? []
      : [
          `confirmed: already erased through ${reapplied.confirmed} with no ledger entry; confirmed so the client can start over`,
        ];

  return [
    `stage: ${reapplied.stage}`,
    versionLine(reapplied.version),
    `entries: ${reapplied.reapplied.length}`,
    ...Array.map(reapplied.reapplied, (reappliedEntry) => {
      const kind = ReappliedErasure.match(reappliedEntry, {
        Case: (caseEntry) => caseEntry.mode,
        Deletion: () => "deletion",
        Churn: () => "workflow expiry",
      });

      const entry = `through ${reappliedEntry.through} (${kind}, recorded at ${DateTime.formatIso(reappliedEntry.recordedAt)})`;

      const authUser = ReappliedErasure.match(reappliedEntry, {
        Case: () => "",
        Deletion: (deletion) => (deletion.authUser === undefined ? "" : authUserLines[deletion.authUser]),
        Churn: () => "",
      });

      const erasedBy = Predicate.isTagged(reappliedEntry, "Churn")
        ? "CaseErasure erases it"
        : "CaseErasure erases and confirms it";

      const outcome = Match.valueTags(reappliedEntry.result, {
        Erased: (erased) => `${entry}: erased ${countsLine(erased.counts)}`,
        ReExpired: (reExpired) =>
          `${entry}: restored behind it or onto a different history, expired again through ${reExpired.through}; ${erasedBy}`,
        ReDeleted: (reDeleted) =>
          `${entry}: restored to before its deletion, deleted again through ${reDeleted.through}; CaseErasure erases it and deletes the auth user`,
        NothingToErase: (nothing) =>
          `${entry}: restored to before onboarding started, at version ${nothing.version}; nothing to erase`,
        BehindUnhandled: (behind) =>
          `${entry}: behind or on a different history, the workflow is ${behind.state} at version ${behind.version} and nothing was erased; reapply cannot settle this state, so report this output`,
        NotReapplied: () =>
          `${entry}: left as recorded by an Onboarding Worker that reapplies only account case entries; a restore may have brought back what it erased, so deploy the current release and run reapply again`,
      });

      return `${outcome}${authUser}`;
    }),
    ...confirmedLines,
  ];
};

type CaseClock = { readonly openedAt: DateTime.Utc; readonly reviewAt: DateTime.Utc; readonly expiresAt: DateTime.Utc };

const clockLines = (input: { readonly clock?: CaseClock | undefined }) =>
  input.clock === undefined
    ? []
    : [
        `opened at: ${DateTime.formatIso(input.clock.openedAt)}`,
        `review at: ${DateTime.formatIso(input.clock.reviewAt)}`,
        `expires at: ${DateTime.formatIso(input.clock.expiresAt)}`,
      ];

const inspectLines = (inspected: Inspected) => {
  const outcome = [`stage: ${inspected.stage}`, `outcome: ${inspected.diagnostic._tag}`];

  const resolution = (resolved: {
    readonly attempt: number;
    readonly reason: string;
    readonly at: DateTime.Utc;
    readonly clock?: CaseClock | undefined;
  }) => [
    ...outcome,
    `attempt: ${resolved.attempt}`,
    `reason: ${resolved.reason}`,
    `at: ${DateTime.formatIso(resolved.at)}`,
    ...clockLines(resolved),
  ];

  return Match.valueTags(inspected.diagnostic, {
    NotStarted: () => outcome,
    NotFinishing: () => outcome,
    Completed: (completed) => [...outcome, ...clockLines(completed)],
    Pending: (pending) => [...outcome, `attempt: ${pending.attempt}`, ...clockLines(pending)],
    ResolutionRequired: resolution,
    Abandoned: resolution,
    Expired: (expired) => [
      ...outcome,
      `case opened at: ${DateTime.formatIso(expired.caseOpenedAt)}`,
      `expired at: ${DateTime.formatIso(expired.expiredAt)}`,
    ],
    Deleted: (deleted) => [...outcome, `deletion requested at: ${DateTime.formatIso(deleted.requestedAt)}`],
  });
};

const receiptLines = (receipt: MaintenanceReceipt, receiptFile: string) => [
  `accepted: ${receipt.decision._tag}`,
  MaintenanceDecision.match(receipt.decision, {
    Retried: (retried) => `next attempt: ${retried.nextAttempt}`,
    Abandoned: (abandoned) => `abandoned attempt: ${abandoned.attempt}`,
  }),
  `decided at: ${DateTime.formatIso(receipt.decision.decidedAt)}`,
  `receipt: ${receiptFile}`,
];

const deletionLines = (receipt: DeletionReceipt, receiptFile: string) => [
  Match.value(receipt.outcome).pipe(
    Match.when("deleted", () => "accepted: deletion recorded"),
    Match.when("already-deleted", () => "accepted: deletion already recorded"),
    Match.exhaustive,
  ),
  `deletion requested at: ${DateTime.formatIso(receipt.requestedAt)}`,
  `receipt: ${receiptFile}`,
  "next: the workflow's erase and the auth user's deletion follow in the background; inspect shows Deleted",
];

const deploymentFile = Flag.String("deployment").pipe(
  Flag.withDescription("The non-secret JSON file with the stage's generated maintenance URL and its stage"),
);

const credentialFile = Flag.String("credential-file").pipe(
  Flag.withDescription("The file holding the owner's maintenance credential, kept mode 0600"),
);

const requestFile = Flag.String("request-file").pipe(Flag.withDescription("The protected request file"));

const reported = <A, E extends { readonly message: string }, R>(self: Effect.Effect<A, E, R>) =>
  Effect.tapError(self, (error) => Console.error(error.message));

const prepareCommand = Command.make(
  "prepare",
  {
    deploymentFile,
    target: Flag.String("target").pipe(Flag.withSchema(UserId), Flag.withDescription("The client's user id")),
    action: Flag.Literals("action", Action.literals).pipe(Flag.withDescription("retry or abandon")),
    expectedAttempt: Flag.Int("expected-attempt").pipe(
      Flag.withSchema(AccountWriteAttempt),
      Flag.withDescription("The attempt inspect reported as awaiting resolution"),
    ),
    requestFile,
  },
  Effect.fnUntraced(function* (options) {
    const request = yield* prepare(options).pipe(reported);

    yield* printed([
      `prepared: ${request.action} attempt ${request.expectedAttempt}`,
      `request: ${options.requestFile}`,
    ]);
  }),
).pipe(Command.withDescription("Mint one request id and write the request file, mode 0600. Sends nothing."));

const inspectCommand = Command.make(
  "inspect",
  {
    deploymentFile,
    targetFile: Flag.String("target-file").pipe(Flag.withDescription('A JSON file holding { "target": "<user id>" }')),
    credentialFile,
  },
  Effect.fnUntraced(function* (options) {
    const inspected = yield* inspect(options).pipe(Effect.interruptible, reported);

    yield* printed(inspectLines(inspected));
  }),
).pipe(Command.withDescription("Print one target's account write outcome. Records nothing."));

const reapplyCommand = Command.make(
  "reapply",
  {
    deploymentFile,
    targetFile: Flag.String("target-file").pipe(Flag.withDescription('A JSON file holding { "target": "<user id>" }')),
    credentialFile,
  },
  Effect.fnUntraced(function* (options) {
    const reapplied = yield* reapply(options).pipe(Effect.interruptible, reported);

    yield* printed(reappliedLines(reapplied));
  }),
).pipe(
  Command.withDescription(
    "Erase again what the stage's erasure ledger names for one target, after a restore. Safe to repeat. Exit 0 answered, 1 nothing sent, 4 no usable answer, 5 refused at the stage's entry.",
  ),
);

const sendCommand = Command.make(
  "send",
  {
    deploymentFile,
    requestFile,
    credentialFile,
    receiptFile: Flag.String("receipt-file").pipe(Flag.withDescription("Where to write the receipt, mode 0600")),
  },
  Effect.fnUntraced(function* (options) {
    const receipt = yield* send(options).pipe(reported);

    yield* printed(receiptLines(receipt, options.receiptFile));
  }),
).pipe(
  Command.withDescription(
    "Send the prepared request unchanged and save its receipt. Exit 0 accepted, 1 nothing sent, 2 not applied, 3 conflict, 4 unconfirmed, 5 refused at the stage's entry.",
  ),
);

const deleteCommand = Command.make(
  "delete",
  {
    target: Argument.String("user-id-or-email").pipe(
      Argument.withSchema(Schema.NonEmptyString),
      Argument.withDescription(
        "The client's user id or email address, after you have verified the requester is that client",
      ),
    ),
    deploymentFile,
    requestFile: Flag.String("request-file").pipe(
      Flag.withDescription(
        "The protected request file: written with a new request id if absent, resent unchanged if present",
      ),
    ),
    credentialFile,
    receiptFile: Flag.String("receipt-file").pipe(Flag.withDescription("Where to write the receipt, mode 0600")),
    confirm: Flag.String("confirm").pipe(
      Flag.optional,
      Flag.withDescription("The user id the preview printed. Without it and --stage, delete sends nothing"),
    ),
    stage: Flag.String("stage").pipe(
      Flag.optional,
      Flag.withDescription("The stage the preview printed, typed again to rule out a wrong deployment file"),
    ),
  },
  Effect.fnUntraced(function* (options) {
    const receipt = yield* deleteAccount(options).pipe(reported);

    yield* printed(deletionLines(receipt, options.receiptFile));
  }),
).pipe(
  Command.withDescription(
    "Delete one client's account: erase its onboarding history, then its auth user. Without --confirm and --stage it only previews the target and writes the request file; with them it sends that file. Run it again with the same request file to resend. Exit 0 accepted, 1 nothing sent, 2 not applied, 3 conflict, 4 unconfirmed, 5 refused at the stage's entry.",
  ),
);

/** Root `client-maintenance` CLI command with `prepare`, `inspect`, `send`, `delete`, and `reapply` subcommands. */
export const clientMaintenanceCommand = Command.make("client-maintenance").pipe(
  Command.withDescription(
    "Retry or abandon one client's stuck account write, delete a client's account, or erase a restored case again, through the stage's maintenance ingress.",
  ),
  Command.withSubcommands([prepareCommand, inspectCommand, sendCommand, deleteCommand, reapplyCommand]),
);
