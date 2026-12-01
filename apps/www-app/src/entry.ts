import { Program, Runtime } from "foldkit";

import { Flags, flags } from "./flags.ts";
import { ApplicationBlock, layer } from "./index.ts";
import { ApplicationLayer } from "./services.ts";

const program = Program.make({
  block: ApplicationBlock,
  layer,
  Flags,
  container: document.getElementById("root"),
  routing: {
    onUrlRequest: ApplicationBlock.Message.ClickedLink,
    onUrlChange: ApplicationBlock.Message.ChangedUrl,
  },
  devTools: { dispatch: true },
});

Runtime.run(program.provide(ApplicationLayer), { flags });
