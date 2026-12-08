import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BrowserRuntime from "@effect/platform-browser/BrowserRuntime";
import * as BrowserHost from "@effect/ui/html/BrowserHost";

import { App } from "./App.ts";
import { ApplicationLayer } from "./services.ts";

const Main = Layer.unwrap(
  Effect.map(Effect.fromNullishOr(document.getElementById("root")), (root) => BrowserHost.mount(App, {}, root)).pipe(
    Effect.orDie,
  ),
).pipe(Layer.provide(ApplicationLayer));

Main.pipe(Layer.launch, BrowserRuntime.runMain);
