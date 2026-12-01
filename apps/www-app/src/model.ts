import * as Schema from "effect/Schema";

import { LoggedInBlock, LoggedOutBlock } from "./blocks/index.ts";

export const Model = Schema.Union([LoggedOutBlock.Model, LoggedInBlock.Model]);
