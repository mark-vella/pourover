import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

export const maxRequestBytes = 2048;

export type MediaType = "application/x-ndjson" | "application/json";

const hasMediaType = (contentType: string | undefined, mediaType: MediaType): boolean =>
  contentType !== undefined &&
  String.toLowerCase(String.trim(Array.headNonEmpty(String.split(contentType, ";")))) === mediaType;

const readAtMost = (request: HttpServerRequest.HttpServerRequest, limit: number) =>
  request.stream.pipe(
    Stream.mapAccum(
      () => 0,
      (received, chunk) => {
        const total = received + chunk.length;

        return [total, [{ chunk, total }]] as const;
      },
    ),
    Stream.takeUntil(({ total }) => total > limit),
    Stream.runCollect,
  );

export const withRequestBounds = Effect.fnUntraced(function* <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  mediaType: MediaType = "application/x-ndjson",
): Effect.gen.Return<HttpServerResponse.HttpServerResponse, E, R | HttpServerRequest.HttpServerRequest> {
  const request = yield* HttpServerRequest.HttpServerRequest;

  if (request.method !== "POST") {
    return yield* app;
  }

  const contentType = request.headers["content-type"];

  if (!hasMediaType(contentType, mediaType)) {
    return HttpServerResponse.empty({ status: 415 });
  }

  const read = yield* Effect.result(readAtMost(request, maxRequestBytes));

  if (Result.isFailure(read)) {
    return HttpServerResponse.empty({ status: 400 });
  }

  const total = Option.match(Array.last(read.success), { onNone: () => 0, onSome: (last) => last.total });

  if (total === 0) {
    return HttpServerResponse.empty({ status: 400 });
  }

  if (total > maxRequestBytes) {
    return HttpServerResponse.empty({ status: 413 });
  }

  const body = HttpBody.stream(Stream.fromIterable(Array.map(read.success, ({ chunk }) => chunk)), contentType, total);

  const bounded = HttpServerRequest.fromClientRequest(
    HttpClientRequest.setBody(HttpServerRequest.toClientRequest(request), body),
  );

  return yield* Effect.provideService(app, HttpServerRequest.HttpServerRequest, bounded);
});
