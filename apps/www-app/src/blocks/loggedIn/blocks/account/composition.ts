import type { Block } from "foldkit";

import { AccountBlock } from "./block.ts";

export const AccountComposition = AccountBlock.makeComposition();

export type AccountViewBuilder = Block.ViewBuilderFor<typeof AccountComposition>;
