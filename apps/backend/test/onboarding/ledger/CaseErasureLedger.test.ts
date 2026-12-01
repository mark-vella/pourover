import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as TestClock from "effect/testing/TestClock";

import { expect, it } from "@effect/vitest";

import { AccountCaseSeq, ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";
import { UserId } from "@pourover/onboarding/UserId";

import { CaseErasureLedger, type CaseErasureLedgerCall } from "../../../src/onboarding/ledger/CaseErasureLedger.ts";
import { withLogLines } from "../../support/withLogLines.ts";

const unreachable: CaseErasureLedgerCall = () =>
  Effect.fail(
    RpcClientError.RpcClientError.make({
      reason: RpcClientError.RpcClientDefect.make({ message: "binding missing", cause: null }),
    }),
  );

const silent: CaseErasureLedgerCall = () => Effect.never;

const erasure = CaseErasureRequest.cases.Case.make({
  userId: UserId.make("u-sam"),
  through: ErasedThrough.make(8),
  openedSeq: AccountCaseSeq.make(5),
  openedAt: DateTime.makeUnsafe("2026-10-27T10:00:05Z"),
  mode: "unresolved",
});

it.effect("logs which failure made a record unavailable when the object cannot be reached", () =>
  Effect.gen(function* () {
    const ledger = yield* CaseErasureLedger.make(Effect.succeed(unreachable));
    const { result, lines } = yield* withLogLines(ledger.record(erasure).pipe(Effect.flip));

    expect({ failure: result._tag, lines }).toStrictEqual({
      failure: "CaseErasureLedgerUnavailable",
      lines: [
        'level=WARN message="Case erasure ledger call failed" operation=RecordErasure userId=u-sam error=RpcClientError',
      ],
    });
  }),
);

it.effect("logs a listing that got no answer within its deadline as a timeout", () =>
  Effect.gen(function* () {
    const ledger = yield* CaseErasureLedger.make(Effect.succeed(silent));

    const fiber = yield* ledger
      .entries({ userId: UserId.make("u-sam") })
      .pipe(Effect.flip, withLogLines, Effect.forkChild);

    yield* TestClock.adjust("4 seconds");
    const { result, lines } = yield* Fiber.join(fiber);

    expect({ failure: result._tag, lines }).toStrictEqual({
      failure: "CaseErasureLedgerUnavailable",
      lines: [
        'level=WARN message="Case erasure ledger call failed" operation=ListErasures userId=u-sam error=TimeoutError',
      ],
    });
  }),
);
