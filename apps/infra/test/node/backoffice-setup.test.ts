import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { expect, it } from "@effect/vitest";

import { readBackofficeSetup } from "../../src/Backoffice.ts";

const issuer = "https://pourover-test.cloudflareaccess.com";

const setupFrom = (env: Record<string, string>) =>
  readBackofficeSetup.pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(env)));

it.effect("deploys the backoffice only with both the owner and the Access team domain", () =>
  Effect.gen(function* () {
    const complete = yield* setupFrom({
      BACKOFFICE_OWNER_EMAIL: " Owner@Example.TEST ",
      BACKOFFICE_ACCESS_ISSUER: issuer,
    });

    const none = yield* setupFrom({});

    const ownerOnly = yield* setupFrom({ BACKOFFICE_OWNER_EMAIL: "owner@example.test" });

    const issuerOnly = yield* setupFrom({ BACKOFFICE_ACCESS_ISSUER: issuer });

    const foreignIssuer = yield* setupFrom({
      BACKOFFICE_OWNER_EMAIL: "owner@example.test",
      BACKOFFICE_ACCESS_ISSUER: "https://evil.example.com",
    });

    const badOwner = yield* setupFrom({ BACKOFFICE_OWNER_EMAIL: "owner", BACKOFFICE_ACCESS_ISSUER: issuer });

    expect({ complete, none, ownerOnly, issuerOnly, foreignIssuer, badOwner }).toStrictEqual({
      complete: Option.some({ ownerEmail: "owner@example.test", issuer }),
      none: Option.none(),
      ownerOnly: Option.none(),
      issuerOnly: Option.none(),
      foreignIssuer: Option.none(),
      badOwner: Option.none(),
    });
  }),
);
