import { State } from "alchemy/State";
import { sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as PlanetscaleApi from "@distilled.cloud/planetscale";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { expect } from "@effect/vitest";

import { authGrantPolicy } from "@pourover/backend/auth/AuthGrantPolicy";
import { GrantConflict, GrantVerificationFailed, verifyGrants } from "@pourover/backend/auth/AuthRuntimeGrants";
import { type BranchTarget, GrantAdminConnection } from "@pourover/backend/auth/GrantAdminConnection";
import { identity } from "@pourover/backend/auth/GrantCatalog";
import { type GrantSession, withSession } from "@pourover/backend/auth/GrantSql";

import { observe } from "./auth-grants-probe/observe.ts";
import { type LedgerEntry, awaitApiAbsence, awaitDatabaseAbsence, getRole } from "./auth-grants-probe/Roles.ts";
import { type Retention, type SetupOutcome, retention, teardown } from "./auth-grants-probe/Teardown.ts";
import {
  type Generation,
  type Rollout,
  fixtureProviders,
  rotationStack,
  stackName,
  stage,
} from "./auth-hyperdrive-rotation/Fixture.ts";
import {
  type Targets,
  cloudflareInventory,
  hyperdriveConfig,
  physicalPrefix,
  remainingCloudflare,
  withCloudflareApi,
} from "./auth-hyperdrive-rotation/Inventory.ts";
import { actorAt, journeyAt } from "./auth-hyperdrive-rotation/Journey.ts";
import {
  type Baseline,
  type Deployment,
  FixtureRemains,
  passGate,
  readBaseline,
  requireGate,
  settleOwned,
  startOwned,
} from "./auth-hyperdrive-rotation/Lifecycle.ts";
import { type RunId, sqlOutcome, syntheticSchema } from "./auth-hyperdrive-rotation/Probe.ts";
import { probeAt } from "./auth-hyperdrive-rotation/ProbeRequest.ts";
import {
  type AfterDelete,
  expectDeletedLogin,
  freshLogin,
  holdBoth,
  settleRetirement,
} from "./auth-hyperdrive-rotation/Retirement.ts";
import { attemptRolledBack, withPooledSession } from "./auth-hyperdrive-rotation/Sql.ts";
import { PlanetscaleApiLive, adminsSeen, fixtureAdmin, witnessFailures } from "./auth-runtime-grants/Fixture.ts";
import { fixtureDatabases as listFixtureDatabases } from "./fixtureDatabases.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: fixtureProviders,
  state: Cloudflare.state(),
  stage,
});

const hookTimeout = { timeout: 1_800_000 };

const gateTimeout = { timeout: 1_200_000 };

const withPlanetscaleApi = Effect.provide(PlanetscaleApiLive);

const withAdministrator = Effect.provide(fixtureAdmin);

const withFetch = Effect.provide(FetchHttpClient.layer);

const rollout = (
  logins: ReadonlyArray<Generation>,
  granted: ReadonlyArray<Generation>,
  active: Generation,
  retiring = false,
): Rollout => ({
  logins,
  granted,
  active,
  retiring,
});

const initialStack = rotationStack(rollout(["A"], ["A"], "A"));

const preparedStack = rotationStack(rollout(["A", "B"], ["A"], "A"));

const onBStack = rotationStack(rollout(["A", "B"], ["A", "B"], "B"));

const onAStack = rotationStack(rollout(["A", "B"], ["A", "B"], "A"));

const onBRetiringStack = rotationStack(rollout(["A", "B"], ["A", "B"], "B", true));

const revokedStack = rotationStack(rollout(["A", "B"], ["B"], "B", true));

const retiredStack = rotationStack(rollout(["B"], ["B"], "B"));

const deployInitial = deploy(initialStack);

type Deployed = Effect.Success<typeof deployInitial>;

const setup: SetupOutcome<Deployed, Effect.Error<typeof deployInitial>> = Ref.makeUnsafe(Option.none());

const ledger = Ref.makeUnsafe<ReadonlyArray<LedgerEntry>>([]);

const gatesPassed = Ref.makeUnsafe(0);

const current = Ref.makeUnsafe(Option.none<Deployed>());

const deployment: Deployment = Ref.makeUnsafe<"not started" | "started">("not started");

const baseline = Ref.makeUnsafe(Option.none<Baseline>());

const seenCloudflareTargets = Ref.makeUnsafe<Targets>({ scripts: new Set(), hyperdrives: new Set() });

const keptSession = Ref.makeUnsafe(Option.none<{ readonly cookie: Redacted.Redacted; readonly userId: string }>());

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const note = (message: string, details: Readonly<Record<string, Schema.Json>>) =>
  encodeJson(details).pipe(
    Effect.orDie,
    Effect.flatMap((text) => observe(`G2a: ${message}`, text)),
  );

const WithFindings = Schema.Union([GrantConflict, GrantVerificationFailed]);

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? "succeeded"
    : Option.getOrElse(
        Option.map(Exit.findErrorOption(exit), (error) =>
          Option.match(Schema.decodeUnknownOption(WithFindings)(error), {
            onSome: ({ _tag, findings }) => `${_tag} ${Array.join(findings, " ")}`,
            onNone: () =>
              Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : "untagged",
          }),
        ),
        () => "defect",
      );

const latest = Ref.get(current).pipe(
  Effect.flatMap((deployed) =>
    Option.match(deployed, {
      onNone: () => Effect.die("No deploy has succeeded; this gate does not run."),
      onSome: Effect.succeed,
    }),
  ),
);

const loginOf = (deployed: Deployed, generation: Generation) =>
  Effect.fromOption(Array.findFirst(deployed.logins, (login) => login.generation === generation)).pipe(Effect.orDie);

const grantsOf = (deployed: Deployed, generation: Generation) =>
  Effect.fromOption(Array.findFirst(deployed.grants, (granted) => granted.generation === generation)).pipe(
    Effect.orDie,
  );

const fixtureDatabases = (organization: string) => listFixtureDatabases(organization, physicalPrefix);

const recordTargets = (deployed: Deployed) => {
  const retiring = Array.fromNullishOr(deployed.retiring);

  return Ref.update(seenCloudflareTargets, ({ scripts, hyperdrives }) => ({
    scripts: new Set([
      ...scripts,
      deployed.workers.auth,
      deployed.workers.probe,
      ...Array.map(retiring, ({ workerName }) => workerName),
    ]),
    hyperdrives: new Set([
      ...hyperdrives,
      deployed.hyperdrive.id,
      ...Array.map(retiring, ({ hyperdriveId }) => hyperdriveId),
    ]),
  }));
};

const recordInventory = Effect.fnUntraced(function* (label: string) {
  const inventory = yield* cloudflareInventory.pipe(withCloudflareApi);

  yield* Ref.update(seenCloudflareTargets, ({ scripts, hyperdrives }) => ({
    scripts: new Set([...scripts, ...inventory.scripts]),
    hyperdrives: new Set([...hyperdrives, ...Array.map(inventory.hyperdrives, ({ id }) => id)]),
  }));
  yield* note(`cloudflare inventory ${label}`, inventory);

  return inventory;
});

const landed = (deployed: Deployed) =>
  Ref.set(current, Option.some(deployed)).pipe(Effect.andThen(recordTargets(deployed)));

const apply = Effect.fnUntraced(function* (label: string, stack: typeof initialStack) {
  const deployed = yield* deploy(stack);

  yield* landed(deployed);
  yield* note(`deploy ${label}`, {
    active: deployed.active,
    logins: Array.map(deployed.logins, ({ generation, id, username }) => ({ generation, id, username })),
    grants: Array.map(deployed.grants, ({ generation, principal, managed }) => ({
      generation,
      principal,
      managed: managed.length,
    })),
    hyperdrive: deployed.hyperdrive,
    workers: deployed.workers,
    retiring:
      deployed.retiring === null
        ? null
        : { workerName: deployed.retiring.workerName, hyperdriveId: deployed.retiring.hyperdriveId },
  });

  return deployed;
});

const stageResources = Effect.gen(function* () {
  const makeStore = yield* State;
  const store = yield* makeStore;
  const listed = yield* store.list({ stack: stackName, stage });
  const replaced = yield* store.getReplacedResources({ stack: stackName, stage });

  return [...listed, ...Array.map(replaced, ({ fqn }) => fqn)];
});

const baselineBeforeDeploy = Effect.gen(function* () {
  const recorded = yield* readBaseline({
    stageResources,
    organization: Credentials.pipe(
      Effect.flatten,
      Effect.map(({ organization }) => organization),
      withPlanetscaleApi,
    ),
    databases: (organization) => fixtureDatabases(organization).pipe(withPlanetscaleApi),
    cloudflare: recordInventory("baseline before deploy"),
  });

  yield* Ref.set(baseline, Option.some(recorded));
  yield* note("baseline before deploy", {
    organization: recorded.organization,
    fixtureDatabases: recorded.databases,
  });

  return recorded;
});

const fixture = beforeAll(
  Effect.gen(function* () {
    const { runId, deployed } = yield* startOwned(
      deployment,
      setup,
      baselineBeforeDeploy,
      deployInitial.pipe(
        Effect.onError((cause) =>
          note("initial deploy failed", { failure: cause.pipe(Exit.failCause, failureOf) }).pipe(Effect.ignore),
        ),
      ),
    );

    yield* landed(deployed);
    yield* note("initial deploy", {
      runId,
      target: deployed.target,
      logins: Array.map(deployed.logins, ({ generation, id, username }) => ({ generation, id, username })),
      grants: Array.map(deployed.grants, ({ generation, principal, managed }) => ({
        generation,
        principal,
        managed: managed.length,
      })),
      hyperdrive: deployed.hyperdrive,
      workers: deployed.workers,
    });
    yield* recordInventory("after initial deploy");

    return { runId, deployed };
  }),
  hookTimeout,
);

const ValueRows = Schema.Array(Schema.Struct({ value: Schema.String }));

const CountRows = Schema.Tuple([Schema.Struct({ count: Schema.Finite })]);

const crudIn = Effect.fnUntraced(function* (session: GrantSession, id: string) {
  yield* session.rows(
    "crud insert",
    sql`insert into public."verification" (id, identifier, value, "expiresAt") values (${id}, ${id}, 'inserted', now() + interval '1 hour')`,
  );
  const insertedRows = yield* session.rows("crud read", sql`select value from public."verification" where id = ${id}`);
  const inserted = yield* Schema.decodeUnknownEffect(ValueRows)(insertedRows);
  yield* session.rows("crud update", sql`update public."verification" set value = 'updated' where id = ${id}`);
  const updatedRows = yield* session.rows("crud reread", sql`select value from public."verification" where id = ${id}`);
  const updated = yield* Schema.decodeUnknownEffect(ValueRows)(updatedRows);
  yield* session.rows("crud delete", sql`delete from public."verification" where id = ${id}`);

  const remainingRows = yield* session.rows(
    "crud count",
    sql`select count(*)::int as count from public."verification" where id = ${id}`,
  );

  const [remaining] = yield* Schema.decodeUnknownEffect(CountRows)(remainingRows);

  return {
    inserted: Array.map(inserted, ({ value }) => value),
    updated: Array.map(updated, ({ value }) => value),
    remaining: remaining.count,
  };
});

const sessionProbe = Effect.fnUntraced(function* (session: GrantSession, id: string) {
  const seen = yield* identity(session);
  const crud = yield* crudIn(session, id);

  const unrelatedSelect = yield* attemptRolledBack(
    session,
    "unrelated select",
    sql`select count(*) from g2a_synthetic.unrelated`,
  );

  const unrelatedSequence = yield* attemptRolledBack(
    session,
    "unrelated sequence",
    sql`select nextval('g2a_synthetic.unrelated_seq')`,
  );

  const createTable = yield* attemptRolledBack(session, "create table", sql`create table public.g2a_probe (id int)`);
  const truncate = yield* attemptRolledBack(session, "truncate", sql`truncate public."verification"`);

  return {
    currentUser: seen.current_user,
    sessionUser: seen.session_user,
    crud,
    denied: { unrelatedSelect, unrelatedSequence, createTable, truncate },
  };
});

const expectedCrud = { inserted: ["inserted"], updated: ["updated"], remaining: 0 };

const expectedDenied = {
  unrelatedSelect: "42501",
  unrelatedSequence: "42501",
  createTable: "42501",
  truncate: "42501",
};

const probe = (deployed: Deployed, path: string, cookie = "") =>
  probeAt(deployed.probeUrl, deployed.capability, path, cookie).pipe(withFetch);

const retiringProbe = (deployed: Deployed, path: string) =>
  Effect.fromNullishOr(deployed.retiring).pipe(
    Effect.orDie,
    Effect.flatMap((retiring) => probeAt(retiring.url, deployed.capability, path).pipe(withFetch)),
  );

const asAdmin = Effect.fnUntraced(function* <A, E, R>(
  target: BranchTarget,
  use: (session: GrantSession) => Effect.Effect<A, E, R>,
) {
  const admin = yield* GrantAdminConnection;

  return yield* admin.withAdmin({
    target,
    use: (session) =>
      session.transaction(session.rows("set role", sql`set local role postgres`).pipe(Effect.andThen(use(session)))),
  });
}, withAdministrator);

const configOf = (deployed: Deployed) => hyperdriveConfig(deployed.hyperdrive.id).pipe(withCloudflareApi);

const actorOf = (deployed: Deployed, cookie: Redacted.Redacted) =>
  actorAt(deployed, cookie, "kept-session").pipe(withFetch);

const journey = (...args: Parameters<typeof journeyAt>) => journeyAt(...args).pipe(withFetch);

const expectJourney = (outcome: Effect.Success<ReturnType<typeof journey>>, signedOut: boolean) => {
  expect(outcome.requested).toBe(200);
  expect(outcome.linkKind).toBe("magic-link");
  expect(outcome.verified).toEqual({ status: 302, sessionCookieSet: true });
  expect(outcome.created).toMatchObject({ role: "client", status: "created" });
  expect(outcome.completed).toEqual({ completed: true });
  expect(outcome.completedActor).toEqual({ ...outcome.created, status: "onboarded" });
  expect(outcome.signedOut).toBe(signedOut ? 200 : null);
  expect(outcome.replayed).toBe(signedOut ? null : "not signed out");
};

const journeyNote = ({ cookie: _cookie, ...outcome }: Effect.Success<ReturnType<typeof journey>>) => outcome;

const keptActor = Effect.fnUntraced(function* (deployed: Deployed) {
  const kept = yield* Ref.get(keptSession);

  if (Option.isNone(kept)) {
    return yield* Effect.die("No kept session was recorded.");
  }

  const seen = yield* actorOf(deployed, kept.value.cookie);

  return { expectedUserId: kept.value.userId, actor: seen.actor };
});

const IdentityBody = Schema.Struct({ ok: Schema.Struct({ currentUser: Schema.String, sessionUser: Schema.String }) });

type IdentityRun = {
  readonly currentUser: string | null;
  readonly fromMs: number;
  readonly toMs: number;
  readonly samples: number;
};

const switchBudgetMs = 300_000;

// Hyperdrive's configuration can show the new origin user while the deployed Worker still answers as the previous
// login, as in several sampled switches (measured). The delay has no known bound.
const awaitPrincipal = Effect.fnUntraced(function* (deployed: Deployed, principal: string) {
  const started = yield* Clock.currentTimeMillis;
  const runs: globalThis.Array<IdentityRun> = [];

  while (true) {
    const answer = yield* probe(deployed, "/sql/identity");
    const now = yield* Clock.currentTimeMillis;

    const currentUser = Option.getOrNull(
      Option.map(Schema.decodeUnknownOption(IdentityBody)(answer), ({ ok }) => ok.currentUser),
    );

    const elapsed = now - started;
    const last = runs.at(-1);

    if (last !== undefined && last.currentUser === currentUser) {
      runs[runs.length - 1] = { ...last, toMs: elapsed, samples: last.samples + 1 };
    } else {
      runs.push({ currentUser, fromMs: elapsed, toMs: elapsed, samples: 1 });
    }

    if (currentUser === principal || elapsed > switchBudgetMs) {
      return { reached: currentUser === principal, runs };
    }

    yield* Effect.sleep("2 seconds");
  }
});

const expectGeneration = Effect.fnUntraced(function* (deployed: Deployed, generation: Generation) {
  const login = yield* loginOf(deployed, generation);
  const granted = yield* grantsOf(deployed, generation);
  const config = yield* configOf(deployed);
  const switched = yield* awaitPrincipal(deployed, granted.principal);
  const kept = yield* keptActor(deployed);

  yield* note(`active generation ${generation}`, { config, switched, kept });

  expect(config.status).toBe(200);
  expect(config.origin?.user).toBe(login.username);
  expect(switched.reached).toBe(true);
  expect(kept.actor).toEqual({ userId: kept.expectedUserId, role: "client", status: "onboarded" });

  return granted.principal;
});

test(
  "gate 1 and 2: generation A is verified, then reached over direct 5432, pooled 6432 and the deployed Hyperdrive",
  Effect.gen(function* () {
    const { runId, deployed } = yield* fixture;
    const a = yield* loginOf(deployed, "A");
    const grantsA = yield* grantsOf(deployed, "A");

    const verified = yield* verifyGrants(
      { connectionUrl: a.connectionUrl, principal: grantsA.principal },
      authGrantPolicy,
      [...grantsA.managed],
    ).pipe(Effect.as("verified"));

    yield* asAdmin(deployed.target, (session) =>
      Effect.gen(function* () {
        yield* session.rows("synthetic schema", sql`create schema ${sql.identifier(syntheticSchema)}`);
        yield* session.rows("synthetic table", sql`create table g2a_synthetic.unrelated (id int primary key)`);
        yield* session.rows("synthetic row", sql`insert into g2a_synthetic.unrelated values (1)`);
        yield* session.rows("synthetic sequence", sql`create sequence g2a_synthetic.unrelated_seq`);
      }),
    );

    const direct = yield* withSession("direct A", a.connectionUrl, (session) =>
      sessionProbe(session, `g2a-direct-${runId}`),
    );

    const pooled = yield* withPooledSession("pooled A", a.connectionUrlPooled, (session) =>
      sessionProbe(session, `g2a-pooled-${runId}`),
    );

    const config = yield* configOf(deployed);
    const viaHyperdrive = yield* probe(deployed, "/sql/identity");
    const crud = yield* probe(deployed, `/sql/crud?run=hd-${runId}`);
    const denied = yield* probe(deployed, "/sql/denied");

    const unauthorized = yield* HttpClient.HttpClient.pipe(
      Effect.flatMap((client) => client.get(`${deployed.probeUrl ?? ""}/sql/identity`)),
      Effect.map((response) => response.status),
      withFetch,
    );

    yield* note("gate 1 and 2", { verified, direct, pooled, config, viaHyperdrive, crud, denied, unauthorized });

    expect(verified).toBe("verified");
    expect(grantsA.managed).toHaveLength(16);
    expect(direct).toEqual({
      currentUser: grantsA.principal,
      sessionUser: grantsA.principal,
      crud: expectedCrud,
      denied: expectedDenied,
    });
    expect(pooled).toEqual({
      currentUser: grantsA.principal,
      sessionUser: grantsA.principal,
      crud: expectedCrud,
      denied: expectedDenied,
    });
    expect(config.origin).toMatchObject({ user: a.username, port: 5432 });
    expect(viaHyperdrive).toEqual({ ok: { currentUser: grantsA.principal, sessionUser: grantsA.principal } });
    expect(crud).toEqual({ ok: { inserted: ["inserted"], updated: ["updated"], remaining: "0" } });
    expect(denied).toEqual({ ok: expectedDenied });
    expect(unauthorized).toBe(404);

    yield* passGate(gatesPassed, 2);
  }),
  gateTimeout,
);

test(
  "gate 3: the real auth Worker serves sign-up, session lookup, account completion and sign-out on generation A",
  Effect.gen(function* () {
    yield* requireGate(gatesPassed, 2);
    const { runId } = yield* fixture;
    const deployed = yield* latest;

    const full = yield* journey(deployed, runId, "a-full", true);
    const kept = yield* journey(deployed, runId, "a-kept", false);

    yield* note("gate 3", { full: journeyNote(full), kept: journeyNote(kept) });

    expectJourney(full, true);
    expectJourney(kept, false);

    yield* Ref.set(keptSession, Option.some({ cookie: kept.cookie, userId: kept.created?.userId ?? "" }));
    yield* passGate(gatesPassed, 3);
  }),
  gateTimeout,
);

test(
  "gate 4: a foreign grant on B refuses B's deploy, and A keeps serving through the unchanged Hyperdrive",
  Effect.gen(function* () {
    yield* requireGate(gatesPassed, 3);

    const prepared = yield* apply("prepare B ungranted", preparedStack);
    const b = yield* loginOf(prepared, "B");

    const role = yield* getRole(prepared.target, b.id).pipe(
      withPlanetscaleApi,
      Effect.flatMap((found) => Effect.fromOption(found)),
      Effect.orDie,
    );

    const principalB = role.baseUsername;
    const configBefore = yield* configOf(prepared);

    yield* asAdmin(prepared.target, (session) =>
      Effect.gen(function* () {
        yield* session.rows(
          "fault usage",
          sql`grant usage on schema ${sql.identifier(syntheticSchema)} to ${sql.identifier(principalB)}`,
        );
        yield* session.rows(
          "fault select",
          sql`grant select on g2a_synthetic.unrelated to ${sql.identifier(principalB)}`,
        );
      }),
    );

    const refused = yield* Effect.exit(deploy(onBStack));
    const configAfter = yield* configOf(prepared);
    const seen = yield* probe(prepared, "/sql/identity");
    const read = yield* probe(prepared, "/sql/protected");
    const kept = yield* keptActor(prepared);
    const grantsA = yield* grantsOf(prepared, "A");
    const a = yield* loginOf(prepared, "A");

    yield* asAdmin(prepared.target, (session) =>
      Effect.gen(function* () {
        yield* session.rows(
          "release select",
          sql`revoke select on g2a_synthetic.unrelated from ${sql.identifier(principalB)}`,
        );
        yield* session.rows(
          "release usage",
          sql`revoke usage on schema ${sql.identifier(syntheticSchema)} from ${sql.identifier(principalB)}`,
        );
      }),
    );

    const aStillVerified = yield* verifyGrants(
      { connectionUrl: a.connectionUrl, principal: grantsA.principal },
      authGrantPolicy,
      [...grantsA.managed],
    ).pipe(
      Effect.as(["verified"]),
      Effect.catchTag("AuthRuntimeGrants.VerificationFailed", (failure) => Effect.succeed(failure.findings)),
    );

    yield* note("gate 4", {
      principalB,
      refused: failureOf(refused),
      configBefore,
      configAfter,
      identity: seen,
      read,
      kept,
      aStillVerified,
    });

    expect(Exit.isFailure(refused)).toBe(true);
    expect(failureOf(refused)).toContain("OutsideScope");
    expect(configAfter).toEqual(configBefore);
    expect(configAfter.origin?.user).toBe(a.username);
    expect(seen).toEqual({ ok: { currentUser: grantsA.principal, sessionUser: grantsA.principal } });
    expect(read).toEqual({ ok: "ran" });
    expect(kept.actor).toEqual({ userId: kept.expectedUserId, role: "client", status: "onboarded" });
    expect(aStillVerified).toEqual(["verified"]);

    yield* passGate(gatesPassed, 4);
  }),
  gateTimeout,
);

test(
  "gate 5: the same Hyperdrive switches A to B, rolls back to A while A is valid, and switches to B again",
  Effect.gen(function* () {
    yield* requireGate(gatesPassed, 4);
    const { runId } = yield* fixture;

    const onB = yield* apply("switch to B after the fault was released", onBStack);
    const b = yield* loginOf(onB, "B");
    const grantsB = yield* grantsOf(onB, "B");

    const bVerified = yield* verifyGrants(
      { connectionUrl: b.connectionUrl, principal: grantsB.principal },
      authGrantPolicy,
      [...grantsB.managed],
    ).pipe(Effect.as("verified"));

    const principalOnB = yield* expectGeneration(onB, "B");
    const onBJourney = yield* journey(onB, runId, "b-first", true);

    const onA = yield* apply("roll back to A", onAStack);
    const principalOnA = yield* expectGeneration(onA, "A");
    const onAJourney = yield* journey(onA, runId, "a-rollback", true);

    const onBAgain = yield* apply("switch to B again, with the retiring A path", onBRetiringStack);
    const principalOnBAgain = yield* expectGeneration(onBAgain, "B");
    const onBAgainJourney = yield* journey(onBAgain, runId, "b-again", true);
    const retiringIdentity = yield* retiringProbe(onBAgain, "/sql/identity");
    const sameHyperdrive = [onB.hyperdrive.id, onA.hyperdrive.id, onBAgain.hyperdrive.id];

    yield* note("gate 5", {
      bVerified,
      principals: [principalOnB, principalOnA, principalOnBAgain],
      sameHyperdrive,
      journeys: [journeyNote(onBJourney), journeyNote(onAJourney), journeyNote(onBAgainJourney)],
      retiringIdentity,
    });

    expect(bVerified).toBe("verified");
    expect(principalOnB).toBe(grantsB.principal);
    expect(principalOnBAgain).toBe(grantsB.principal);
    expect(principalOnA).not.toBe(grantsB.principal);
    expect(new Set(sameHyperdrive).size).toBe(1);
    expect(Array.map(onBAgain.grants, ({ generation }) => generation)).toEqual(["A", "B"]);
    expectJourney(onBJourney, true);
    expectJourney(onAJourney, true);
    expectJourney(onBAgainJourney, true);
    expect(retiringIdentity).toEqual({ ok: { currentUser: principalOnA, sessionUser: principalOnA } });

    yield* passGate(gatesPassed, 5);
  }),
  gateTimeout,
);

const heldOutcome = Effect.fnUntraced(function* (session: GrantSession) {
  const select1 = yield* session.rows("held select 1", sql`select 1`).pipe(
    Effect.as("ran"),
    Effect.catch((error) => Effect.succeed(sqlOutcome(error.sqlstate))),
  );

  const protectedRead = yield* attemptRolledBack(
    session,
    "held protected read",
    sql`select count(*) from public."verification"`,
  );

  return { select1, protectedRead };
});

const PgRoleCount = Schema.Tuple([Schema.Struct({ count: Schema.Finite })]);

const retire = Effect.fnUntraced(function* (
  before: Deployed,
  runId: RunId,
  direct: GrantSession,
  pooled: GrantSession,
) {
  const a = yield* loginOf(before, "A");
  const b = yield* loginOf(before, "B");
  const grantsA = yield* grantsOf(before, "A");

  const heldDirectBefore = yield* heldOutcome(direct);
  const heldPooledBefore = yield* heldOutcome(pooled);
  const oldHyperdriveBefore = yield* retiringProbe(before, "/sql/protected");

  const revoked = yield* apply("revoke A's grants, keep login A", revokedStack);
  const heldDirectRevoked = yield* heldOutcome(direct);
  const heldPooledRevoked = yield* heldOutcome(pooled);
  const oldHyperdriveIdentity = yield* retiringProbe(revoked, "/sql/identity");
  const oldHyperdriveRevoked = yield* retiringProbe(revoked, "/sql/protected");
  const freshRevoked = yield* freshLogin(withSession("fresh A after revoke", a.connectionUrl, heldOutcome));
  const controlRevoked = yield* probe(revoked, "/sql/protected");

  const retired = yield* apply("delete login A and the retiring path", retiredStack);
  const apiAbsence = yield* awaitApiAbsence(retired.target, a.id).pipe(withPlanetscaleApi);

  const catalog = yield* withSession("catalog as B", b.connectionUrl, (session) =>
    session
      .rows("pg_roles", sql`select count(*)::int as count from pg_roles where rolname = ${grantsA.principal}`)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(PgRoleCount))),
  );

  const heldDirectDeleted = yield* heldOutcome(direct);
  const heldPooledDeleted = yield* heldOutcome(pooled);
  const freshDeleted = yield* freshLogin(withSession("fresh A after delete", a.connectionUrl, heldOutcome));
  const controlDeleted = yield* probe(retired, "/sql/protected");
  const kept = yield* keptActor(retired);
  const afterJourney = yield* journey(retired, runId, "b-retired", true);

  return {
    before: { heldDirect: heldDirectBefore, heldPooled: heldPooledBefore, oldHyperdrive: oldHyperdriveBefore },
    afterRevoke: {
      managedA: Array.filter(revoked.grants, ({ generation }) => generation === "A").length,
      heldDirect: heldDirectRevoked,
      heldPooled: heldPooledRevoked,
      oldHyperdriveIdentity,
      oldHyperdrive: oldHyperdriveRevoked,
      fresh: freshRevoked,
      controlB: controlRevoked,
    },
    afterDelete: {
      apiAbsence,
      catalogCount: catalog[0].count,
      heldDirect: heldDirectDeleted,
      heldPooled: heldPooledDeleted,
      fresh: freshDeleted,
      controlB: controlDeleted,
      kept,
    } satisfies AfterDelete,
    journey: afterJourney,
  };
});

test(
  "gate 6: A's grants are revoked before A is deleted, observed on held sessions, the old Hyperdrive and a fresh login",
  Effect.gen(function* () {
    yield* requireGate(gatesPassed, 5);
    const { runId } = yield* fixture;
    const before = yield* latest;
    const a = yield* loginOf(before, "A");
    const grantsA = yield* grantsOf(before, "A");

    const { held, observed } = yield* holdBoth(
      (use) => withSession("held direct A", a.connectionUrl, use),
      (use) => withPooledSession("held pooled A", a.connectionUrlPooled, use),
      (direct, pooled) => retire(before, runId, direct, pooled),
    );

    yield* note("gate 6", {
      principalA: grantsA.principal,
      observed: Option.getOrNull(
        Option.map(observed, ({ journey: outcome, ...rest }) => ({ ...rest, journey: journeyNote(outcome) })),
      ),
      heldSessions: failureOf(held),
    });

    yield* settleRetirement(
      held,
      observed,
      ({ before: seenBefore, afterRevoke, afterDelete, journey: afterJourney }) => {
        expect(seenBefore).toEqual({
          heldDirect: { select1: "ran", protectedRead: "ran" },
          heldPooled: { select1: "ran", protectedRead: "ran" },
          oldHyperdrive: { ok: "ran" },
        });
        expect(afterRevoke).toMatchObject({
          managedA: 0,
          heldDirect: { select1: "ran", protectedRead: "42501" },
          heldPooled: { protectedRead: "42501" },
          oldHyperdrive: { ok: "42501" },
          fresh: { connected: true, select1: "ran", protectedRead: "42501" },
          controlB: { ok: "ran" },
        });
        expectDeletedLogin(afterDelete);
        expectJourney(afterJourney, true);
      },
    );

    return yield* passGate(gatesPassed, 6);
  }),
  gateTimeout,
);

test(
  "gate 7: an unchanged redeploy of the retired shape keeps B active",
  Effect.gen(function* () {
    yield* requireGate(gatesPassed, 6);

    const repeated = yield* apply("repeat the retired shape", retiredStack);
    const principal = yield* expectGeneration(repeated, "B");

    yield* note("gate 7", { principal, logins: Array.map(repeated.logins, ({ generation }) => generation) });

    expect(Array.map(repeated.logins, ({ generation }) => generation)).toEqual(["B"]);
    expect(repeated.retiring).toBeNull();

    yield* passGate(gatesPassed, 7);
  }),
  gateTimeout,
);

const targetOf = (deployed: { readonly target: BranchTarget }): BranchTarget => ({
  organization: deployed.target.organization,
  database: deployed.target.database,
  branch: deployed.target.branch,
});

const teardownTarget = Effect.gen(function* () {
  const before = yield* Ref.get(baseline);
  const outcome = yield* Ref.get(setup);

  if (Option.isNone(before)) {
    return Option.map(outcome, Exit.map(targetOf));
  }

  const found = yield* Effect.exit(fixtureDatabases(before.value.organization).pipe(withPlanetscaleApi));

  const created = Exit.isSuccess(found)
    ? Array.filter(found.value, (name) => !before.value.databases.includes(name))
    : [];

  yield* note("teardown target discovery", {
    setup: Option.getOrNull(Option.map(outcome, Exit.isSuccess)),
    created,
    listed: Exit.isSuccess(found),
  });

  const [database, ...others] = created;

  return database !== undefined && others.length === 0
    ? Option.some(Exit.succeed({ organization: before.value.organization, database, branch: "main" }))
    : Option.map(outcome, Exit.map(targetOf));
});

const remainingAfterTeardown = Effect.fnUntraced(function* (keep: Retention) {
  const targets = yield* Ref.get(seenCloudflareTargets);

  const databases = yield* Effect.exit(
    Effect.gen(function* () {
      const before = yield* Ref.get(baseline);

      return yield* Option.match(before, {
        onNone: () => Effect.die("No baseline was recorded; absence cannot be compared."),
        onSome: ({ organization, databases: known }) =>
          fixtureDatabases(organization).pipe(
            Effect.map((names) => Array.filter(names, (name) => !known.includes(name))),
            withPlanetscaleApi,
          ),
      });
    }),
  );

  const cloudflare = yield* Effect.exit(remainingCloudflare(targets).pipe(withCloudflareApi));
  const gates = yield* Ref.get(gatesPassed);
  const admins = yield* Ref.get(adminsSeen);
  const witnessed = yield* Ref.get(witnessFailures);

  yield* note("teardown result", {
    gatesPassed: gates,
    remainingDatabases: Exit.isSuccess(databases) ? databases.value : failureOf(databases),
    cloudflare: Exit.isSuccess(cloudflare) ? cloudflare.value : failureOf(cloudflare),
    admins: Array.map(admins, ({ id, ttl, lifetimeSeconds, inheritedRoles }) => ({
      id,
      ttl,
      lifetimeSeconds,
      inheritedRoles,
    })),
    witnessFailures: witnessed,
  }).pipe(Effect.ignore);

  const leftoverDatabases = Exit.isSuccess(databases) ? Array.map(databases.value, (name) => `database ${name}`) : [];

  const leftoverCloudflare =
    keep === "destroy" && Exit.isSuccess(cloudflare)
      ? Array.map(cloudflare.value.leftover, (id) => `cloudflare ${id}`)
      : [];

  const leftover = [...leftoverDatabases, ...leftoverCloudflare];

  const failures = Cause.combine(
    Exit.isFailure(databases) ? databases.cause : Cause.empty,
    Exit.isFailure(cloudflare) ? cloudflare.cause : Cause.empty,
  );

  if (failures.reasons.length > 0) {
    return yield* Effect.failCause(
      leftover.length > 0
        ? Cause.combine(failures, Cause.fail(FixtureRemains.make({ resources: leftover })))
        : failures,
    );
  }

  return leftover;
});

afterAll(
  Effect.gen(function* () {
    const keep = yield* retention;

    const target = yield* teardownTarget.pipe(
      Effect.catchCause(() => Ref.get(setup).pipe(Effect.map(Option.map(Exit.map(targetOf))))),
    );

    const reclaimed = teardown(target, keep, ledger, {
      cleanupAdmin: (branch, entry) =>
        PlanetscaleApi.deleteRole({ ...branch, id: entry.id, successor: "postgres" }).pipe(
          Effect.catchTag("NotFound", () => Effect.void),
          Effect.andThen(awaitApiAbsence(branch, entry.id)),
          withPlanetscaleApi,
        ),
      destroyFixture: Effect.asVoid(destroy(retiredStack)),
      awaitDatabaseAbsence: (branch) =>
        awaitDatabaseAbsence(branch.organization, branch.database).pipe(withPlanetscaleApi),
    }).pipe(Effect.onExit((exit) => note("teardown", { teardown: failureOf(exit) }).pipe(Effect.ignore)));

    const settled = yield* settleOwned(deployment, reclaimed, remainingAfterTeardown(keep));

    yield* note("teardown ownership", { settled });
  }),
  hookTimeout,
);
