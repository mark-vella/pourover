import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Logger from "effect/Logger";
import * as String from "effect/String";

// Collects the log lines of the effect `capture` wraps as logfmt, without timestamps, fibers, Domain's command ids or
// causes, so a test can read them while that effect still runs.
export const makeLogLines = () => {
  const lines: globalThis.Array<string> = [];

  const logger = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(
      Function.pipe(
        line,
        String.replace(/^timestamp=\S+ (level=\S+) fiber=#\d+ /, "$1 "),
        String.replace(/ domain\.command_id=\S+ domain\.correlation_id=\S+/, ""),
        String.replace(/ cause=.*/, ""),
      ),
    );
  });

  return { lines, capture: Effect.provideService(Logger.CurrentLoggers, new Set([logger])) };
};

export const errorLines = (lines: ReadonlyArray<string>) =>
  Array.filter(lines, (line) => String.startsWith("level=ERROR ")(line));
