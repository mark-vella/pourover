import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

export interface NamespaceCall {
  readonly namespace: string;
  readonly name: string;
}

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
interface Namespace<Stub extends object = object> {
  readonly getByName: (name: string, options?: GetOptions) => Stub;
  readonly get: (id: ObjectId, options?: GetOptions) => Stub;
  readonly idFromName: (name: string) => ObjectId;
  readonly idFromString: (id: string) => ObjectId;
  readonly newUniqueId: (options?: UniqueOptions) => ObjectId;
  readonly jurisdiction: (jurisdiction: string) => Namespace<Stub>;
}

interface SourceRef {
  readonly source: string;
  readonly id: string;
}

// A node's encoded answer: nothing, a page, the next path or a reported defect. Alchemy decodes it (`unwrapDefects`).
type NodeAnswer = object | string | null | undefined;

// The RPC methods of a directory node (`directoryObject` in the patched @alchemy.run/domain src/DurableObjects.ts).
interface DirectoryNode {
  readonly register: (path: string, ref: SourceRef) => Promise<NodeAnswer>;
  readonly child: (path: string, child: string) => Promise<NodeAnswer>;
  readonly list: (path: string, after: string | undefined) => Promise<NodeAnswer>;
  readonly unlist: (path: string, ref: SourceRef) => Promise<NodeAnswer>;
}

const isNamespace = (value: unknown): value is Namespace =>
  Predicate.hasProperty(value, "getByName") && Predicate.isFunction(value.getByName);

// A model's directory is bound as `<Model>.DomainDirectory` (`object("DomainDirectory", …)` in the same file).
const isDirectoryNamespace = (name: string, value: unknown): value is Namespace<DirectoryNode> =>
  String.endsWith(".DomainDirectory")(name) && isNamespace(value);

export type ListingOutcome = "list" | "fail";

type HoldState = "armed" | "waiting" | ListingOutcome;

// What a Domain object answers when it died (`reportDefects` in the patched
// `@alchemy.run/domain/src/DurableObjects.ts:232-237`); its caller dies without retrying (`unwrapDefects`, `:258-268`).
const directoryDied = { "alchemy/Domain/Defect": "fixture: the directory node died on this listing" };

const HOLD_LIMIT_MS = 60_000;

const sleep = (millis: number) =>
  // oxlint-disable-next-line effecttsgo/new-promise -- the DirectoryNode stub's register returns a Promise, and lint forbids Effect.runPromise under test/ to bridge an Effect into it
  new Promise<void>((resolve) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- the DirectoryNode stub's register returns a Promise, and lint forbids Effect.runPromise under test/ to bridge an Effect into it
    setTimeout(resolve, millis);
  });

/**
 * Holds the directory `register` of an armed instance until the test releases it, so an erase can commit while that
 * instance's own listing is in flight. workerd runs the Worker and its Durable Objects in one isolate locally, so the
 * Worker's fetch and the aggregate's listing share this state.
 */
export class ListingHolds {
  private readonly states = new Map<string, HoldState>();

  arm(id: string) {
    this.states.set(id, "armed");
  }

  stateOf(id: string) {
    return this.states.get(id) ?? "none";
  }

  release(id: string, outcome: ListingOutcome) {
    const waiting = this.states.get(id) === "waiting";

    if (waiting) {
      this.states.set(id, outcome);
    }

    return waiting;
  }

  // oxlint-disable-next-line effecttsgo/async-function -- the DirectoryNode stub's register returns a Promise, and lint forbids Effect.runPromise under test/ to bridge an Effect into it
  async outcomeFor(id: string, waited = 0): Promise<ListingOutcome> {
    const state = this.states.get(id);

    if (state === undefined || waited >= HOLD_LIMIT_MS) {
      return "list";
    }

    if (state === "list" || state === "fail") {
      this.states.delete(id);

      return state;
    }

    this.states.set(id, "waiting");
    await sleep(20);

    return this.outcomeFor(id, waited + 20);
  }

  /** A directory node whose `register` waits for its instance's release. */
  hold(node: DirectoryNode): DirectoryNode {
    return {
      // oxlint-disable-next-line effecttsgo/async-function -- the DirectoryNode stub's register returns a Promise, and lint forbids Effect.runPromise under test/ to bridge an Effect into it
      register: async (path, ref) => {
        const outcome = await this.outcomeFor(ref.id);

        return outcome === "fail" ? directoryDied : node.register(path, ref);
      },
      child: (path, child) => node.child(path, child),
      list: (path, after) => node.list(path, after),
      unlist: (path, ref) => node.unlist(path, ref),
    };
  }
}

// Local workerd cannot restrict a namespace, so a restricted one is the unrestricted namespace under a recorded name.
const record = <Stub extends object>(
  calls: Array<NamespaceCall>,
  namespace: string,
  real: Namespace<Stub>,
  wrap: (stub: Stub) => Stub,
): Namespace<Stub> => ({
  getByName: (name, options) => {
    calls.push({ namespace, name });

    return wrap(real.getByName(name, options));
  },
  get: (id, options) => real.get(id, options),
  idFromName: (name) => real.idFromName(name),
  idFromString: (id) => real.idFromString(id),
  newUniqueId: (options) => real.newUniqueId(options),
  jurisdiction: (jurisdiction) => record(calls, `${namespace}@${jurisdiction}`, real, wrap),
});

export const recordingEnvironment = (calls: Array<NamespaceCall>, holds: ListingHolds) =>
  Layer.effect(
    Cloudflare.Workers.WorkerEnvironment,
    // Planning runs without an environment, as the platform's own binding code expects.
    Effect.map(Cloudflare.Workers.WorkerEnvironment, (env) =>
      env === undefined
        ? env
        : Record.map(env, (value, name) => {
            if (isDirectoryNamespace(name, value)) {
              return record(calls, name, value, (node) => holds.hold(node));
            }

            return isNamespace(value) ? record(calls, name, value, Function.identity) : value;
          }),
    ),
  );
