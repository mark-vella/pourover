import * as Config from "effect/Config";
import * as Layer from "effect/Layer";
import type { TraitsConfig } from "traits";

import * as OpenRouterClient from "@effect/ai-openrouter/OpenRouterClient";
import * as OpenRouterDecisionModel from "@effect/ai-openrouter/OpenRouterDecisionModel";
import * as OpenRouterLanguageModel from "@effect/ai-openrouter/OpenRouterLanguageModel";

const layerClient = OpenRouterClient.layerConfig({
  apiKey: Config.Redacted("OPENROUTER_API_KEY"),
});

/**
 * Read by the traits CLI (`pnpm exec traits`), not a public API.
 * @internal
 */
export default {
  excludes: [".agents/skills/**", "docs/proof/**", "packages/onboarding/openapi/**", "pnpm-lock.yaml", "repos/**"],
  layerDecisionModel: OpenRouterDecisionModel.layer({
    config: { provider: { zdr: true } },
    model: "liquid/d1.3-ultra",
  }).pipe(Layer.provide(layerClient)),
  layerLanguageModel: OpenRouterLanguageModel.layer({
    config: {
      provider: { zdr: true },
      reasoning: { effort: "low" },
      strictJsonSchema: true,
    },
    model: "z-ai/glm-5.3-flash",
  }).pipe(Layer.provide(layerClient)),
} satisfies TraitsConfig;
