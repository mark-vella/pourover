import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

import { AuthSession } from "./service/AuthSession.ts";
import { Onboarding } from "./service/Onboarding.ts";

export const ApplicationLayer = Layer.mergeAll(
  AuthSession.layerAt(location.origin),
  Onboarding.layerAt(location.origin),
).pipe(Layer.provide(Layer.mergeAll(FetchHttpClient.layer, Socket.layerWebSocketConstructorGlobal)));
