import * as Alchemy from "alchemy";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";

/**
 * Telemetry layer that redacts Better Auth's `token` query parameter from HTTP server spans.
 *
 * **Details**
 *
 * Better Auth 1.7.10 puts its verification and magic-link tokens in `?token=` (dist/api/routes/sign-in.mjs:343,
 * dist/plugins/magic-link/index.mjs:104), which Effect's server span keeps in `url.full` and `url.query` unless the
 * request fiber's `CurrentRedactedNames` names it (effect/src/http/HttpMiddleware.ts:362-366). Alchemy builds a request's
 * context only from registered telemetry Layers (alchemy src/Telemetry.ts:94-100, alchemy
 * src/Workers/WorkerBridge.ts:90), so the reference is registered as one.
 */
export const RedactedQueryNames = Alchemy.Telemetry.layer(
  Layer.succeed(UrlParams.CurrentRedactedNames, [...UrlParams.CurrentRedactedNames.defaultValue(), "token"]),
);
