import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

/** One recorded Durable Object namespace call observed by the jurisdiction probe. */
export interface NamespaceCall {
  /** Routed Durable Object namespace name, including any recorded `@jurisdiction` suffix. */
  readonly namespace: string;
  /** Namespace method invoked on the binding. */
  readonly op: "jurisdiction" | "getByName";
  /** Object key or jurisdiction string passed to the method. */
  readonly arg: string;
}

/** Behavior when `jurisdiction()` is called on a wrapped Durable Object namespace. */
export type Restriction = "delegate" | "unexpected";

const UNEXPECTED = "probe: unexpected jurisdiction failure";

interface GetOptions {
  readonly locationHint?: string | undefined;
}

interface UniqueOptions {
  readonly jurisdiction?: string | undefined;
}

interface ObjectId {
  readonly toString: () => string;
}

// The methods Alchemy calls on a namespace binding (@alchemy.run/cloudflare src/Workers/DurableObject.ts makeNamespace).
interface Namespace {
  readonly getByName: (name: string, options?: GetOptions) => object;
  readonly get: (id: ObjectId, options?: GetOptions) => object;
  readonly idFromName: (name: string) => ObjectId;
  readonly idFromString: (id: string) => ObjectId;
  readonly newUniqueId: (options?: UniqueOptions) => ObjectId;
  readonly jurisdiction: (jurisdiction: string) => Namespace;
}

const isNamespace = (value: unknown): value is Namespace =>
  Predicate.hasProperty(value, "getByName") && Predicate.isFunction(value.getByName);

// Every object of a model lives in its one class, `<Model>.Domain`, named `<Model>.<Route>/<key>`
// (`multiplexedName` in @alchemy.run/domain src/DurableObjects.ts): a call is recorded at its route.
const routed = (input: { readonly namespace: string; readonly placed: string; readonly id: string }) =>
  Option.match(Function.pipe(input.id, String.indexOf("/")), {
    onNone: () => ({ namespace: `${input.namespace}${input.placed}`, arg: input.id }),
    onSome: (slash) => ({
      namespace: `${Function.pipe(input.id, String.slice(0, slash))}${input.placed}`,
      arg: Function.pipe(input.id, String.slice(slash + 1)),
    }),
  });

const record = (input: {
  readonly calls: Array<NamespaceCall>;
  readonly restriction: Restriction;
  readonly name: string;
  readonly placed: string;
  readonly real: Namespace;
}): Namespace => ({
  getByName: (id, options) => {
    input.calls.push({ ...routed({ namespace: input.name, placed: input.placed, id }), op: "getByName" });

    return input.real.getByName(id, options);
  },
  get: (id, options) => input.real.get(id, options),
  idFromName: (id) => input.real.idFromName(id),
  idFromString: (id) => input.real.idFromString(id),
  newUniqueId: (options) => input.real.newUniqueId(options),
  jurisdiction: (jurisdiction) => {
    input.calls.push({ namespace: `${input.name}${input.placed}`, op: "jurisdiction", arg: jurisdiction });

    if (input.restriction === "unexpected") {
      throw new Error(UNEXPECTED);
    }

    return record({
      ...input,
      placed: `${input.placed}@${jurisdiction}`,
      real: input.real.jurisdiction(jurisdiction),
    });
  },
});

/** Returns a layer that wraps WorkerEnvironment Durable Object namespaces to record jurisdiction and getByName calls. */
export const recordingEnvironment = (calls: Array<NamespaceCall>, restriction: Restriction) =>
  Layer.effect(
    Cloudflare.Workers.WorkerEnvironment,
    // Planning runs without an environment, as the platform's own binding code expects.
    Effect.map(Cloudflare.Workers.WorkerEnvironment, (env) => {
      if (env === undefined) {
        return env;
      }

      return Record.map(env, (value, name) =>
        isNamespace(value) ? record({ calls, restriction, name, placed: "", real: value }) : value,
      );
    }),
  );
