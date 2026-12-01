import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";

import { Api } from "@pourover/api";

import { Health } from "../Health.ts";
import { AuthRoutes } from "./AuthRoutes.ts";
import { HealthApiLive } from "./HealthApi.ts";
import { HttpApiPlatform } from "./HttpApiPlatform.ts";
import { Me, MeApiLive } from "./Me.ts";
import { OnboardingRoutes } from "./OnboardingRoutes.ts";

const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(Layer.mergeAll(HealthApiLive, MeApiLive)),
  Layer.provide(Layer.mergeAll(Health.layer, Me.layer)),
  Layer.provide(HttpApiPlatform),
);

export const GatewayRoutes = Layer.mergeAll(AuthRoutes, OnboardingRoutes, ApiLive);
