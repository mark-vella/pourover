import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

/** One recorded Durable Object namespace lookup observed by the local erasure probe. */
export interface NamespaceCall {
  readonly namespace: string;
  readonly name: string;
}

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
// A model's one class serves every route, so its stub takes a directory node's calls too.
interface Namespace {
  readonly getByName: (name: string, options?: GetOptions) => DirectoryNode;
  readonly get: (id: ObjectId, options?: GetOptions) => DirectoryNode;
  readonly idFromName: (name: string) => ObjectId;
  readonly idFromString: (id: string) => ObjectId;
  readonly newUniqueId: (options?: UniqueOptions) => ObjectId;
  readonly jurisdiction: (jurisdiction: string) => Namespace;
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

// Every object of a model lives in its one class, `<Model>.Domain`, named `<Model>.<Route>/<key>`, such as
// `Erasures.DomainDirectory/node:Ledger:a3` (`multiplexedName` in @alchemy.run/domain src/DurableObjects.ts).
const routeOf = (name: string) =>
  Option.map(Function.pipe(name, String.indexOf("/")), (slash) => ({
    route: Function.pipe(name, String.slice(0, slash)),
    key: Function.pipe(name, String.slice(slash + 1)),
  }));

const isDirectoryRoute = (route: string) => Function.pipe(route, String.endsWith(".DomainDirectory"));

/** Outcome chosen when releasing a held directory listing (`stored-fail` writes then reports a defect). */
export type ListingOutcome = "list" | "fail" | "stored-fail";

type HoldState = "armed" | "waiting" | ListingOutcome;

// What an object answers when it died, under beta.88's tag (`DefectTag` and `reportDefects` in
// `alchemy/src/Workers/ObjectHost.ts:158-170`); its caller dies without retrying (`unwrapDefects`, `:191-200`).
const directoryDied = { "alchemy/Workers/Defect": "fixture: the directory node died on this listing" };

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

  private readonly unlists = new Map<string, number>();

  private readonly failingUnlists = new Set<string>();

  /** Arms an instance id so its next directory `register` blocks until released. */
  arm(id: string) {
    this.states.set(id, "armed");
  }

  /** Returns the current hold state for `id`, or `"none"` when unarmed. */
  stateOf(id: string) {
    return this.states.get(id) ?? "none";
  }

  /** Fails the next walk of an object's row at its first node, as a directory that keeps failing in transit does. */
  failNextUnlist(ref: SourceRef) {
    this.failingUnlists.add(`${ref.source} ${ref.id}`);
  }

  /** Returns how many directory nodes were asked to take back an object's row; each walk asks its leaf first. */
  unlistsOf(ref: SourceRef) {
    return this.unlists.get(`${ref.source} ${ref.id}`) ?? 0;
  }

  /** Releases a waiting `register` call for `id` with `outcome` and returns whether one was waiting. */
  release(id: string, outcome: ListingOutcome) {
    const waiting = this.states.get(id) === "waiting";

    if (waiting) {
      this.states.set(id, outcome);
    }

    return waiting;
  }

  /** Polls until `id` is released or `HOLD_LIMIT_MS` elapses, returning the outcome for its directory `register`. */
  // oxlint-disable-next-line effecttsgo/async-function -- the DirectoryNode stub's register returns a Promise, and lint forbids Effect.runPromise under test/ to bridge an Effect into it
  async outcomeFor(id: string, waited = 0): Promise<ListingOutcome> {
    const state = this.states.get(id);

    if (state === undefined || waited >= HOLD_LIMIT_MS) {
      return "list";
    }

    if (state === "list" || state === "fail" || state === "stored-fail") {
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

        if (outcome === "fail") {
          return directoryDied;
        }

        const stored = await node.register(path, ref);

        return outcome === "stored-fail" ? directoryDied : stored;
      },
      child: (path, child) => node.child(path, child),
      list: (path, after) => node.list(path, after),
      unlist: (path, ref) => {
        const key = `${ref.source} ${ref.id}`;

        this.unlists.set(key, this.unlistsOf(ref) + 1);

        return this.failingUnlists.delete(key) ? Promise.resolve(directoryDied) : node.unlist(path, ref);
      },
    };
  }
}

/**
 * Records each object a call addresses as its route and key, `{ namespace: "Erasures.LedgerAggregate@eu", name: "h-1" }`.
 *
 * Local workerd cannot restrict a namespace, so a restricted one is the unrestricted namespace under a recorded name.
 */
const record = (input: {
  readonly calls: Array<NamespaceCall>;
  readonly binding: string;
  readonly placed: string;
  readonly real: Namespace;
  readonly holds: ListingHolds;
}): Namespace => ({
  getByName: (name, options) => {
    const stub = input.real.getByName(name, options);

    return Option.match(routeOf(name), {
      onNone: () => {
        input.calls.push({ namespace: `${input.binding}${input.placed}`, name });

        return stub;
      },
      onSome: (parsed) => {
        input.calls.push({ namespace: `${parsed.route}${input.placed}`, name: parsed.key });

        return isDirectoryRoute(parsed.route) ? input.holds.hold(stub) : stub;
      },
    });
  },
  get: (id, options) => input.real.get(id, options),
  idFromName: (name) => input.real.idFromName(name),
  idFromString: (id) => input.real.idFromString(id),
  newUniqueId: (options) => input.real.newUniqueId(options),
  jurisdiction: (jurisdiction) => record({ ...input, placed: `${input.placed}@${jurisdiction}` }),
});

/** Wraps WorkerEnvironment Durable Object namespaces so every lookup is recorded and directory listings can be held. */
export const recordingEnvironment = (calls: Array<NamespaceCall>, holds: ListingHolds) =>
  Layer.effect(
    Cloudflare.Workers.WorkerEnvironment,
    // Planning runs without an environment, as the platform's own binding code expects.
    Effect.map(Cloudflare.Workers.WorkerEnvironment, (env) =>
      env === undefined
        ? env
        : Record.map(env, (value, name) =>
            isNamespace(value) ? record({ calls, binding: name, placed: "", real: value, holds }) : value,
          ),
    ),
  );
