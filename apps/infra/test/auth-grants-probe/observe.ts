import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const observationsFile = Config.String("GRANTS_PROBE_OBSERVATIONS").pipe(
  Config.withDefault(".alchemy/auth-grants-probe/observations.jsonl"),
);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const observe = Effect.fnUntraced(function* (message: string, details: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* observationsFile;
  const at = yield* DateTime.now;

  const line = yield* Effect.orDie(encodeJson({ at: DateTime.formatIso(at), message, details }));

  yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
  yield* fileSystem.writeFileString(file, `${line}\n`, { flag: "a" });
});
