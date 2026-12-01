import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { describe, expect, it } from "@effect/vitest";

import { DatabaseProtection, ProtectionNotChanged } from "../src/DatabaseProtection.ts";

/** One request the stand-in PlanetScale received: its method, URL, the credential it sent, and its body. */
type Recorded = {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
  readonly body: unknown;
};

const database = {
  id: "db-1",
  url: "https://api.planetscale.test/v1/organizations/acme/databases/pourover-database-prod-x",
  branches_url: "https://api.planetscale.test/v1/organizations/acme/databases/pourover-database-prod-x/branches",
  ready: true,
  region: {
    id: "r-1",
    provider: "AWS",
    enabled: true,
    public_ip_addresses: [],
    display_name: "AWS eu-central-1",
    location: "Frankfurt",
    slug: "eu-central",
    current_default: false,
    mysql_supported: true,
    postgresql_supported: true,
    neki_supported: false,
  },
  html_url: "https://app.planetscale.test/acme/pourover-database-prod-x",
  name: "pourover-database-prod-x",
  state: "ready",
  created_at: "2026-11-01T00:00:00.000Z",
  updated_at: "2026-11-01T00:00:00.000Z",
  kind: "postgresql",
};

const Json = Schema.fromJsonString(Schema.Unknown);

class ProvidersDied extends Schema.TaggedError<ProvidersDied, { readonly brand: unique symbol }>()("ProvidersDied", {
  message: Schema.String,
}) {}

/**
 * `DatabaseProtection` over a stack whose PlanetScale login is a fake token and whose HTTP client answers every request
 * with `status` and records it, as the census's stack resolves a real one (`Alchemist/Operations.ts:302-310`). With
 * `providers`, the stack's providers resolve no login (`no-login`), or die while they build (`die`), as
 * `Planetscale.providers()` can, which ends in `Layer.orDie`.
 */
const protectionAnswering = (status: number, providers?: "no-login" | "die") => {
  const recorded: globalThis.Array<Recorded> = [];

  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      const text = Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : "";
      const decoded = text === "" ? Effect.undefined : Schema.decodeEffect(Json)(text);
      const body = yield* decoded;

      recorded.push({
        method: request.method,
        url: request.url,
        authorization: request.headers["authorization"] ?? "",
        body,
      });

      const answer = status === 200 ? database : { code: status === 404 ? "not_found" : "unavailable", message: "no" };
      const encoded = yield* Schema.encodeEffect(Json)(answer);

      return HttpClientResponse.fromWeb(
        request,
        new Response(encoded, { status, headers: { "content-type": "application/json" } }),
      );
    }).pipe(Effect.orDie),
  );

  const login = Layer.succeed(
    Credentials,
    Effect.succeed({
      type: "oauth" as const,
      accessToken: Redacted.make("fake-token"),
      organization: "acme",
      apiBaseUrl: "https://api.planetscale.test/v1",
    }),
  );

  const http = Layer.succeed(HttpClient.HttpClient, client);

  const died = ProvidersDied.make({ message: "providers died" }).pipe(Effect.die, Layer.effectDiscard);

  const resolved = Match.value(providers).pipe(
    Match.when("no-login", () => http),
    Match.when("die", () => Layer.mergeAll(login, http, died)),
    Match.orElse(() => Layer.mergeAll(login, http)),
  );

  const stack = Alchemy.Stack(
    "ProtectionTest",
    {
      providers: resolved,
      state: Layer.succeed(State, InMemoryService()),
    },
    Effect.succeed({}),
  );

  const layer = DatabaseProtection.layerPlanetscale({ stack, profile: Option.none() }).pipe(
    Layer.provide(Alchemist.layer()),
  );

  return { recorded, layer };
};

const target = { organization: "acme", database: "pourover-database-prod-x" };

/** The protection the layer builds, in the test's own scope. */
const protectionIn = (layer: ReturnType<typeof protectionAnswering>["layer"]) =>
  Effect.map(Layer.build(layer), (context) => Context.get(context, DatabaseProtection));

describe("DatabaseProtection", () => {
  it.effect("turns the protection off and back on through PlanetScale's settings call, with the stack's login", () =>
    Effect.gen(function* () {
      const { recorded, layer } = protectionAnswering(200);

      const protection = yield* protectionIn(layer);

      yield* protection.lift(target);

      const on = yield* protection.protect(target);

      expect(on).toBe("on");
      expect(recorded).toStrictEqual([
        {
          method: "PATCH",
          url: "https://api.planetscale.test/v1/organizations/acme/databases/pourover-database-prod-x",
          authorization: "Bearer fake-token",
          body: { deletion_protected: false },
        },
        {
          method: "PATCH",
          url: "https://api.planetscale.test/v1/organizations/acme/databases/pourover-database-prod-x",
          authorization: "Bearer fake-token",
          body: { deletion_protected: true },
        },
      ]);
    }),
  );

  it.effect("answers gone when PlanetScale no longer has the database", () =>
    Effect.gen(function* () {
      const { layer } = protectionAnswering(404);

      const protection = yield* protectionIn(layer);
      const state = yield* protection.protect(target);

      expect(state).toBe("gone");
    }),
  );

  it.effect("fails, naming the database, when PlanetScale does not answer", () =>
    Effect.gen(function* () {
      const { layer } = protectionAnswering(403);

      const protection = yield* protectionIn(layer);
      const exit = yield* Effect.exit(protection.lift(target));

      expect(
        Exit.findErrorOption(exit).pipe(
          Option.filter(Schema.is(ProtectionNotChanged)),
          Option.map(({ database: name }) => name),
        ),
      ).toStrictEqual(Option.some("pourover-database-prod-x"));
    }),
  );

  it.effect.each([
    { providers: "no-login" as const, says: "the PlanetScale providers resolved no Credentials" },
    { providers: "die" as const, says: "providers died" },
  ])("fails, naming the database, and sends nothing when the providers $providers", ({ providers, says }) =>
    Effect.gen(function* () {
      const { recorded, layer } = protectionAnswering(200, providers);

      const protection = yield* protectionIn(layer);
      const lifted = yield* Effect.exit(protection.lift(target));
      const turnedOn = yield* Effect.exit(protection.protect(target).pipe(Effect.asVoid));

      const failures = Array.map([lifted, turnedOn], (exit) =>
        Exit.findErrorOption(exit).pipe(
          Option.filter(Schema.is(ProtectionNotChanged)),
          Option.map(({ database: name, message }) => ({ name, says: String.includes(says)(message) })),
        ),
      );

      expect(failures).toStrictEqual([
        Option.some({ name: "pourover-database-prod-x", says: true }),
        Option.some({ name: "pourover-database-prod-x", says: true }),
      ]);
      expect(recorded).toStrictEqual([]);
    }),
  );
});
