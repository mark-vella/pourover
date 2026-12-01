import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

import { BackofficeSession } from "./service/BackofficeSession.ts";

export const ApplicationLayer = BackofficeSession.layerAt(location.origin).pipe(Layer.provide(FetchHttpClient.layer));
