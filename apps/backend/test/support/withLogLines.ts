import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as String from "effect/String";

// Runs an effect with its log lines captured as logfmt, without timestamps, fibers or span timings. Span names
// such as `AccountStatus.markOnboarded` contain dots, so the timing pattern accepts them.
export const withLogLines = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(
      Function.pipe(
        line,
        String.replace(/timestamp=\S+ /, ""),
        String.replace(/fiber=#\d+ /, ""),
        String.replace(/ [\w.]+=\d+ms/g, ""),
      ),
    );
  });

  const result = yield* effect.pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
    Effect.provideService(References.MinimumLogLevel, "All"),
  );

  return { result, lines };
});
