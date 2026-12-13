import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { Internals } from "@alchemy.run/domain/Model";

import { AuthUserTarget } from "@pourover/auth/AuthRpcs";
import { EmailAddress } from "@pourover/mail";
import {
  type AccountResolution,
  AccountResolutionAuthority,
} from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { AccountResolutionGate } from "@pourover/onboarding/Client/AccountResolutionGate.middleware";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import {
  MaintenanceCommandId,
  MaintenanceCommandIdRefused,
} from "@pourover/onboarding/Client/MaintenanceCommandId.middleware";
import { MaintenanceDeletionAuthority } from "@pourover/onboarding/Client/MaintenanceDeletionAuthority.context";
import { MaintenanceDeletionGate } from "@pourover/onboarding/Client/MaintenanceDeletionGate.middleware";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "@pourover/onboarding/Client/MaintenanceRequestId";
import { CLIENT_MAINTENANCE_PATH, ClientMaintenanceApi } from "@pourover/onboarding/ClientMaintenanceApi.api";
import {
  CLIENT_MAINTENANCE_DELETION_PATH,
  ClientMaintenanceDeletionApi,
} from "@pourover/onboarding/ClientMaintenanceDeletionApi.api";
import {
  CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH,
  type DeletionAccount,
  DeletionPreview,
  DeletionPreviewRequest,
  DeletionTarget,
} from "@pourover/onboarding/ClientMaintenanceDeletionPreview";
import {
  CLIENT_MAINTENANCE_INSPECT_PATH,
  CaseDiagnostic,
  InspectRequest,
  diagnose,
} from "@pourover/onboarding/ClientMaintenanceInspection";
import {
  CLIENT_MAINTENANCE_REAPPLY_PATH,
  ReapplyAnswer,
  ReapplyRequest,
} from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientMaintenanceRefusal, MaintenanceDisabled } from "@pourover/onboarding/ClientMaintenanceRefusal";
import { UserId } from "@pourover/onboarding/UserId";

import { CaseReapply, type CaseReapplyService } from "../CaseStore.ts";
import { CaseTimings } from "../CaseTimings.ts";
import { withRequestBounds } from "../RequestBounds.ts";
import { AuthUserDirectory } from "./AuthUserDirectory.ts";
import { MaintenanceAdmission } from "./MaintenanceAdmission.ts";

const decodeRequestCommandId = Schema.decodeUnknownOption(
  Schema.Struct({ commandId: Schema.String, input: Schema.Struct({ requestId: MaintenanceRequestId }) }),
);

const ownCommandId = MaintenanceCommandId.of((effect, { payload }) =>
  Option.exists(
    decodeRequestCommandId(payload),
    ({ commandId, input }) => commandId === maintenanceCommandIdOf(input.requestId),
  )
    ? effect
    : Effect.fail(MaintenanceCommandIdRefused.make({})),
);

const decodeDeletionRequest = Schema.decodeUnknownOption(
  Schema.Struct({ target: UserId, input: Schema.Struct({ requestId: MaintenanceRequestId }) }),
);

const ownerDeletion = MaintenanceDeletionGate.of((effect, { payload }) =>
  Effect.logInfo("Client account deletion requested").pipe(
    Effect.annotateLogs(
      Option.match(decodeDeletionRequest(payload), {
        onNone: () => ({}),
        onSome: ({ target, input }) => ({ userId: target, requestId: input.requestId }),
      }),
    ),
    Effect.andThen(Effect.provideService(effect, MaintenanceDeletionAuthority, "maintenance")),
  ),
);

/** The pinned RPC HTTP client posts to its url plus a slash (effect src/rpc/RpcClient.ts:1170, src/http/HttpClientRequest.ts:630-640). */
const isRpcPath = (path: string) => (url: string) => url === path || url === `${path}/`;

const isResolutionPath = isRpcPath(CLIENT_MAINTENANCE_PATH);

const isDeletionPath = isRpcPath(CLIENT_MAINTENANCE_DELETION_PATH);

export const isMaintenancePath = (url: string) =>
  isResolutionPath(url) ||
  isDeletionPath(url) ||
  url === CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH ||
  url === CLIENT_MAINTENANCE_INSPECT_PATH ||
  url === CLIENT_MAINTENANCE_REAPPLY_PATH;

const encodeDiagnostic = HttpServerResponse.schemaJson(CaseDiagnostic);

const encodeReapplied = HttpServerResponse.schemaJson(ReapplyAnswer);

const encodePreview = HttpServerResponse.schemaJson(DeletionPreview);

const decodeEmail = Schema.decodeUnknownEffect(EmailAddress);

const authTargetOf = (target: DeletionTarget) =>
  DeletionTarget.match(target, {
    UserId: ({ userId }) => Effect.succeed(AuthUserTarget.cases.UserId.make({ userId })),
    Email: ({ email }) =>
      Effect.map(decodeEmail(email), (address) => AuthUserTarget.cases.Email.make({ email: Redacted.make(address) })),
  });

const encodeRefusal = Schema.encodeEffect(ClientMaintenanceRefusal);

const badRequest = () => Effect.succeed(HttpServerResponse.empty({ status: 400 }));

const refused = Effect.fnUntraced(function* (refusal: typeof ClientMaintenanceRefusal.Type) {
  // A refusal of the schema's own type always encodes; a failure stays the defect the synchronous encode threw.
  const body = yield* encodeRefusal(refusal).pipe(Effect.orDie);

  yield* Effect.logWarning("Client maintenance refused").pipe(Effect.annotateLogs({ reason: refusal._tag }));

  return HttpServerResponse.jsonUnsafe(
    body,
    Match.valueTags(refusal, {
      MaintenanceUnauthorized: () => ({ status: 401, headers: { "www-authenticate": "Bearer" } }),
      MaintenanceDisabled: () => ({ status: 403 }),
      MaintenanceUnavailable: () => ({ status: 503 }),
    }),
  );
});

/** `HttpServerRequest.modify` keeps the original `source` (effect src/http/HttpServerRequest.ts:553-563). */
const withoutCredentials = (request: HttpServerRequest.HttpServerRequest) =>
  HttpServerRequest.fromClientRequest(
    HttpClientRequest.post(request.url).pipe(
      HttpClientRequest.setBody(HttpBody.stream(request.stream, request.headers["content-type"])),
    ),
  );

/**
 * Domain gives the context an Api is built in to every RPC server it starts (@alchemy.run/domain src/Api.ts:1080-1097),
 * so the Api is built per request, for that request's admission.
 */
export const clientMaintenanceReceiver = Effect.gen(function* () {
  const admission = yield* MaintenanceAdmission;
  const internals = yield* Internals;
  const onboardings = yield* ClientOnboarding;
  const timings = yield* CaseTimings;
  const caseReapply = yield* CaseReapply;
  const directory = yield* AuthUserDirectory;

  const inspect = Effect.gen(function* () {
    const { target } = yield* HttpServerRequest.schemaBodyJson(InspectRequest);
    const state = yield* onboardings.get(target);

    return yield* encodeDiagnostic(diagnose(state, timings)).pipe(Effect.orDie);
  }).pipe(Effect.catchTags({ SchemaError: badRequest, HttpServerError: badRequest }));

  const reapplyUnavailable =
    (userId: UserId) =>
    ({ _tag: error }: Effect.Error<ReturnType<CaseReapplyService["reapply"]>>) =>
      Effect.logWarning("Client maintenance reapply unavailable").pipe(
        Effect.annotateLogs({ userId, error }),
        Effect.as(HttpServerResponse.empty({ status: 503 })),
      );

  const reapplyTo = Effect.fnUntraced(
    function* (target: UserId) {
      const answer = yield* caseReapply.reapply({ userId: target });

      return yield* encodeReapplied(answer).pipe(Effect.orDie);
    },
    (effect, target) =>
      effect.pipe(
        Effect.catchTags({
          CaseErasureLedgerUnavailable: reapplyUnavailable(target),
          AccountUpdateFailed: reapplyUnavailable(target),
          AccountWriteConfigurationFailed: reapplyUnavailable(target),
        }),
      ),
  );

  const reapply = Effect.gen(function* () {
    const { target } = yield* HttpServerRequest.schemaBodyJson(ReapplyRequest);

    return yield* reapplyTo(target);
  }).pipe(Effect.catchTags({ SchemaError: badRequest, HttpServerError: badRequest }));

  const resolved = Effect.fnUntraced(function* (userId: UserId, account: DeletionAccount) {
    const state = yield* onboardings.get(userId);
    const answer = DeletionPreview.cases.Resolved.make({ userId, account, state: diagnose(state, timings) });

    return yield* encodePreview(answer).pipe(Effect.orDie);
  });

  const preview = Effect.gen(function* () {
    const { target } = yield* HttpServerRequest.schemaBodyJson(DeletionPreviewRequest);
    const authTarget = yield* authTargetOf(target);
    const found = yield* directory.describe(authTarget);

    if (Option.isSome(found)) {
      return yield* resolved(found.value.userId, found.value.kind);
    }

    return yield* DeletionTarget.match(target, {
      UserId: ({ userId }) => resolved(userId, "missing"),
      Email: () => encodePreview(DeletionPreview.cases.NoUser.make({})).pipe(Effect.orDie),
    });
  }).pipe(
    Effect.catchTags({
      SchemaError: badRequest,
      HttpServerError: badRequest,
      AuthUserLookupUnavailable: () => Effect.succeed(HttpServerResponse.empty({ status: 503 })),
    }),
  );

  const served = <I, S, E, R>(
    api: Effect.Effect<
      { readonly fetch: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> },
      never,
      Internals | I | MaintenanceCommandId
    >,
    gate: Context.Key<I, S>,
    service: S,
  ) =>
    Effect.flatMap(
      Effect.updateContext(api, (_: Context.Context<never>) =>
        Context.make(Internals, internals).pipe(
          Context.add(gate, service),
          Context.add(MaintenanceCommandId, ownCommandId),
        ),
      ),
      ({ fetch }) => fetch,
    );

  const serveAdmitted = (authority: Extract<AccountResolution, "record">) =>
    served(
      ClientMaintenanceApi,
      AccountResolutionGate,
      AccountResolutionGate.of((effect) => Effect.provideService(effect, AccountResolutionAuthority, authority)),
    );

  const serveDeletion = served(ClientMaintenanceDeletionApi, MaintenanceDeletionGate, ownerDeletion);

  const fetch = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (!isMaintenancePath(request.url)) {
      return HttpServerResponse.empty({ status: 404 });
    }

    if (request.method !== "POST") {
      return HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } });
    }

    if (Headers.has(request.headers, "upgrade")) {
      return HttpServerResponse.empty({ status: 400 });
    }

    const admitted = yield* Effect.result(
      admission.admit({ authorization: Option.map(Headers.get(request.headers, "authorization"), Redacted.make) }),
    );

    if (Result.isFailure(admitted)) {
      return yield* refused(admitted.failure);
    }

    if (request.url === CLIENT_MAINTENANCE_INSPECT_PATH) {
      return yield* withRequestBounds(inspect, "application/json");
    }

    if (request.url === CLIENT_MAINTENANCE_REAPPLY_PATH) {
      return yield* withRequestBounds(reapply, "application/json");
    }

    if (request.url === CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH) {
      return yield* withRequestBounds(preview, "application/json");
    }

    if (isDeletionPath(request.url)) {
      return yield* withRequestBounds(serveDeletion).pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, withoutCredentials(request)),
      );
    }

    const { writers } = admitted.success;

    if (writers !== "record") {
      return yield* refused(MaintenanceDisabled.make({}));
    }

    return yield* withRequestBounds(serveAdmitted(writers)).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, withoutCredentials(request)),
    );
  });

  return { fetch };
});
