import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { exportJWK, generateKeyPair } from "jose";

import * as Cloudflare from "@alchemy.run/cloudflare";

import ApiWorker from "@pourover/backend";
import {
  BACKOFFICE_ACCESS_AUDIENCE,
  BACKOFFICE_ACCESS_ISSUER,
  PUBLIC_BACKOFFICE_URL,
} from "@pourover/backend/access/BackofficeAccess";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { BackofficeGateway } from "@pourover/backend/backoffice/binding";
import { compatibility } from "@pourover/backend/compatibility";
import { WwwBackoffice } from "@pourover/www-backoffice/binding";

import { cloudflareDomainProviders } from "../../../src/providers.ts";
import StubOnboardingWorker from "../www-app/onboarding/worker.ts";
import BackofficeAuthWorker from "./auth/worker.ts";
import { configuredBackoffice, ownerEmail } from "./client.ts";
import BackofficeGatewayFixture from "./gateway/worker.ts";
import { AccessKeyFixture } from "./keys/binding.ts";
import AccessKeyFixtureWorker from "./keys/worker.ts";
import { AuthBindingProbe } from "./probe/binding.ts";
import AuthBindingProbeWorker from "./probe/worker.ts";

export type BackofficeOrigin = "edge" | "website" | "withoutBackofficeUrl";

// Alchemy enrolls a Worker in Access only outside local mode, so this policy creates nothing here
// (`@alchemy.run/cloudflare/src/Workers/WorkerAsyncBindings.ts:99-104`).
const localAccess = { policies: [{ decision: "allow" as const, include: [{ email: ownerEmail }] }] };

const configured = (name: string) =>
  Function.pipe(
    Array.findFirst(configuredBackoffice, (input) => input.name === name),
    Option.match({ onNone: () => "", onSome: ({ text }) => text }),
  );

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const edgeKey = Effect.gen(function* () {
  const { publicKey, privateKey } = yield* Effect.promise(() => generateKeyPair("RS256", { extractable: true }));

  const [exportedPublic, exportedPrivate] = yield* Effect.promise(() =>
    Promise.all([exportJWK(publicKey), exportJWK(privateKey)]),
  );

  const publicJwk = yield* encodeJson({ ...exportedPublic, kid: "edge", alg: "RS256", use: "sig" });
  const privateJwk = yield* encodeJson(exportedPrivate);

  return { kid: "edge", publicJwk, privateJwk };
}).pipe(Effect.orDie);

export const websiteStack = (name: string, origin: BackofficeOrigin) =>
  Alchemy.Stack(
    name,
    { providers: cloudflareDomainProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const { api, auth, probe, keys, backofficeGateway } = yield* Effect.all(
        {
          api: ApiWorker,
          auth: AuthWorker,
          probe: AuthBindingProbe,
          keys: AccessKeyFixture,
          backofficeGateway: BackofficeGateway,
        },
        { concurrency: 1 },
      ).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway and Website against the real auth implementation on an in-memory store.
        Effect.provide(
          Layer.mergeAll(StubOnboardingWorker, AuthBindingProbeWorker).pipe(
            Layer.provideMerge(BackofficeGatewayFixture),
            Layer.provideMerge(BackofficeAuthWorker),
            Layer.provideMerge(AccessKeyFixtureWorker),
          ),
        ),
      );

      const website = yield* WwwBackoffice(backofficeGateway, compatibility, localAccess);
      const key = yield* edgeKey;

      const edge = yield* Cloudflare.Worker("AccessEdgeFixture", {
        main: "test/local/backoffice/edge/worker.ts",
        compatibility,
        env: {
          WEBSITE: website,
          EDGE_SIGNING_JWK: key.privateJwk,
          EDGE_KID: key.kid,
          EDGE_ISSUER: configured(BACKOFFICE_ACCESS_ISSUER),
          EDGE_AUDIENCE: configured(BACKOFFICE_ACCESS_AUDIENCE),
          EDGE_EMAIL: ownerEmail,
        },
      });

      yield* auth.bind`PUBLIC_APP_URL`({ env: { PUBLIC_APP_URL: api.url.as<string>() } });
      yield* auth.bind`PUBLIC_API_URL`({ env: { PUBLIC_API_URL: api.url.as<string>() } });

      const backofficeUrl = origin === "edge" ? edge.url.as<string>() : website.url.as<string>();

      const backofficeUrlBinding =
        origin === "withoutBackofficeUrl"
          ? []
          : [{ type: "plain_text" as const, name: PUBLIC_BACKOFFICE_URL, text: backofficeUrl }];

      const bindings = [
        ...Array.map(configuredBackoffice, (input) => ({
          type: "plain_text" as const,
          name: input.name,
          text: input.text,
        })),
        ...backofficeUrlBinding,
      ];

      yield* auth.bind`BACKOFFICE`({ bindings });
      yield* backofficeGateway.bind`BACKOFFICE`({ bindings });

      return {
        gateway: api.url.as<string>(),
        probe: probe.url.as<string>(),
        keys: keys.url.as<string>(),
        website: website.url.as<string>(),
        edge: edge.url.as<string>(),
        edgePublicJwk: key.publicJwk,
      };
    }),
  );
