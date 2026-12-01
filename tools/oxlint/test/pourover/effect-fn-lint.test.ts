import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { lintFixture } from "../support/real-lint.ts";
import type { Fixture } from "../support/real-lint.ts";

type Rejection = Fixture & { readonly codes: ReadonlyArray<string> };

// A passing fixture may raise rules outside this suite, such as `effecttsgo(async-function)`; it names them exactly.
type Passing = Fixture & { readonly otherCodes?: ReadonlyArray<string> };

const WORKSPACE = {
  configs: [".oxlintrc.json", "tsconfig.base.json"],
  linked: ["node_modules", "tools", "apps/backend/node_modules"],
  tsconfig: { extends: "./tsconfig.base.json", include: ["apps/**/*.ts"] },
};

const OPPORTUNITY = "effecttsgo(effect-fn-opportunity)";

const ANNOTATED = "pourover-effect-fn(no-annotated-gen-wrapper)";

const NESTED_YIELD = "pourover-effect-fn(no-nested-yield)";

const ASYNC_FUNCTION = "effecttsgo(async-function)";

const lint = (fixture: Fixture) => lintFixture(WORKSPACE, fixture);

const rejecting: ReadonlyArray<Rejection> = [
  {
    name: "submitOver, an arrow whose body is Effect.gen",
    file: "apps/backend/test/Onboarding.test.ts",
    source: `import * as Effect from "effect/Effect";

export const submitOver = (count: number) =>
  Effect.gen(function* () {
    const one = yield* Effect.succeed(count);

    return { one };
  });
`,
    codes: [OPPORTUNITY],
  },
  {
    name: "targetsWatchedAt, an arrow that collects into a local and returns it",
    file: "apps/backend/test/subscription.test.ts",
    source: `import * as Effect from "effect/Effect";

export const targetsWatchedAt = (next: string) =>
  Effect.gen(function* () {
    const targets: Array<string> = [];

    yield* Effect.sync(() => targets.push(next));

    return targets;
  });
`,
    codes: [OPPORTUNITY],
  },
  {
    name: "withRequestBounds, a generic arrow with an explicit return type",
    file: "apps/backend/src/RequestBounds.ts",
    source: `import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const withRequestBounds = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R | HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (request.method !== "POST") {
      return yield* app;
    }

    return HttpServerResponse.empty({ status: 415 });
  });
`,
    codes: [ANNOTATED],
  },
  {
    name: "a yield* nested in a property access",
    file: "apps/backend/src/PublicUrl.ts",
    source: `import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const publicUrl = Effect.gen(function* () {
  return (yield* Config.URL("PUBLIC_API_URL")).href;
});
`,
    codes: [NESTED_YIELD],
  },
];

const passing: ReadonlyArray<Passing> = [
  {
    name: "a yield* bound to a constant before its property is read",
    file: "apps/backend/src/PublicUrl.ts",
    source: `import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const publicUrl = Effect.gen(function* () {
  const url = yield* Config.URL("PUBLIC_API_URL");

  return url.href;
});
`,
  },
  {
    name: "an it.effect callback that returns Effect.gen",
    file: "apps/backend/test/Probe.test.ts",
    source: `import * as Effect from "effect/Effect";

import { expect, it } from "@effect/vitest";

it.effect("adds", () =>
  Effect.gen(function* () {
    const sum = yield* Effect.succeed(1 + 1);

    expect(sum).toBe(2);
  }),
);
`,
  },
  {
    name: "Effect.fnUntraced, generic with Effect.gen.Return",
    file: "apps/backend/src/RequestBounds.ts",
    source: `import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const withRequestBounds = Effect.fnUntraced(function* <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.gen.Return<HttpServerResponse.HttpServerResponse, E, R | HttpServerRequest.HttpServerRequest> {
  const request = yield* HttpServerRequest.HttpServerRequest;

  if (request.method !== "POST") {
    return yield* app;
  }

  return HttpServerResponse.empty({ status: 415 });
});
`,
  },
  {
    name: "a function that returns an Effect other than Effect.gen",
    file: "apps/backend/src/Probe.ts",
    source: `import * as Effect from "effect/Effect";

export const doubled = (count: number) => Effect.succeed(count * 2);
`,
  },
  {
    name: "a function with more than a lone return of Effect.gen",
    file: "apps/backend/src/Probe.ts",
    source: `import * as Effect from "effect/Effect";

export const doubled = (count: number) => {
  const twice = count * 2;

  return Effect.gen(function* () {
    const one = yield* Effect.succeed(twice);

    return one;
  });
};
`,
  },
  {
    name: "an object getter that returns Effect.gen",
    file: "apps/backend/src/Probe.ts",
    source: `import * as Effect from "effect/Effect";

export const counter = {
  get effect(): Effect.Effect<{ readonly value: number }> {
    return Effect.gen(function* () {
      const value = yield* Effect.succeed(1);

      return { value };
    });
  },
};
`,
  },
  {
    name: "a class getter that returns Effect.gen",
    file: "apps/backend/src/Probe.ts",
    source: `import * as Effect from "effect/Effect";

export class Counter {
  get effect(): Effect.Effect<{ readonly value: number }> {
    return Effect.gen(function* () {
      const value = yield* Effect.succeed(1);

      return { value };
    });
  }
}
`,
  },
  {
    name: "an async function that resolves to Effect.gen",
    file: "apps/backend/src/Probe.ts",
    source: `import * as Effect from "effect/Effect";

export const plan = async (count: number): Promise<Effect.Effect<number>> =>
  Effect.gen(function* () {
    const value = yield* Effect.succeed(count);

    return value + 1;
  });
`,
    otherCodes: [ASYNC_FUNCTION],
  },
];

describe("Effect.gen wrappers and nested yield* through the real oxlint and the checked-in configs", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect.each(rejecting)(
      "rejects: $name",
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* lint(fixture);

          expect(result).toStrictEqual({ exitCode: 1, codes: fixture.codes });
        }),
      30_000,
    );

    withFiles.effect.each(passing)(
      "passes: $name",
      ({ otherCodes = [], ...fixture }) =>
        Effect.gen(function* () {
          const result = yield* lint(fixture);

          expect(result.codes).not.toContain(OPPORTUNITY);
          expect(result.codes).not.toContain(ANNOTATED);
          expect(result.codes).not.toContain(NESTED_YIELD);
          expect(result).toStrictEqual({ exitCode: otherCodes.length === 0 ? 0 : 1, codes: otherCodes });
        }),
      30_000,
    );
  });
});
