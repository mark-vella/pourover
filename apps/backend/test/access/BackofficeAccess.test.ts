import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";

import { assert, describe, it } from "@effect/vitest";

import { readBackofficeAccess, readBackofficeUrl } from "../../src/access/BackofficeAccess.ts";

const configured = {
  BACKOFFICE_OWNER_EMAIL: "owner@example.test",
  BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com",
  BACKOFFICE_ACCESS_AUDIENCE: "aud-tag-1",
};

const read = (env: Record.ReadonlyRecord<string, string>) =>
  readBackofficeAccess.pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(env)),
    Effect.map(
      Option.match({
        onNone: () => "unconfigured",
        onSome: ({ ownerEmail, application }) => `${ownerEmail} ${application.issuer} ${application.audience}`,
      }),
    ),
  );

const atRuntime = (env: Record.ReadonlyRecord<string, string>) => read({ ALCHEMY_PHASE: "runtime", ...env });

describe("readBackofficeAccess", () => {
  it.effect("is configured only when all three inputs are present and valid, and never fails", () =>
    Effect.gen(function* () {
      const without = (name: keyof typeof configured) => Record.remove(configured, name);

      const cases = {
        complete: configured,
        "owner email missing": without("BACKOFFICE_OWNER_EMAIL"),
        "issuer missing": without("BACKOFFICE_ACCESS_ISSUER"),
        "audience missing": without("BACKOFFICE_ACCESS_AUDIENCE"),
        "owner email only": { BACKOFFICE_OWNER_EMAIL: configured.BACKOFFICE_OWNER_EMAIL },
        nothing: {},
        "owner email invalid": { ...configured, BACKOFFICE_OWNER_EMAIL: "owner at example.test" },
        "owner email empty": { ...configured, BACKOFFICE_OWNER_EMAIL: "  " },
        "issuer not an Access team": { ...configured, BACKOFFICE_ACCESS_ISSUER: "https://attacker.example" },
        "issuer over http": { ...configured, BACKOFFICE_ACCESS_ISSUER: "http://pourover-test.cloudflareaccess.com" },
        "issuer with a path": {
          ...configured,
          BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com/cdn-cgi",
        },
        "audience empty": { ...configured, BACKOFFICE_ACCESS_AUDIENCE: "" },
        "audience with whitespace": { ...configured, BACKOFFICE_ACCESS_AUDIENCE: "aud tag" },
      };

      const results = yield* Effect.forEach(
        Record.toEntries(cases),
        ([name, env]) => atRuntime(env).pipe(Effect.map((result) => [name, result] as const)),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(Record.fromEntries(results), {
        complete: "owner@example.test https://pourover-test.cloudflareaccess.com aud-tag-1",
        "owner email missing": "unconfigured",
        "issuer missing": "unconfigured",
        "audience missing": "unconfigured",
        "owner email only": "unconfigured",
        nothing: "unconfigured",
        "owner email invalid": "unconfigured",
        "owner email empty": "unconfigured",
        "issuer not an Access team": "unconfigured",
        "issuer over http": "unconfigured",
        "issuer with a path": "unconfigured",
        "audience empty": "unconfigured",
        "audience with whitespace": "unconfigured",
      });
    }),
  );

  it.effect("trims and lowercases the owner email, as the signed and the account email are", () =>
    Effect.gen(function* () {
      const result = yield* atRuntime({ ...configured, BACKOFFICE_OWNER_EMAIL: "  Owner@Example.TEST\n" });

      assert.strictEqual(result, "owner@example.test https://pourover-test.cloudflareaccess.com aud-tag-1");
    }),
  );

  it.effect("reads nothing while Alchemy plans the deployment", () =>
    Effect.gen(function* () {
      const result = yield* read(configured);

      assert.strictEqual(result, "unconfigured");
    }),
  );
});

describe("readBackofficeUrl", () => {
  it.effect("accepts only website URLs and keeps invalid values optional", () =>
    Effect.gen(function* () {
      const values = [
        undefined,
        "not a url",
        "mailto:owner@example.test",
        "ftp://example.test",
        "file:///tmp/backoffice",
        "https://backoffice.example.test",
        "http://localhost:1337",
      ];

      const origins = yield* Effect.forEach(
        values,
        (url) =>
          readBackofficeUrl.pipe(
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromUnknown(url === undefined ? {} : { PUBLIC_BACKOFFICE_URL: url }),
            ),
            Effect.map((value) => Option.getOrNull(Option.map(value, ({ origin }) => origin))),
          ),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(origins, [
        null,
        null,
        null,
        null,
        null,
        "https://backoffice.example.test",
        "http://localhost:1337",
      ]);
    }),
  );
});
