import * as Schema from "effect/Schema";

import { hostedTypes, namedTypes, rowTypes } from "../../src/OwnedName.ts";

const FixtureObject = Schema.Struct({
  type: Schema.Literals([...namedTypes, ...hostedTypes, ...rowTypes]),
  name: Schema.String,
  host: Schema.optional(Schema.String),
  zone: Schema.optional(Schema.String),
  /** What its provider deletes it by, such as a KV namespace's id; its name when omitted. */
  key: Schema.optional(Schema.String),
});

const FixtureRow = Schema.Struct({
  stack: Schema.String,
  stage: Schema.String,
  fqn: Schema.String,
  type: Schema.String,
  instanceId: Schema.String,
  /** The row's `attr`, as a sending subdomain's row stores its zone and domain, or a Worker's its `workerName`. */
  attr: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** The row's removal policy, as a deploy stores it (`alchemy/src/Apply.ts:746-754`). */
  removalPolicy: Schema.optional(Schema.Literals(["destroy", "retain", "protect"])),
  /** The rows that depend on this one, which a destroy deletes first (`alchemy/src/Apply.ts:733-744`). */
  downstream: Schema.String.pipe(Schema.Array, Schema.optional),
  /** `deleting` for a row a destroy began and did not finish; `created` when omitted. */
  status: Schema.optional(Schema.Literals(["created", "deleting"])),
});

/**
 * An account held in a file: what each provider would list, the state rows, and the list calls that fail. A run of a
 * deleting command writes the account back, so a second run starts where the first stopped.
 */
export const Fixture = Schema.Struct({
  objects: Schema.Array(FixtureObject),
  rows: Schema.Array(FixtureRow),
  failures: Schema.Array(Schema.Struct({ source: Schema.String, message: Schema.String })),
  /**
   * `missing` stands in for an account without a state store: opening it runs Alchemy's own `deployMissing` with a
   * deploy task, as the Cloudflare store does. `no-login` stands in for a machine with no cached store login: opening it
   * runs the login task the Cloudflare store runs then. `broken` fails to open with an error of its own, as a wrong
   * profile does. Omitted, the store holds `rows`.
   */
  store: Schema.optional(Schema.Literals(["missing", "no-login", "broken"])),
  /** Databases whose PlanetScale deletion protection is on: their delete fails as the provider's does. */
  deletionProtected: Schema.String.pipe(Schema.Array, Schema.optional),
  /** Keys whose delete fails, as an outage would. */
  failingDeletes: Schema.String.pipe(Schema.Array, Schema.optional),
  /** Keys whose delete never answers, so a test can interrupt the run while Alchemy deletes. */
  hangingDeletes: Schema.String.pipe(Schema.Array, Schema.optional),
  /** A state row a deploy beside the teardown writes when the teardown's first delete begins. */
  arrivesDuring: Schema.optional(FixtureRow),
  /** Whether lifting a database's PlanetScale protection fails, or turns it off and then dies. */
  liftFails: Schema.optional(Schema.Literals(["fails", "dies"])),
  /** Whether turning a database's PlanetScale protection back on fails. */
  protectFails: Schema.optional(Schema.Boolean),
  /** Whether turning it back on never answers, so `teardown prod`'s deadline ends the wait. */
  protectHangs: Schema.optional(Schema.Boolean),
  /** Milliseconds turning it back on waits first, after it says so on standard error. */
  protectDelayMillis: Schema.optional(Schema.Finite),
  /**
   * `on` when PlanetScale's settings call still answers for a database whose delete it accepted, as it may while the
   * delete runs (inferred, not measured on an account); omitted, it answers that the database is gone.
   */
  settingsAfterDelete: Schema.optional(Schema.Literal("on")),
  /** How long `teardown prod` waits for the protection to come back on, in milliseconds; 60 seconds when omitted. */
  protectionDeadlineMillis: Schema.optional(Schema.Finite),
});

export type Fixture = typeof Fixture.Type;

export type FixtureRow = typeof FixtureRow.Type;

export type FixtureObject = typeof FixtureObject.Type;
