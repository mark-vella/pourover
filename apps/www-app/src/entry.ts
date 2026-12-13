import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BrowserHost from "effect/ui/html/BrowserHost";

import * as BrowserRuntime from "@effect/platform-browser/BrowserRuntime";

import { App, appProps } from "./App.ts";
import { ApplicationRouter } from "./router.ts";
import { ApplicationLayer } from "./services.ts";

const Main = Effect.fromNullishOr(document.getElementById("root")).pipe(
  Effect.map((root) => BrowserHost.mount(App, appProps, root)),
  Effect.orDie,
  Layer.unwrap,
  Layer.provide([ApplicationRouter, ApplicationLayer]),
);

Main.pipe(Layer.launch, BrowserRuntime.runMain);
