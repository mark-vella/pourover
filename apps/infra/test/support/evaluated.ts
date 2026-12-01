import type { AlchemyContext } from "alchemy/AlchemyContext";
import { provideFreshArtifactStore } from "alchemy/Artifacts";
import { AuthProviders } from "alchemy/Auth/AuthProvider";
import { evalStack } from "alchemy/EvalStack";
import * as Interaction from "alchemy/Interaction";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import type * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";

import { temporaryAlchemyContext } from "./temporaryAlchemyContext.ts";

const inMemoryState = () => Layer.succeed(State, InMemoryService());

/**
 * Compiles a stack for one stage in memory, deploying nothing, and reads what it declares. `config` wraps the
 * ConfigProvider the compile reads, which answers `MAIL_FROM` and `env`.
 */
export const evaluated = <A, B, E>(
  stack: StackEffect<CompiledStack<A>, Config.ConfigError, Stage | AlchemyContext>,
  stage: string,
  read: (declared: CompiledStack<A>) => Effect.Effect<B, E, State>,
  env: Record<string, string> = {},
  config: (provided: ConfigProvider.ConfigProvider) => ConfigProvider.ConfigProvider = Function.identity,
) =>
  evalStack(stack, read, { stage }).pipe(
    provideFreshArtifactStore,
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      config(ConfigProvider.fromUnknown({ MAIL_FROM: "noreply@example.com", ...env })),
    ),
    Effect.provide([
      temporaryAlchemyContext.pipe(Layer.provideMerge(PlatformServices)),
      Interaction.layerNonInteractive(),
      inMemoryState(),
      Layer.succeed(AuthProviders, {}),
    ]),
  );
