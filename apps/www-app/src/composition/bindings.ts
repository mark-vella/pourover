import { ApplicationBlock } from "../block.ts";
import { LoggedInBlock, LoggedOutBlock } from "../blocks/index.ts";

/** @internal */
export const BaseLoggedInBinding = ApplicationBlock.makeVariantBinding(LoggedInBlock);

/** @internal */
export const BaseLoggedOutBinding = ApplicationBlock.makeVariantBinding(LoggedOutBlock);
