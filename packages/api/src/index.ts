import * as HttpApi from "effect/http-api/HttpApi";

import { Health } from "./Health.ts";
import { Me } from "./Me.ts";

export class Api extends HttpApi.make("PouroverApi").add(Health, Me) {}
