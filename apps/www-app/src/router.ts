import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BrowserRouter from "@effect/ui/html/BrowserRouter";

import { ApplicationRoute, readableHref } from "./routes.ts";

/**
 * The browser Router over the app's routes. It neither scrolls, announces a route change nor moves focus, as the app before
 * Effect UI did not: the policy in `public/_headers` refuses the announcer's inline style. It is built after the address is
 * made readable, so an address whose path does not decode opens the 404 page instead of stopping the app.
 */
export const ApplicationRouter = Layer.unwrap(
  Effect.sync(() => {
    const { pathname, search, hash } = window.location;
    const href = `${pathname}${search}${hash}`;
    const readable = readableHref(href);

    if (readable !== href) {
      window.history.replaceState(window.history.state, "", readable);
    }

    return BrowserRouter.layer({ routes: ApplicationRoute, scroll: false, announce: false, focus: false });
  }),
);
