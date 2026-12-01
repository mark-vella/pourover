import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";

export class Health extends HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("check", "/api/health", {
    success: Schema.Literal("ok").pipe(HttpApiSchema.asText()),
  }),
) {}
