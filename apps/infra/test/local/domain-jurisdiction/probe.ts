import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";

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

const record = (calls: Array<NamespaceCall>, restriction: Restriction, name: string, real: Namespace): Namespace => ({
  getByName: (id, options) => {
    calls.push({ namespace: name, op: "getByName", arg: id });

    return real.getByName(id, options);
  },
  get: (id, options) => real.get(id, options),
  idFromName: (id) => real.idFromName(id),
  idFromString: (id) => real.idFromString(id),
  newUniqueId: (options) => real.newUniqueId(options),
  jurisdiction: (jurisdiction) => {
    calls.push({ namespace: name, op: "jurisdiction", arg: jurisdiction });

    if (restriction === "unexpected") {
      throw new Error(UNEXPECTED);
    }

    return record(calls, restriction, `${name}@${jurisdiction}`, real.jurisdiction(jurisdiction));
  },
});

export const recordingEnvironment = (calls: Array<NamespaceCall>, restriction: Restriction) =>
  Layer.effect(
    Cloudflare.Workers.WorkerEnvironment,
    // Planning runs without an environment, as the platform's own binding code expects.
    Effect.map(Cloudflare.Workers.WorkerEnvironment, (env) =>
      env === undefined
        ? env
        : Record.map(env, (value, name) => (isNamespace(value) ? record(calls, restriction, name, value) : value)),
    ),
  );
