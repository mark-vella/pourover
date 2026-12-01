import { State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { expect } from "@effect/vitest";

import { awaitDatabaseAbsence } from "./auth-grants-probe/Roles.ts";
import { hyperdriveConfig, withCloudflareApi, workerBindings } from "./auth-hyperdrive-rotation/Inventory.ts";
import { probeAt } from "./auth-hyperdrive-rotation/ProbeRequest.ts";
import { providers, servingStack, stackName, stage } from "./auth-restricted-serving/Fixture.ts";
import { magicLinkJourney, passwordJourney } from "./auth-restricted-serving/Journey.ts";
import { physicalPrefix, servingOwnership } from "./auth-restricted-serving/Ownership.ts";
import { PlanetscaleApiLive } from "./auth-runtime-grants/Fixture.ts";
import { fixtureDatabases } from "./fixtureDatabases.ts";
import { unauthorized } from "./Scenario.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, state: Cloudflare.state(), stage });

const hookTimeout = { timeout: 1_800_000 };

const journeyTimeout = { timeout: 600_000 };

const observationTimeout = { timeout: 60_000 };

const withPlanetscaleApi = Effect.provide(PlanetscaleApiLive);

const withFetch = Effect.provide(FetchHttpClient.layer);

const stageResources = Effect.gen(function* () {
  const makeStore = yield* State;
  const store = yield* makeStore;
  const listed = yield* store.list({ stack: stackName, stage });
  const replaced = yield* store.getReplacedResources({ stack: stackName, stage });

  return [...listed, ...Array.map(replaced, ({ fqn }) => fqn)];
});

const ownership = servingOwnership({
  stageResources,
  organization: Credentials.pipe(
    Effect.flatten,
    Effect.map(({ organization }) => organization),
    withPlanetscaleApi,
  ),
  fixtureDatabases: (organization) => fixtureDatabases(organization, physicalPrefix).pipe(withPlanetscaleApi),
  cloudflare: (effect) => withCloudflareApi(effect),
  deploy: deploy(servingStack),
  destroy: destroy(servingStack),
  awaitDatabaseAbsence: (target) => awaitDatabaseAbsence(target.organization, target.database).pipe(withPlanetscaleApi),
});

const fixture = beforeAll(ownership.start, hookTimeout);

afterAll(ownership.settle, hookTimeout);

const deployed = Effect.map(fixture, ({ deployed: outputs }) => outputs);

const journeyTarget = Effect.gen(function* () {
  const outputs = yield* deployed;

  if (outputs.urls.app === undefined) {
    return yield* Effect.die("The Website deployed without a URL.");
  }

  return { appUrl: outputs.urls.app, probeUrl: outputs.urls.probe, capability: outputs.capability };
});

const runIdOf = Effect.map(fixture, ({ runId }) => runId);

type Bindings = Effect.Success<ReturnType<typeof workerBindings>>;

const sorted = (targets: ReadonlyArray<string>) => Array.sort(Array.dedupe(targets), Order.String);

const serviceTargets = (bindings: Bindings) => sorted(Array.map(bindings.services, ({ service }) => service));

const hyperdriveTargets = (bindings: Bindings) => sorted(Array.map(bindings.hyperdrives, ({ id }) => id));

test(
  "the serving graph binds Website to gateway, gateway to auth and Onboarding, Onboarding to auth and auth to the restricted AuthHyperdrive",
  Effect.gen(function* () {
    const outputs = yield* deployed;
    const { app, api, auth, onboarding } = outputs.workers;

    const bindings = yield* Effect.all(
      {
        app: workerBindings(app),
        api: workerBindings(api),
        auth: workerBindings(auth),
        onboarding: workerBindings(onboarding),
        probe: workerBindings(outputs.workers.probe),
      },
      { concurrency: 1 },
    ).pipe(withCloudflareApi);

    const config = yield* hyperdriveConfig(outputs.hyperdrive.id).pipe(withCloudflareApi);

    expect(serviceTargets(bindings.app)).toEqual([api]);
    expect(serviceTargets(bindings.api)).toEqual(Array.sort([auth, onboarding], Order.String));
    expect(serviceTargets(bindings.onboarding)).toEqual([auth]);
    expect(serviceTargets(bindings.auth)).toEqual([]);
    expect(hyperdriveTargets(bindings.auth)).toEqual([outputs.hyperdrive.id]);
    expect(hyperdriveTargets(bindings.probe)).toEqual([outputs.hyperdrive.id]);
    expect(serviceTargets(bindings.probe)).toEqual([]);

    for (const name of ["app", "api", "onboarding", "probe"] as const) {
      expect(hyperdriveTargets(bindings[name])).toEqual(name === "probe" ? [outputs.hyperdrive.id] : []);
    }

    expect(config).toMatchObject({ status: 200, origin: { user: outputs.role.username } });
    expect(outputs.grants.originUser).toBe(outputs.role.username);

    expect(outputs.urls.auth).toBeUndefined();
    expect(outputs.urls.onboarding).toBeUndefined();
    expect(outputs.urls.app).toMatch(/^https:\/\//u);
  }),
  observationTimeout,
);

test(
  "a password client signs up, verifies, signs in, completes onboarding through the Website and signs out",
  Effect.gen(function* () {
    const target = yield* journeyTarget;
    const runId = yield* runIdOf;
    const origin = new URL(target.appUrl).origin;
    const outcome = yield* passwordJourney(target, runId).pipe(withFetch);
    const { userId } = outcome.signedUp;

    expect(outcome.signedUp).toEqual({
      status: 200,
      setCookies: [],
      sessionTokenIssued: false,
      email: outcome.email,
      role: "client",
      emailVerified: false,
      userId,
    });
    expect(outcome.link).toEqual({
      kind: "verification",
      origin,
      pathname: "/api/auth/verify-email",
      callbackURL: "/onboarding",
    });
    expect(outcome.verified).toEqual({ status: 302, location: "/onboarding", sessionCookieSet: true });
    expect(outcome.signedIn).toEqual({ status: 200, sessionCookieSet: true });
    expect(outcome.session).toEqual({ status: 200, user: { id: userId, email: outcome.email } });
    expect(outcome.created).toEqual({ status: 200, body: { userId, role: "client", status: "created" } });

    expect(outcome.replies).toEqual([
      ["in-progress", ["profile"]],
      ["in-progress", ["profile", "terms"]],
      ["in-progress", ["profile", "submit"]],
      ["finishing", ["submit"]],
    ]);
    expect(outcome.transitions).toEqual([
      ["not-started", ["profile"]],
      ["in-progress", ["profile"]],
      ["in-progress", ["profile", "terms"]],
      ["in-progress", ["profile", "submit"]],
      ["finishing", ["submit"]],
      ["completed", []],
    ]);
    expect(outcome.stored).toEqual(["completed", []]);
    expect(outcome.completed).toEqual({ status: 200, body: { userId, role: "client", status: "onboarded" } });

    expect(outcome.signedOut).toEqual({ status: 200, body: { success: true } });
    expect(outcome.replayed).toEqual(unauthorized);
  }),
  journeyTimeout,
);

test(
  "a second client signs in by magic link through the Website",
  Effect.gen(function* () {
    const target = yield* journeyTarget;
    const runId = yield* runIdOf;
    const origin = new URL(target.appUrl).origin;
    const outcome = yield* magicLinkJourney(target, runId).pipe(withFetch);

    expect(outcome.requested).toEqual({ status: 200, body: { status: true } });
    expect(outcome.link).toEqual({
      kind: "magic-link",
      origin,
      pathname: "/api/auth/magic-link/verify",
      callbackURL: "/onboarding",
    });
    expect(outcome.verified).toEqual({ status: 302, location: `${origin}/onboarding`, sessionCookieSet: true });
    expect(outcome.me).toMatchObject({ status: 200, body: { role: "client", status: "created" } });
  }),
  journeyTimeout,
);

const Identity = Schema.Struct({ ok: Schema.Struct({ currentUser: Schema.String, sessionUser: Schema.String }) });

const Denied = Schema.Struct({ ok: Schema.Struct({ createTable: Schema.String, truncate: Schema.String }) });

test(
  "the AuthHyperdrive connection logs in as the restricted principal and may not create or truncate",
  Effect.gen(function* () {
    const outputs = yield* deployed;
    const probe = (path: string) => probeAt(outputs.urls.probe, outputs.capability, path).pipe(withFetch);
    const identity = yield* probe("/sql/identity").pipe(Effect.flatMap(Schema.decodeUnknownEffect(Identity)));
    const denied = yield* probe("/sql/denied").pipe(Effect.flatMap(Schema.decodeUnknownEffect(Denied)));

    expect(identity.ok).toEqual({ currentUser: outputs.grants.principal, sessionUser: outputs.grants.principal });
    expect(denied.ok).toEqual({ createTable: "42501", truncate: "42501" });
  }),
  observationTimeout,
);

const GroupedWrite = Schema.Struct({
  ok: Schema.Struct({ rejection: Schema.NullOr(Schema.String), stored: Schema.Int }),
});

// Fails when Better Auth runs a group with no transaction on workerd, as it does when AsyncLocalStorage does not load
// (`@better-auth/core/dist/context/transaction.mjs:111-113`); a sign-up through the Website succeeds either way.
test(
  "a Better Auth grouped write that fails after its first insert rolls back through the AuthHyperdrive connection",
  Effect.gen(function* () {
    const outputs = yield* deployed;

    const outcome = yield* probeAt(outputs.urls.probe, outputs.capability, "/auth/grouped-write").pipe(
      withFetch,
      Effect.flatMap(Schema.decodeUnknownEffect(GroupedWrite)),
    );

    expect(outcome.ok).toEqual({ rejection: "planted account failure", stored: 0 });
  }),
  observationTimeout,
);
