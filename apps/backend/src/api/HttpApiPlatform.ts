import * as FileSystem from "effect/FileSystem";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

/** `HttpApiBuilder.layer` requires file services even for APIs without file endpoints. */
export const HttpApiPlatform = Layer.mergeAll(
  Etag.layer,
  HttpPlatform.layer.pipe(Layer.provide(FileSystem.layerNoop({}))),
  FileSystem.layerNoop({}),
  Path.layer,
);
