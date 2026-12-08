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
  url.hostname === "localhost" || String.endsWith(".localhost")(url.hostname) || url.hostname === "127.0.0.1";

const Deployment = Schema.Struct({ url: Schema.URLFromString, stage: Schema.NonEmptyString });

type Deployment = typeof Deployment.Type;

const Action = Schema.Literals(["retry", "abandon"]);

type Action = typeof Action.Type;

export const MaintenanceRequestFile = Schema.Struct({
  version: Schema.Literal(1),
  stage: Schema.NonEmptyString,
  target: UserId,
  action: Action,
  expectedAttempt: AccountWriteAttempt,
  requestId: MaintenanceRequestId,
  commandId: Schema.String,
});

export type MaintenanceRequestFile = typeof MaintenanceRequestFile.Type;

export const MaintenanceReceipt = Schema.Struct({
  ...MaintenanceRequestFile.fields,
  stream: Schema.String,
  streamVersion: Schema.Int,
  decision: MaintenanceDecision,
});

export type MaintenanceReceipt = typeof MaintenanceReceipt.Type;

const DeletionRequestFile = Schema.Struct({
  version: Schema.Literal(1),
  stage: Schema.NonEmptyString,
  target: UserId,
  operation: Schema.Literal("delete"),
  requestId: MaintenanceRequestId,
  commandId: Schema.String,
});

type DeletionRequestFile = typeof DeletionRequestFile.Type;

const DeletionReceipt = Schema.Struct({
  ...DeletionRequestFile.fields,
  stream: Schema.String,
  streamVersion: Schema.Int,
  outcome: DeletionOutcome,
  requestedAt: Schema.DateTimeUtc,
});

type DeletionReceipt = typeof DeletionReceipt.Type;

const decodeTargetFile = Schema.decodeUnknownEffect(Schema.fromJsonString(InspectRequest));

const encodeInspectRequest = Schema.encodeEffect(Schema.fromJsonString(InspectRequest));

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
  { reason: Schema.Literals(["transport", "deadline", "undecodable"]) },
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
  { reason: Schema.Literals(["transport", "deadline", "undecodable"]) },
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
  { reason: Schema.Literals(["transport", "deadline", "undecodable"]) },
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

export const MaintenanceHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit)({ redirect: "manual" })),
);

const DEFAULT_DEADLINE = Duration.seconds(20);

const readJsonFile = Effect.fnUntraced(function* <A>(
  file: LocalInputInvalid["file"],
  path: string,
  decode: (text: string) => Effect.Effect<A, Schema.SchemaError>,
) {
  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(path)
    .pipe(Effect.mapError(() => LocalInputInvalid.make({ file, path, reason: "unreadable" })));

  return yield* decode(text).pipe(Effect.mapError(() => LocalInputInvalid.make({ file, path, reason: "malformed" })));
});

const decodeDeployment = Schema.decodeUnknownEffect(Schema.fromJsonString(Deployment));

const readDeployment = Effect.fnUntraced(function* (path: string) {
  const deployment = yield* readJsonFile("deployment", path, decodeDeployment);
  const { protocol } = deployment.url;

  if (protocol !== "https:" && !(protocol === "http:" && isLoopback(deployment.url))) {
    return yield* LocalInputInvalid.make({ file: "deployment", path, reason: "insecure-url" });
  }

  return deployment;
});

const Credential = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/));

const readCredential = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(path)
    .pipe(Effect.mapError(() => LocalInputInvalid.make({ file: "credential", path, reason: "unreadable" })));

  const token = yield* Schema.decodeEffect(Credential)(String.trim(text)).pipe(
    Effect.mapError(() => LocalInputInvalid.make({ file: "credential", path, reason: "malformed" })),
  );

  return Redacted.make(token);
});

const RequestFileJson = MaintenanceRequestFile.pipe(Schema.toCodecJson, Schema.fromJsonString);

const ReceiptJson = MaintenanceReceipt.pipe(Schema.toCodecJson, Schema.fromJsonString);

const decodeRequestFile = Schema.decodeUnknownEffect(RequestFileJson);

const DeletionRequestJson = DeletionRequestFile.pipe(Schema.toCodecJson, Schema.fromJsonString);

const DeletionReceiptJson = DeletionReceipt.pipe(Schema.toCodecJson, Schema.fromJsonString);

type RequestFile = {
  readonly stage: string;
  readonly requestId: MaintenanceRequestId;
  readonly commandId: string;
};

const readRequest = Effect.fnUntraced(function* <A extends RequestFile>(
  path: string,
  deployment: Deployment,
  decode: (text: string) => Effect.Effect<A, Schema.SchemaError>,
) {
  const request = yield* readJsonFile("request", path, decode);

  if (request.commandId !== maintenanceCommandIdOf(request.requestId)) {
    return yield* LocalInputInvalid.make({ file: "request", path, reason: "command-id-mismatch" });
  }

  if (request.stage !== deployment.stage) {
    return yield* LocalInputInvalid.make({ file: "request", path, reason: "stage-mismatch" });
  }

  return request;
});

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
  const requestId = yield* Schema.decodeEffect(MaintenanceRequestId)(minted).pipe(Effect.orDie);

  const request = MaintenanceRequestFile.make({
    version: 1,
    stage: deployment.stage,
    target: options.target,
    action: options.action,
    expectedAttempt: options.expectedAttempt,
    requestId,
    commandId: maintenanceCommandIdOf(requestId),
  });

  const text = yield* Schema.encodeEffect(RequestFileJson)(request).pipe(Effect.orDie);

  const refused = (reason: "exists" | "unwritable") => () =>
    Effect.fail(LocalInputInvalid.make({ file: "request", path: options.requestFile, reason }));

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

const decodeRefusal = Schema.decodeUnknownEffect(ClientMaintenanceRefusal);

const answerOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(decodeRefusal),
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
    None: () => Effect.fail(MaintenanceUnconfirmed.make({ reason: "transport" })),
    Status: ({ status }) =>
      Effect.fail(MaintenanceUnconfirmed.make({ reason: status === 200 ? "undecodable" : "transport" })),
    Refusal: ({ refusal }) => Effect.fail(MaintenanceRefusedAtEntry.make({ refusal: refusal._tag })),
  });

const unansweredInspect = (answer: Answer): Effect.Effect<never, InspectRefused | InspectUnanswered> =>
  Answer.$match(answer, {
    None: () => Effect.fail(InspectUnanswered.make({ reason: "transport" })),
    Status: ({ status }) =>
      Effect.fail(InspectUnanswered.make({ reason: status === 200 ? "undecodable" : "transport" })),
    Refusal: ({ refusal }) => Effect.fail(InspectRefused.make({ refusal: refusal._tag })),
  });

const unansweredReapply = (answer: Answer): Effect.Effect<never, ReapplyRefused | ReapplyUnanswered> =>
  Answer.$match(answer, {
    None: () => Effect.fail(ReapplyUnanswered.make({ reason: "transport" })),
    Status: ({ status }) =>
      Effect.fail(ReapplyUnanswered.make({ reason: status === 200 ? "undecodable" : "transport" })),
    Refusal: ({ refusal }) => Effect.fail(ReapplyRefused.make({ refusal: refusal._tag })),
  });

export type SendOptions = {
  readonly deploymentFile: string;
  readonly requestFile: string;
  readonly credentialFile: string;
  readonly receiptFile: string;
  readonly deadline?: Duration.Duration;
};

const isTargetStream = (target: UserId, stream: string, version: number) =>
  stream === `ClientOnboarding/${target}` && Number.isInteger(version) && version >= 1;

const receiptOf = Effect.fnUntraced(function* (
  request: MaintenanceRequestFile,
  stream: string,
  version: number,
  decision: typeof MaintenanceDecision.Type,
) {
  if (!isTargetStream(request.target, stream, version) || decision.requestId !== request.requestId) {
    return yield* MaintenanceUnconfirmed.make({ reason: "mismatched-receipt" });
  }

  const sameDecision = MaintenanceDecision.match(decision, {
    Retried: ({ nextAttempt }) => request.action === "retry" && nextAttempt === request.expectedAttempt + 1,
    Abandoned: ({ attempt }) => request.action === "abandon" && attempt === request.expectedAttempt,
  });

  if (!sameDecision) {
    return yield* MaintenanceRequestConflict.make({ decision });
  }

  return MaintenanceReceipt.make({ ...request, stream, streamVersion: version, decision });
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
  const request = yield* readRequest(options.requestFile, deployment, decodeRequestFile);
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

const unconfirmed = (reason: MaintenanceUnconfirmed["reason"]) => Effect.fail(MaintenanceUnconfirmed.make({ reason }));

const notApplied = (rejection: MaintenanceNotApplied["rejection"]) =>
  Effect.fail(MaintenanceNotApplied.make({ rejection }));

const refusedCommandId = () => Effect.fail(MaintenanceRefusedAtEntry.make({ refusal: "MaintenanceCommandIdRefused" }));

const reusedRequest = ({ commandId }: Domain.CommandIdReused) =>
  Effect.fail(MaintenanceRequestReused.make({ commandId }));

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

  const receipt = yield* receiptOf(request, answer.stream, answer.version, answer.reply.decision);
  const text = yield* Schema.encodeEffect(ReceiptJson)(receipt).pipe(Effect.orDie);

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
  readonly deadline?: Duration.Duration;
};

const decodeDeletionRequest = Schema.decodeUnknownEffect(DeletionRequestJson);

/** Better Auth's default ids are `[a-zA-Z0-9]` only (@better-auth/core dist/utils/id.mjs:3-5), so an `@` names an address. */
const deletionTargetOf = (target: string) => {
  if (!String.includes("@")(target)) {
    return Effect.succeed(DeletionTarget.cases.UserId.make({ userId: UserId.make(target) }));
  }

  return Schema.is(EmailAddress)(target)
    ? Effect.succeed(DeletionTarget.cases.Email.make({ email: target }))
    : Effect.fail(DeletionNotSent.make({ reason: "not-an-address" }));
};

const unansweredPreview = (answer: Answer): Effect.Effect<never, PreviewRefused | PreviewUnanswered> =>
  Answer.$match(answer, {
    None: () => Effect.fail(PreviewUnanswered.make({ reason: "transport" })),
    Status: ({ status }) =>
      Effect.fail(PreviewUnanswered.make({ reason: status === 200 ? "undecodable" : "transport" })),
    Refusal: ({ refusal }) => Effect.fail(PreviewRefused.make({ refusal: refusal._tag })),
  });

const encodePreviewRequest = Schema.encodeEffect(Schema.fromJsonString(DeletionPreviewRequest));

const previewLines = (deployment: Deployment, preview: DeletionPreview) => [
  `stage: ${deployment.stage}`,
  `ingress: ${deployment.url.host}`,
  ...DeletionPreview.match(preview, {
    Resolved: ({ userId, account, state }) => [`target: ${userId}`, `account: ${account}`, `state: ${state._tag}`],
    NoUser: () => ["target: none", "account: missing", "state: none"],
  }),
];

const deletableTarget = (preview: DeletionPreview) =>
  DeletionPreview.match(preview, {
    NoUser: () => Effect.fail(DeletionNotSent.make({ reason: "nothing-to-delete" })),
    Resolved: ({ userId, account, state }) => {
      if (account === "not-client") {
        return Effect.fail(DeletionNotSent.make({ reason: "not-client" }));
      }

      const workflowLeft = !Predicate.isTagged(state, "NotStarted") && !Predicate.isTagged(state, "Deleted");

      return account === "missing" && !workflowLeft
        ? Effect.fail(DeletionNotSent.make({ reason: "nothing-to-delete" }))
        : Effect.succeed(userId);
    },
  });

const deletionRequest = Effect.fnUntraced(function* (options: DeleteOptions, deployment: Deployment, target: UserId) {
  const fs = yield* FileSystem.FileSystem;
  const secureRandom = yield* SecureRandom.SecureRandom;

  const saved = yield* fs
    .exists(options.requestFile)
    .pipe(
      Effect.mapError(() =>
        LocalInputInvalid.make({ file: "request", path: options.requestFile, reason: "unreadable" }),
      ),
    );

  if (saved) {
    const request = yield* readRequest(options.requestFile, deployment, decodeDeletionRequest);

    if (request.target !== target) {
      return yield* LocalInputInvalid.make({ file: "request", path: options.requestFile, reason: "target-mismatch" });
    }

    return request;
  }

  const minted = yield* secureRandom.uuidV4();
  const requestId = yield* Schema.decodeEffect(MaintenanceRequestId)(minted).pipe(Effect.orDie);

  const request = DeletionRequestFile.make({
    version: 1,
    stage: deployment.stage,
    target,
    operation: "delete",
    requestId,
    commandId: maintenanceCommandIdOf(requestId),
  });

  const text = yield* Schema.encodeEffect(DeletionRequestJson)(request).pipe(Effect.orDie);

  const refused = (reason: "exists" | "unwritable") => () =>
    Effect.fail(LocalInputInvalid.make({ file: "request", path: options.requestFile, reason }));

  yield* fs
    .writeFileString(options.requestFile, `${text}\n`, { flag: "wx", mode: 0o600 })
    .pipe(Effect.catchReason("PlatformError", "AlreadyExists", refused("exists"), refused("unwritable")));

  return request;
});

const confirmation = (options: DeleteOptions, deployment: Deployment, target: UserId) => {
  if (Option.isNone(options.confirm) || Option.isNone(options.stage)) {
    return Effect.fail(DeletionNotSent.make({ reason: "unconfirmed" }));
  }

  if (options.confirm.value !== target) {
    return Effect.fail(DeletionNotSent.make({ reason: "confirm-mismatch" }));
  }

  return options.stage.value === deployment.stage
    ? Effect.void
    : Effect.fail(DeletionNotSent.make({ reason: "stage-mismatch" }));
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
  const body = yield* encodePreviewRequest({ target }).pipe(Effect.orDie);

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
        orElse: () => Effect.fail(PreviewUnanswered.make({ reason: "deadline" })),
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.flatMap(answered, unansweredPreview),
        SchemaError: () => Effect.fail(PreviewUnanswered.make({ reason: "undecodable" })),
      }),
      Effect.interruptible,
    );

  yield* printed(previewLines(deployment, preview));

  const userId = yield* deletableTarget(preview);
  const request = yield* deletionRequest(options, deployment, userId);

  yield* confirmation(options, deployment, userId);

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
    );

  if (!isTargetStream(request.target, answer.stream, answer.version)) {
    return yield* MaintenanceUnconfirmed.make({ reason: "mismatched-receipt" });
  }

  const receipt = DeletionReceipt.make({
    ...request,
    stream: answer.stream,
    streamVersion: answer.version,
    outcome: answer.reply.outcome,
    requestedAt: answer.reply.requestedAt,
  });

  const text = yield* Schema.encodeEffect(DeletionReceiptJson)(receipt).pipe(Effect.orDie);

  yield* writeProtected(options.receiptFile, `${text}\n`).pipe(
    Effect.mapError(() => MaintenanceUnconfirmed.make({ reason: "receipt-not-saved" })),
  );

  return receipt;
}, Effect.scoped);

type InspectOptions = {
  readonly deploymentFile: string;
  readonly targetFile: string;
  readonly credentialFile: string;
  readonly deadline?: Duration.Duration;
};

type Inspected = { readonly stage: string; readonly diagnostic: CaseDiagnostic };

const inspect = Effect.fn("ClientMaintenance.inspect")(function* (
  options: InspectOptions,
): Effect.fn.Return<Inspected, LocalInputInvalid | InspectRefused | InspectUnanswered, CliServices> {
  const deployment = yield* readDeployment(options.deploymentFile);
  const { target } = yield* readJsonFile("target", options.targetFile, decodeTargetFile);
  const credential = yield* readCredential(options.credentialFile);
  const { client, answered } = yield* authorizedClient(credential);

  const body = yield* encodeInspectRequest({ target }).pipe(Effect.orDie);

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
        orElse: () => Effect.fail(InspectUnanswered.make({ reason: "deadline" })),
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.flatMap(answered, unansweredInspect),
        SchemaError: () => Effect.fail(InspectUnanswered.make({ reason: "undecodable" })),
      }),
    );

  return { stage: deployment.stage, diagnostic: response };
});

type Reapplied = { readonly stage: string } & ReapplyAnswer;

const encodeReapplyRequest = Schema.encodeEffect(Schema.fromJsonString(ReapplyRequest));

const reapply = Effect.fn("ClientMaintenance.reapply")(function* (
  options: InspectOptions,
): Effect.fn.Return<Reapplied, LocalInputInvalid | ReapplyRefused | ReapplyUnanswered, CliServices> {
  const deployment = yield* readDeployment(options.deploymentFile);
  const { target } = yield* readJsonFile("target", options.targetFile, decodeTargetFile);
  const credential = yield* readCredential(options.credentialFile);
  const { client, answered } = yield* authorizedClient(credential);

  const body = yield* encodeReapplyRequest({ target }).pipe(Effect.orDie);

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
        orElse: () => Effect.fail(ReapplyUnanswered.make({ reason: "deadline" })),
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.flatMap(answered, unansweredReapply),
        SchemaError: () => Effect.fail(ReapplyUnanswered.make({ reason: "undecodable" })),
      }),
    );

  return { stage: deployment.stage, ...answer };
});

const countsLine = (counts: ErasureCounts) =>
  `events ${counts.events}, receipts ${counts.receipts}, outbox ${counts.outbox}, scheduled ${counts.scheduled}, inbox ${counts.inbox}`;

const versionLine = ({ before, after }: ReapplyAnswer["version"]) =>
  before === after ? `version: ${after}, not advanced` : `version: advanced from ${before} to ${after}`;

const authUserLines: Record<AuthUserDeletion, string> = {
  deleted: "; auth user deleted again, or already gone",
  "not-deletable": "; the auth user is not a client's and was not deleted, so report this output",
};

const reappliedLines = ({ stage, version: workflow, reapplied, confirmed }: Reapplied) => {
  const confirmedLines =
    confirmed === undefined
      ? []
      : [`confirmed: already erased through ${confirmed} with no ledger entry; confirmed so the client can start over`];

  return [
    `stage: ${stage}`,
    versionLine(workflow),
    `entries: ${reapplied.length}`,
    ...Array.map(reapplied, (reappliedEntry) => {
      const { through, recordedAt, result } = reappliedEntry;

      const kind = ReappliedErasure.match(reappliedEntry, {
        Case: ({ mode }) => mode,
        Deletion: () => "deletion",
        Churn: () => "workflow expiry",
      });

      const entry = `through ${through} (${kind}, recorded at ${DateTime.formatIso(recordedAt)})`;

      const authUser = ReappliedErasure.match(reappliedEntry, {
        Case: () => "",
        Deletion: ({ authUser: deleted }) => (deleted === undefined ? "" : authUserLines[deleted]),
        Churn: () => "",
      });

      const erasedBy = Predicate.isTagged(reappliedEntry, "Churn")
        ? "CaseErasure erases it"
        : "CaseErasure erases and confirms it";

      const outcome = Match.valueTags(result, {
        Erased: ({ counts }) => `${entry}: erased ${countsLine(counts)}`,
        ReExpired: ({ through: expiredThrough }) =>
          `${entry}: restored behind it or onto a different history, expired again through ${expiredThrough}; ${erasedBy}`,
        ReDeleted: ({ through: deletedThrough }) =>
          `${entry}: restored to before its deletion, deleted again through ${deletedThrough}; CaseErasure erases it and deletes the auth user`,
        NothingToErase: ({ version }) =>
          `${entry}: restored to before onboarding started, at version ${version}; nothing to erase`,
        BehindUnhandled: ({ version, state }) =>
          `${entry}: behind or on a different history, the workflow is ${state} at version ${version} and nothing was erased; reapply cannot settle this state, so report this output`,
        NotReapplied: () =>
          `${entry}: left as recorded by an Onboarding Worker that reapplies only account case entries; a restore may have brought back what it erased, so deploy the current release and run reapply again`,
      });

      return `${outcome}${authUser}`;
    }),
    ...confirmedLines,
  ];
};

type CaseClock = { readonly openedAt: DateTime.Utc; readonly reviewAt: DateTime.Utc; readonly expiresAt: DateTime.Utc };

const clockLines = ({ clock }: { readonly clock?: CaseClock }) =>
  clock === undefined
    ? []
    : [
        `opened at: ${DateTime.formatIso(clock.openedAt)}`,
        `review at: ${DateTime.formatIso(clock.reviewAt)}`,
        `expires at: ${DateTime.formatIso(clock.expiresAt)}`,
      ];

const inspectLines = ({ stage, diagnostic }: Inspected) => {
  const outcome = [`stage: ${stage}`, `outcome: ${diagnostic._tag}`];

  const resolution = (resolved: { attempt: number; reason: string; at: DateTime.Utc; clock?: CaseClock }) => [
    ...outcome,
    `attempt: ${resolved.attempt}`,
    `reason: ${resolved.reason}`,
    `at: ${DateTime.formatIso(resolved.at)}`,
    ...clockLines(resolved),
  ];

  return Match.valueTags(diagnostic, {
    NotStarted: () => outcome,
    NotFinishing: () => outcome,
    Completed: (completed) => [...outcome, ...clockLines(completed)],
    Pending: (pending) => [...outcome, `attempt: ${pending.attempt}`, ...clockLines(pending)],
    ResolutionRequired: resolution,
    Abandoned: resolution,
    Expired: ({ caseOpenedAt, expiredAt }) => [
      ...outcome,
      `case opened at: ${DateTime.formatIso(caseOpenedAt)}`,
      `expired at: ${DateTime.formatIso(expiredAt)}`,
    ],
    Deleted: ({ requestedAt }) => [...outcome, `deletion requested at: ${DateTime.formatIso(requestedAt)}`],
  });
};

const receiptLines = (receipt: MaintenanceReceipt, receiptFile: string) => [
  `accepted: ${receipt.decision._tag}`,
  MaintenanceDecision.match(receipt.decision, {
    Retried: ({ nextAttempt }) => `next attempt: ${nextAttempt}`,
    Abandoned: ({ attempt }) => `abandoned attempt: ${attempt}`,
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

export const clientMaintenanceCommand = Command.make("client-maintenance").pipe(
  Command.withDescription(
    "Retry or abandon one client's stuck account write, delete a client's account, or erase a restored case again, through the stage's maintenance ingress.",
  ),
  Command.withSubcommands([prepareCommand, inspectCommand, sendCommand, deleteCommand, reapplyCommand]),
);
