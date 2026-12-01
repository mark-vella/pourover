import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { expect } from "@effect/vitest";

import { type GrantSession, GrantSqlFailed } from "@pourover/backend/auth/GrantSql";

type HeldOutcome = { readonly select1: string; readonly protectedRead: string };

export type FreshLogin =
  | ({ readonly connected: true } & HeldOutcome)
  | { readonly connected: false; readonly phase: string; readonly sqlstate: string | null };

export const freshLogin = <E, R>(session: Effect.Effect<HeldOutcome, E | GrantSqlFailed, R>) =>
  session.pipe(
    Effect.map((outcome): FreshLogin => ({ connected: true, ...outcome })),
    Effect.catchCause((cause) => {
      const [only, ...others] = cause.reasons;

      const failure =
        only !== undefined && Cause.isFailReason(only)
          ? Schema.decodeUnknownOption(GrantSqlFailed)(only.error)
          : Option.none();

      return only !== undefined &&
        others.length === 0 &&
        Option.isSome(failure) &&
        failure.value.phase === "connect" &&
        failure.value.sqlstate === "28P01"
        ? Effect.succeed<FreshLogin>({ connected: false, phase: "connect", sqlstate: "28P01" })
        : Effect.failCause(cause);
    }),
  );

export type AfterDelete = {
  readonly apiAbsence: string;
  readonly catalogCount: number;
  readonly heldDirect: HeldOutcome;
  readonly heldPooled: HeldOutcome;
  readonly fresh: FreshLogin;
  readonly controlB: Schema.Json;
  readonly kept: {
    readonly expectedUserId: string;
    readonly actor: { readonly userId: string; readonly role: string; readonly status: string } | null;
  };
};

// PlanetScale refused the deleted login's fresh password connection with 28P01 in each fixture run that reached gate 6
// (measured). This literal is the fixture's recorded platform outcome, not a rule for every database.
const recordedAuthenticationRefusal = { connected: false, phase: "connect", sqlstate: "28P01" };

export const expectDeletedLogin = (afterDelete: AfterDelete) => {
  expect(["NotFound", "Dropped"]).toContain(afterDelete.apiAbsence);
  expect(afterDelete.catalogCount).toBe(0);
  expect(afterDelete.heldDirect.protectedRead).toBe("42501");
  expect(afterDelete.controlB).toEqual({ ok: "ran" });
  expect(afterDelete.fresh).toStrictEqual(recordedAuthenticationRefusal);
  expect(afterDelete.kept.actor).toEqual({
    userId: afterDelete.kept.expectedUserId,
    role: "client",
    status: "onboarded",
  });
};

type Hold = <A, E, R>(
  use: (session: GrantSession) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | GrantSqlFailed, R>;

export const holdBoth = Effect.fnUntraced(function* <A, E, R>(
  direct: Hold,
  pooled: Hold,
  retire: (direct: GrantSession, pooled: GrantSession) => Effect.Effect<A, E, R>,
) {
  const captured = yield* Ref.make(Option.none<A>());

  const held = yield* Effect.exit(
    direct((heldDirect) =>
      pooled((heldPooled) =>
        retire(heldDirect, heldPooled).pipe(Effect.tap((seen) => Ref.set(captured, Option.some(seen)))),
      ),
    ),
  );

  const observed = yield* Ref.get(captured);

  return { held, observed };
});

export const settleRetirement = Effect.fnUntraced(function* <A, E>(
  held: Exit.Exit<A, E>,
  observed: Option.Option<A>,
  verify: (seen: A) => void,
) {
  const verified = yield* Effect.exit(
    Option.match(observed, {
      onNone: () => Effect.die("No retirement was observed."),
      onSome: (seen) => Effect.sync(() => verify(seen)),
    }),
  );

  const failures = Cause.combine(
    Exit.isFailure(held) ? held.cause : Cause.empty,
    Exit.isFailure(verified) ? verified.cause : Cause.empty,
  );

  return yield* failures.reasons.length === 0 ? Effect.void : Effect.failCause(failures);
});
