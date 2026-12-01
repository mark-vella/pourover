import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const capabilityHeader = "x-g2a-capability";

export class ProbeRequestFailed extends Schema.TaggedError<ProbeRequestFailed, { readonly brand: unique symbol }>()(
  "Rotation.ProbeRequestFailed",
  {
    path: Schema.String,
    status: Schema.NullOr(Schema.Int),
    phase: Schema.Literals(["transport", "status", "body"]),
  },
) {}

const probeRedactedAt = Effect.fn("Rotation.probe")(function* (
  base: string | undefined,
  capability: Redacted.Redacted,
  path: string,
  cookie = "",
) {
  if (base === undefined) {
    return yield* Effect.die("The probe Worker has no URL.");
  }

  const client = yield* HttpClient.HttpClient;
  const { pathname } = new URL(path, base);

  const request = HttpClientRequest.get(`${base}${path}`).pipe(
    HttpClientRequest.setHeader(capabilityHeader, Redacted.value(capability)),
    HttpClientRequest.setHeader("cookie", cookie),
  );

  const response = yield* client.execute(request).pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(() => ProbeRequestFailed.make({ path: pathname, status: null, phase: "transport" })),
  );

  if (response.status !== 200) {
    return yield* ProbeRequestFailed.make({ path: pathname, status: response.status, phase: "status" });
  }

  return yield* response.json.pipe(
    Effect.mapBoth({
      onSuccess: Redacted.make,
      onFailure: () => ProbeRequestFailed.make({ path: pathname, status: 200, phase: "body" }),
    }),
  );
});

export const probeAt = (...args: Parameters<typeof probeRedactedAt>) =>
  probeRedactedAt(...args).pipe(Effect.map(Redacted.value));
