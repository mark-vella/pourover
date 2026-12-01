import { refuseNetwork } from "./refuseNetwork.ts";

// vitestSetup.ts hands this module to each Node process a `pnpm check` file starts, through NODE_OPTIONS, so a child
// refuses the network as its parent does, for its whole life.
refuseNetwork();
