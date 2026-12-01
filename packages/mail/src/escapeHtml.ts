import * as Function from "effect/Function";
import * as String from "effect/String";

export const escapeHtml = (value: string) =>
  Function.pipe(
    value,
    String.replaceAll("&", "&amp;"),
    String.replaceAll("<", "&lt;"),
    String.replaceAll(">", "&gt;"),
    String.replaceAll('"', "&quot;"),
    String.replaceAll("'", "&#39;"),
  );
