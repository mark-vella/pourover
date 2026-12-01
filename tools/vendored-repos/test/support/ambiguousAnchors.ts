import * as Array from "effect/Array";
import * as String from "effect/String";

export const ambiguity =
  "A snippet guard's anchor now occurs more than once in the vendored source, so the anchor became ambiguous: a " +
  "presence or order check on it may read a copy that is not the code it guards. Lengthen each listed anchor with " +
  "the neighbouring lines of the code it guards until it occurs exactly once, then rerun this test.";

export const ambiguousAnchors = (source: string, anchors: ReadonlyArray<string>) =>
  Array.filter(anchors, (anchor) => String.split(source, anchor).length > 2);
