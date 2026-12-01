import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as Domain from "@alchemy.run/domain";

export const Generation = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("Generation"));

export type Generation = typeof Generation.Type;

export const generationOf = (envelope: Pick<Domain.Aggregate.Envelope, "seq">): Generation =>
  Generation.make(envelope.seq);

export const StoredGeneration = Generation.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(Generation.make(0))));
