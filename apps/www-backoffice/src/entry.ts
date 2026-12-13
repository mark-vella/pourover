import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BrowserHost from "effect/ui/html/BrowserHost";

import * as BrowserRuntime from "@effect/platform-browser/BrowserRuntime";

import { App } from "./App.ts";
import { ApplicationLayer } from "./services.ts";

const Main = Effect.fromNullishOr(document.getElementById("root")).pipe(
  Effect.map((root) => BrowserHost.mount(App, {}, root)),
  Effect.orDie,
  Layer.unwrap,
  Layer.provide(ApplicationLayer),
);

Main.pipe(Layer.launch, BrowserRuntime.runMain);
