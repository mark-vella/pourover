import type { Block } from "foldkit";

import { OnboardingBlock } from "./block.ts";

export const OnboardingComposition = OnboardingBlock.makeComposition();

export type OnboardingViewBuilder = Block.ViewBuilderFor<typeof OnboardingComposition>;
