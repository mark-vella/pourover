import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

/**
 * Alchemy's runtime folder in a temporary folder of the layer's, as tools/proof/src/ProofPostgres.ts:418-426 gives it,
 * rather than apps/infra/.alchemy, which `AlchemyContextLive` makes with `mkdir -p` (alchemy/src/AlchemyContext.ts:39-52).
 * StageLock.test.ts removes that folder when it is empty, so a compile in another worker failed with ENOENT on it in one
 * `pnpm check` run (2026-11-21).
 */
export const temporaryAlchemyContext = Layer.effect(
  AlchemyContext,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dotAlchemy = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-test-alchemy-" });

    return { dotAlchemy, dev: false, adopt: false, updateStateStore: false };
  }),
);
