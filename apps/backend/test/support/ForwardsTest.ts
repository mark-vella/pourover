import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AuthForward, OnboardingForward } from "../../src/api/Forward.ts";

const skipBinding = () => Effect.void;

export const ForwardsTest = Layer.mergeAll(
  AuthForward.layerWith(skipBinding),
  OnboardingForward.layerWith(skipBinding),
);
