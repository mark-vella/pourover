import { liveSuffix, oneInput } from "../../pourover/effect-services.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "src/fixture.ts";

const IMPORTS = `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
`;

const HEALTH = `${IMPORTS}
export class Health extends Context.Service<Health, { readonly check: Effect.Effect<"ok"> }>()("Health", {
  make: Effect.succeed({ check: Effect.succeed("ok" as const) }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
`;

const live = (name: string, code: string) => ({ name, filename: FILE, code, errors: [{ messageId: "liveSuffix" }] });

const kept = (name: string, code: string) => ({ name, filename: FILE, code });

ruleTester.run("live-suffix", liveSuffix, {
  valid: [
    kept("the class's own static layer", HEALTH),
    kept(
      "a variant layer under a descriptive name",
      `${HEALTH}export const healthAt = Layer.effect(Health, Health.make);`,
    ),
    kept(
      "a Live layer over a Domain block imported from a package",
      `${IMPORTS}import { Session } from "@pourover/onboarding/Session.middleware";
export const SessionLive = Layer.effect(Session, Effect.succeed(() => Effect.void));`,
    ),
    kept(
      "a Live layer of an HttpApi group",
      `${IMPORTS}export const HealthApiLive = HttpApiBuilder.group(Api, "health", (handlers) => handlers);`,
    ),
    kept(
      "a Live block layer built with toLayer",
      `${IMPORTS}export const RemindersLive = Reminders.toLayer(Effect.succeed(() => Effect.void));`,
    ),
    kept("a composition constant", `${HEALTH}const onboardingLive = Layer.mergeAll(Health.layer, Other.layer);`),
    kept(
      "a Live layer over a Context.Reference",
      `${IMPORTS}const Marker = Context.Reference("Marker", { defaultValue: () => "absent" });
const MarkerLive = Layer.succeed(Marker, "present");`,
    ),
    kept(
      "a Live layer over a class that does not extend Context.Service",
      `${IMPORTS}class Plain extends Base {}
const PlainLive = Layer.effect(Plain, Effect.succeed({}));`,
    ),
    kept(
      "a Live layer over another file's service class",
      `${IMPORTS}import { Health } from "./Health.ts";
export const HealthLive = Layer.effect(Health, Health.make);`,
    ),
    kept("a name that is only Live", `${HEALTH}const Live = Layer.effect(Health, Health.make);`),
    kept(
      "a Context member that is not Service",
      `${IMPORTS}class Tagged extends Context.Tag("Tagged")<Tagged, {}>() {}
const TaggedLive = Layer.succeed(Tagged, {});`,
    ),
    kept(
      "Context not imported from effect",
      `import * as Context from "./Context.ts";
import * as Layer from "effect/Layer";
class Mine extends Context.Service<Mine, {}>()("Mine", {}) {}
const MineLive = Layer.succeed(Mine, {});`,
    ),
    kept(
      "an aliased Layer member, which the docs list as passing",
      `${HEALTH}const effect = Layer.effect;
const HealthLive = effect(Health, Health.make);`,
    ),
  ],
  invalid: [
    live("a Live constant over the class", `${HEALTH}export const HealthLive = Layer.effect(Health, Health.make);`),
    live(
      "the shape missing-authority.test.ts held",
      `${IMPORTS}class OnboardingKit extends Context.Service<OnboardingKit, AggregateKit>()("Kit") {}
const KitLive = Layer.effect(OnboardingKit, kitOf(platform));`,
    ),
    live("Layer.succeed", `${HEALTH}const HealthLive = Layer.succeed(Health, { check: Effect.succeed("ok") });`),
    live(
      "a curried constructor",
      `${HEALTH}const HealthLive = Layer.succeed(Health)({ check: Effect.succeed("ok") });`,
    ),
    live(
      "a piped constructor",
      `${HEALTH}const HealthLive = Layer.effect(Health, Health.make).pipe(Layer.provide(x));`,
    ),
    live("the class's own layer renamed", `${HEALTH}export const HealthLive = Health.layer;`),
    live("the class's own layer piped", `${HEALTH}export const HealthLive = Health.layer.pipe(Layer.provide(x));`),
    live("a static layer function called", `${HEALTH}export const HealthLive = Health.layerAt("origin");`),
    live("a let binding", `${HEALTH}let HealthLive = Layer.effect(Health, Health.make);`),
    live(
      "an aliased Layer namespace",
      `import * as Context from "effect/Context";
import * as L from "effect/Layer";
class Health extends Context.Service<Health, {}>()("Health", {}) {}
const HealthLive = L.succeed(Health, {});`,
    ),
    live(
      "an aliased Context namespace",
      `import * as C from "effect/Context";
import * as Layer from "effect/Layer";
export class Health extends C.Service<Health, {}>()("Health", {}) {}
const HealthLive = Layer.succeed(Health, {});`,
    ),
    live(
      "named imports from effect",
      `import { Context, Layer } from "effect";
class Health extends Context.Service<Health, {}>()("Health", {}) {}
const HealthLive = Layer.succeed(Health, {});`,
    ),
    live(
      "an expression wrapped in satisfies",
      `${HEALTH}const HealthLive = Layer.effect(Health, Health.make) satisfies X;`,
    ),
    live(
      "a static Live field over this",
      `${IMPORTS}export class Health extends Context.Service<Health, {}>()("Health", {}) {
  static readonly layerLive = Layer.effect(this, this.make);
}`,
    ),
    live(
      "a static Live field over the class",
      `${IMPORTS}export class Health extends Context.Service<Health, {}>()("Health", {}) {
  static readonly HealthLive = Layer.succeed(Health, {});
}`,
    ),
  ],
});

const service = (surface: string) => `${IMPORTS}
type MailerService = ${surface};

export class Mailer extends Context.Service<Mailer, MailerService>()("Mailer", {}) {}
`;

const input = (name: string, code: string) => ({ name, filename: FILE, code, errors: [{ messageId: "oneInput" }] });

ruleTester.run("one-input", oneInput, {
  valid: [
    kept("one named input", service("{ readonly send: (input: { readonly to: string }) => Effect.Effect<void> }")),
    kept("no input", service("{ readonly check: () => Effect.Effect<void>; readonly ready: Effect.Effect<void> }")),
    kept("a lone domain record", service("{ readonly record: (request: CaseErasureRequest) => Effect.Effect<void> }")),
    kept(
      "a destructured input",
      service("{ readonly get: ({ cookie }: { readonly cookie: string }) => Effect.Effect<void> }"),
    ),
    kept("a this parameter and one input", service("{ send(this: Mailer, input: Message): Effect.Effect<void> }")),
    kept(
      "a callback's own parameters inside the one input",
      service(
        "{ readonly withAdmin: (input: { readonly use: (a: A, b: B) => Effect.Effect<void> }) => Effect.Effect<void> }",
      ),
    ),
    kept(
      "a two-parameter function that is not on a service",
      `${IMPORTS}type Helper = { readonly join: (a: string, b: string) => string };`,
    ),
    kept(
      "a service type imported from another file",
      `${IMPORTS}import type { MailerService } from "./MailerService.ts";
export class Mailer extends Context.Service<Mailer, MailerService>()("Mailer", {}) {}`,
    ),
    kept(
      "an intersection, which the docs list as passing",
      `${IMPORTS}type A = { readonly send: (a: string, b: string) => Effect.Effect<void> };
export class Mailer extends Context.Service<Mailer, A & B>()("Mailer", {}) {}`,
    ),
    kept(
      "a non-literal service type",
      `${IMPORTS}export class Names extends Context.Service<Names, ReadonlyArray<string>>()("Names", {}) {}`,
    ),
    kept(
      "a member typed through a function type alias, which the docs list as passing",
      `${IMPORTS}type Send = (to: string, body: string) => Effect.Effect<void>;
type MailerService = { readonly send: Send };
export class Mailer extends Context.Service<Mailer, MailerService>()("Mailer", {}) {}`,
    ),
    kept(
      "a two-parameter alias of the same name that is not a type literal",
      `${IMPORTS}type MailerService = Pick<Other, "send">;
export class Mailer extends Context.Service<Mailer, MailerService>()("Mailer", {}) {}`,
    ),
  ],
  invalid: [
    input("two parameters", service("{ readonly send: (to: string, body: string) => Effect.Effect<void> }")),
    input(
      "three parameters",
      service("{ readonly send: (to: string, body: string, at: Date) => Effect.Effect<void> }"),
    ),
    input("a method signature", service("{ send(to: string, body: string): Effect.Effect<void> }")),
    input("a rest parameter", service("{ readonly send: (...parts: ReadonlyArray<string>) => Effect.Effect<void> }")),
    input(
      "an optional second parameter",
      service("{ readonly send: (to: string, body?: string) => Effect.Effect<void> }"),
    ),
    input(
      "a this parameter and two inputs",
      service("{ send(this: Mailer, to: string, body: string): Effect.Effect<void> }"),
    ),
    input(
      "a generic operation",
      service("{ readonly forward: <R>(request: Request, binding: Binding<R>) => Effect.Effect<Response> }"),
    ),
    input(
      "an exported type alias",
      `${IMPORTS}export type MailerService = { readonly send: (to: string, body: string) => Effect.Effect<void> };
export class Mailer extends Context.Service<Mailer, MailerService>()("Mailer", {}) {}`,
    ),
    input(
      "an interface",
      `${IMPORTS}interface MailerService { readonly send: (to: string, body: string) => Effect.Effect<void> }
export class Mailer extends Context.Service<Mailer, MailerService>()("Mailer", {}) {}`,
    ),
    input(
      "an inline type literal",
      `${IMPORTS}export class Mailer extends Context.Service<Mailer, { readonly send: (to: string, body: string) => Effect.Effect<void> }>()("Mailer", {}) {}`,
    ),
    input(
      "an aliased Context namespace",
      `import * as C from "effect/Context";
type MailerService = { readonly send: (to: string, body: string) => void };
export class Mailer extends C.Service<Mailer, MailerService>()("Mailer", {}) {}`,
    ),
    {
      name: "two operations, each reported",
      filename: FILE,
      code: service(
        "{ readonly a: (x: 1, y: 2) => void; readonly b: (x: 1, y: 2) => void; readonly c: (x: 1) => void }",
      ),
      errors: [{ messageId: "oneInput" }, { messageId: "oneInput" }],
    },
  ],
});
