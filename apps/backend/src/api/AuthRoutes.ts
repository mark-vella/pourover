import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Option from "effect/Option";

import { AuthRateLimit } from "./AuthRateLimit.ts";
import { AuthForward } from "./Forward.ts";

export const AuthRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { forward } = yield* AuthForward;
    const { refusal } = yield* AuthRateLimit;

    yield* router.add("*", "/api/auth/*", (request) =>
      refusal({ request }).pipe(
        Effect.flatMap(Option.match({ onNone: () => forward({ request }), onSome: Effect.succeed })),
      ),
    );
  }),
);
