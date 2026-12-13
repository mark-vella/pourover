import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

export interface NamespaceCall {
  readonly namespace: string;
  readonly op: "jurisdiction" | "getByName";
  readonly arg: string;
}

export type Restriction = "delegate" | "unexpected";

const UNEXPECTED = "probe: unexpected jurisdiction failure";

interface GetOptions {
  readonly locationHint?: string;
}

interface UniqueOptions {
  readonly jurisdiction?: string;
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
const routed = (namespace: string, placed: string, id: string) =>
  Option.match(String.indexOf("/")(id), {
    onNone: () => ({ namespace: `${namespace}${placed}`, arg: id }),
    onSome: (slash) => ({ namespace: `${String.slice(0, slash)(id)}${placed}`, arg: String.slice(slash + 1)(id) }),
  });

const record = (
  calls: Array<NamespaceCall>,
  restriction: Restriction,
  name: string,
  placed: string,
  real: Namespace,
): Namespace => ({
  getByName: (id, options) => {
    calls.push({ ...routed(name, placed, id), op: "getByName" });

    return real.getByName(id, options);
  },
  get: (id, options) => real.get(id, options),
  idFromName: (id) => real.idFromName(id),
  idFromString: (id) => real.idFromString(id),
  newUniqueId: (options) => real.newUniqueId(options),
  jurisdiction: (jurisdiction) => {
    calls.push({ namespace: `${name}${placed}`, op: "jurisdiction", arg: jurisdiction });

    if (restriction === "unexpected") {
      throw new Error(UNEXPECTED);
    }

    return record(calls, restriction, name, `${placed}@${jurisdiction}`, real.jurisdiction(jurisdiction));
  },
});

export const recordingEnvironment = (calls: Array<NamespaceCall>, restriction: Restriction) =>
  Layer.effect(
    Cloudflare.Workers.WorkerEnvironment,
    // Planning runs without an environment, as the platform's own binding code expects.
    Effect.map(Cloudflare.Workers.WorkerEnvironment, (env) =>
      env === undefined
        ? env
        : Record.map(env, (value, name) => (isNamespace(value) ? record(calls, restriction, name, "", value) : value)),
    ),
  );
