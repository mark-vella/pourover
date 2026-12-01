import type { Block } from "foldkit";

import { ApplicationBlock } from "./block.ts";

/** @internal */
export const ApplicationComposition = ApplicationBlock.makeComposition();

export type ApplicationViewBuilder = Block.ViewBuilderFor<typeof ApplicationComposition>;
