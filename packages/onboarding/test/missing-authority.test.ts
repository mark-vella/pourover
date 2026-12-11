import * as Context from "effect/Context";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";
import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { AccountCaseSeq, ErasedThrough } from "../src/Client/AccountCase.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import { AccountResolutionDisabled } from "../src/Client/AccountResolutionDisabled.rejection.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import { CaseReapplyAuthority } from "../src/Client/CaseReapplyAuthority.context.ts";
import { CaseReapplyRefused } from "../src/Client/CaseReapplyRefused.rejection.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { DeleteClientAccount } from "../src/Client/DeleteClientAccount.command.ts";
import { DeleteRestoredAccount } from "../src/Client/DeleteRestoredAccount.command.ts";
import { ExpireRestoredCase } from "../src/Client/ExpireRestoredCase.command.ts";
import { ExpireRestoredWorkflow } from "../src/Client/ExpireRestoredWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { MaintenanceDeletionAuthority } from "../src/Client/MaintenanceDeletionAuthority.context.ts";
import { MaintenanceDeletionRefused } from "../src/Client/MaintenanceDeletionRefused.rejection.ts";
import { MaintenanceRequestId } from "../src/Client/MaintenanceRequestId.ts";
import { RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { ResolveAccountResolution } from "../src/Client/ResolveAccountResolution.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import type { Profile } from "../src/Profile.ts";
import { UserId } from "../src/UserId.ts";

// A typed sender must provide every authority its command's middleware declares, so neither a story nor the aggregate
// client can send without one. The host still restores whatever context a command arrived with, and decide refuses
// one that lacks the authority. These cases hand the aggregate's kit such commands, as a host does.

type ModelHost = Effect.Success<ReturnType<(typeof Domain.Platform)["Service"]["model"]>>;

type AggregateKit = Parameters<ModelHost["aggregate"]>[1];

type HandleInput = Parameters<AggregateKit["handle"]>[0];

class OnboardingKit extends Context.Service<OnboardingKit, AggregateKit>()(
  "@pourover/onboarding/test/missing-authority.test/OnboardingKit",
) {}

class AggregateOnly extends Domain.Model("MissingAuthority", { aggregates: [ClientOnboarding] }) {}

const kitOf = Effect.fnUntraced(function* (layer: Layer.Layer<Domain.Platform | SecureRandom.SecureRandom>) {
  const kits: globalThis.Array<AggregateKit> = [];

  const capturing = Layer.effect(
    Domain.Platform,
    Effect.gen(function* () {
      const platform = yield* Domain.Platform;

      return Domain.Platform.of({
        ...platform,
        model: (hosted) =>
          Effect.map(platform.model(hosted), (host) => ({
            ...host,
            aggregate: (aggregate, kit) => {
              kits.push(kit);

              return host.aggregate(aggregate, kit);
            },
          })),
      });
    }),
  ).pipe(Layer.provide(layer));

  yield* Layer.build(AggregateOnly.layer(Layer.empty).pipe(Layer.provide(capturing), Layer.provide(layer)));

  const [kit] = kits;

  return yield* Option.match(Option.fromNullishOr(kit), {
    onNone: () => Effect.die("the platform hosted no aggregate"),
    onSome: Effect.succeed,
  });
});

const kitLayer = Layer.effect(OnboardingKit, kitOf(InMemory.make({ manual: true }).layer));

const at = (iso: string) => DateTime.makeUnsafe(iso);

const now = at("2026-12-01T09:00:00Z");

const target = UserId.make("u-sam");

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const needsTerms = ClientOnboardingState.cases.NeedsTerms.make({
  profile,
  generation: Generation.make(1),
  reminders: "active",
});

const finishing = (accountWrite: AccountWriteOutcome.AccountWriteOutcome) =>
  ClientOnboardingState.cases.Finishing.make({
    reminders: "active",
    profile,
    termsAcceptedAt: at("2026-10-27T09:00:00Z"),
    submittedAt: at("2026-10-27T10:00:00Z"),
    accountWrite,
  });

const resolutionRequired = finishing(
  AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
    attempt: AccountWriteOutcome.firstAttempt,
    reason: "missing-user",
    at: at("2026-10-27T10:00:05Z"),
  }),
);

const churned = ClientOnboardingState.cases.Churned.make({
  churnedAt: at("2026-11-27T09:00:00Z"),
  resume: ClientOnboardingState.cases.NeedsProfile.make({
    startedAt: at("2026-10-27T08:30:00Z"),
    generation: Generation.make(1),
    reminders: "active",
  }),
});

const requestId = MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const encodeState = Schema.encodeEffect(Schema.toCodecJson(ClientOnboardingState));

const record = { [AccountResolutionAuthority.key]: "record" };

const retryAuthority = { [AccountResolutionAuthority.key]: "retry" };

const maintenance = { [MaintenanceDeletionAuthority.key]: "maintenance" };

const reapply = { [CaseReapplyAuthority.key]: "reapply" };

const asSam = { [CurrentActor.key]: { userId: "u-sam", role: "client", status: "created" } };

const decodeRejection = Schema.decodeUnknownEffect(
  Schema.toCodecJson(Schema.Union([AccountResolutionDisabled, CaseReapplyRefused, MaintenanceDeletionRefused])),
);

const handledWith = Effect.fnUntraced(function* <C extends Schema.Top>(
  state: ClientOnboardingState,
  params: {
    readonly command: C;
    readonly sent: C["Type"];
    readonly context: HandleInput["context"];
  },
) {
  const { command, sent, context } = params;
  const kit = yield* OnboardingKit;
  const encodedState = yield* encodeState(state);
  const encodedCommand = yield* Function.pipe(sent, Schema.encodeUnknownEffect(Schema.toCodecJson(command)));

  const handled = yield* kit.handle({
    id: target,
    state: encodedState,
    version: 2,
    command: encodedCommand,
    commandId: "missing-authority",
    context,
    now: DateTime.toEpochMillis(now),
  });

  return yield* Match.valueTags(handled, {
    Rejected: (rejected) => decodeRejection(rejected.rejection),
    Accepted: (accepted) => Effect.succeed(accepted.events.length),
  });
});

describe("a command that arrives without the authority its middleware provides", () => {
  it.layer(kitLayer)((kit) => {
    kit.effect("is refused every account resolution, as is one whose authority is not record", () =>
      Effect.gen(function* () {
        const missingUser = RequireAccountResolution.make({
          userId: target,
          attempt: AccountWriteOutcome.firstAttempt,
          reason: "missing-user",
        });

        const retry = ResolveAccountResolution.make({
          userId: target,
          action: "retry",
          attempt: AccountWriteOutcome.firstAttempt,
          requestId,
        });

        const pending = finishing(AccountWriteOutcome.pendingFirstAttempt);

        const handled = yield* Effect.all(
          {
            requireWithout: handledWith(pending, { command: RequireAccountResolution, sent: missingUser, context: {} }),
            requireAsRetry: handledWith(pending, {
              command: RequireAccountResolution,
              sent: missingUser,
              context: retryAuthority,
            }),
            requireAsRecord: handledWith(pending, {
              command: RequireAccountResolution,
              sent: missingUser,
              context: record,
            }),
            resolveWithout: handledWith(resolutionRequired, {
              command: ResolveAccountResolution,
              sent: retry,
              context: {},
            }),
            resolveAsRecord: handledWith(resolutionRequired, {
              command: ResolveAccountResolution,
              sent: retry,
              context: record,
            }),
          },
          { concurrency: 1 },
        );

        expect(handled).toStrictEqual({
          requireWithout: AccountResolutionDisabled.make({}),
          requireAsRetry: AccountResolutionDisabled.make({}),
          requireAsRecord: 1,
          resolveWithout: AccountResolutionDisabled.make({}),
          resolveAsRecord: 1,
        });
      }),
    );

    kit.effect("is refused a client account deletion, a client's own session included", () =>
      Effect.gen(function* () {
        const deletion = DeleteClientAccount.make({ userId: target, requestId });

        const handled = yield* Effect.all(
          {
            without: handledWith(needsTerms, { command: DeleteClientAccount, sent: deletion, context: {} }),
            asClient: handledWith(needsTerms, { command: DeleteClientAccount, sent: deletion, context: asSam }),
            asMaintenance: handledWith(needsTerms, {
              command: DeleteClientAccount,
              sent: deletion,
              context: maintenance,
            }),
          },
          { concurrency: 1 },
        );

        expect(handled).toStrictEqual({
          without: MaintenanceDeletionRefused.make({}),
          asClient: MaintenanceDeletionRefused.make({}),
          asMaintenance: 1,
        });
      }),
    );

    kit.effect("is refused every reapply command, even with the maintenance deletion or resolution authority", () =>
      Effect.gen(function* () {
        const deleteRestored = DeleteRestoredAccount.make({ userId: target, requestedAt: at("2026-11-02T09:00:00Z") });

        const expireRestored = ExpireRestoredCase.make({
          userId: target,
          openedSeq: AccountCaseSeq.make(5),
          openedAt: at("2026-10-27T10:00:05Z"),
        });

        const expireWorkflow = ExpireRestoredWorkflow.make({ userId: target, through: ErasedThrough.make(3) });

        const handled = yield* Effect.all(
          {
            deleteWithout: handledWith(needsTerms, {
              command: DeleteRestoredAccount,
              sent: deleteRestored,
              context: {},
            }),
            deleteAsMaintenance: handledWith(needsTerms, {
              command: DeleteRestoredAccount,
              sent: deleteRestored,
              context: maintenance,
            }),
            deleteAsReapply: handledWith(needsTerms, {
              command: DeleteRestoredAccount,
              sent: deleteRestored,
              context: reapply,
            }),
            expireCaseWithout: handledWith(needsTerms, {
              command: ExpireRestoredCase,
              sent: expireRestored,
              context: {},
            }),
            expireCaseAsRecord: handledWith(needsTerms, {
              command: ExpireRestoredCase,
              sent: expireRestored,
              context: record,
            }),
            expireCaseAsReapply: handledWith(needsTerms, {
              command: ExpireRestoredCase,
              sent: expireRestored,
              context: reapply,
            }),
            expireWorkflowWithout: handledWith(churned, {
              command: ExpireRestoredWorkflow,
              sent: expireWorkflow,
              context: {},
            }),
            expireWorkflowAsReapply: handledWith(churned, {
              command: ExpireRestoredWorkflow,
              sent: expireWorkflow,
              context: reapply,
            }),
          },
          { concurrency: 1 },
        );

        expect(handled).toStrictEqual({
          deleteWithout: CaseReapplyRefused.make({}),
          deleteAsMaintenance: CaseReapplyRefused.make({}),
          deleteAsReapply: 1,
          expireCaseWithout: CaseReapplyRefused.make({}),
          expireCaseAsRecord: CaseReapplyRefused.make({}),
          expireCaseAsReapply: 1,
          expireWorkflowWithout: CaseReapplyRefused.make({}),
          expireWorkflowAsReapply: 1,
        });
      }),
    );
  });
});
