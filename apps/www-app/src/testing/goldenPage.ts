import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { normalizeHtml } from "./normalizeHtml.ts";

// Transitional: compares one Effect UI page with the Foldkit root's golden markup until the root moves; the migration's
// last unit deletes it.

/** Where the logged-out shell places its page: the `py-8` division inside the app root. */
export const loggedOutPageSlot = ":scope > div > div.py-8";

/** Where the logged-in shell places its page: the `main` after the navigation inside the app root. */
export const loggedInPageSlot = ":scope > div > div > main.py-8";

export class GoldenPageMissing extends Schema.TaggedError<GoldenPageMissing, { readonly brand: unique symbol }>()(
  "GoldenPageMissing",
  { reason: Schema.String },
) {}

const VOID_ELEMENTS: ReadonlyArray<string> = ["area", "br", "col", "embed", "hr", "img", "input", "source", "wbr"];

const unescape = (text: string): string =>
  Function.pipe(
    text,
    String.replaceAll("&quot;", '"'),
    String.replaceAll("&lt;", "<"),
    String.replaceAll("&gt;", ">"),
    String.replaceAll("&amp;", "&"),
  );

const OPEN_TAG = /^<([a-z][a-z0-9-]*)((?: [^\s="]+="[^"]*")*)>(?:<\/\1>)?$/u;

const ATTRIBUTE = / ([^\s="]+)="([^"]*)"/gu;

/** Rebuilds the elements of a normalized body under `root`, one line per node, as `normalizeHtml` printed them. */
const rebuild = (root: Element, body: ReadonlyArray<string>): Option.Option<string> => {
  const open: globalThis.Array<Element> = [root];

  for (const line of body) {
    const content = String.trimStart(line);
    const parent = open[open.length - 1];

    if (parent === undefined) {
      return Option.some(`a line after the last element closed: ${line}`);
    }

    if (String.startsWith('"')(content) && String.endsWith('"')(content)) {
      parent.append(document.createTextNode(unescape(String.slice(1, -1)(content))));
    } else if (String.startsWith("</")(content)) {
      open.pop();
    } else {
      const tag = OPEN_TAG.exec(content);

      if (tag === null) {
        return Option.some(`a line that is neither a tag nor text: ${line}`);
      }

      const [, name = "", attributes = ""] = tag;
      const element = document.createElement(name);

      for (const [, attribute = "", value = ""] of String.matchAll(ATTRIBUTE)(attributes)) {
        element.setAttribute(attribute, unescape(value));
      }

      parent.append(element);

      if (!Array.contains(VOID_ELEMENTS, name) && !String.endsWith(`</${name}>`)(content)) {
        open.push(element);
      }
    }
  }

  return open.length === 1 ? Option.none() : Option.some("an element that never closed");
};

/** A `select`'s `value` attribute chooses no option, so each rebuilt `select` is given the value its file records. */
const chooseRecordedOptions = (root: Element): void => {
  for (const select of root.querySelectorAll("select")) {
    select.value = select.getAttribute("value") ?? select.value;
  }
};

/**
 * The normalized markup of the page inside a golden file: the one element `slot` finds, from the app root, must hold
 * exactly one element, the page's own root. Fails when the file does not rebuild to itself, or when the slot does not
 * hold exactly one page.
 */
export const goldenPage = Effect.fnUntraced(function* (
  golden: string,
  slot: string,
): Effect.gen.Return<string, GoldenPageMissing> {
  // The first line is the document's title, which the root's head writes, not the page.
  const body = Array.filter(Array.drop(String.split(golden, "\n"), 1), String.isNonEmpty);
  const container = document.createElement("div");
  const broken = rebuild(container, body);

  if (Option.isSome(broken)) {
    return yield* GoldenPageMissing.make({ reason: `the golden file does not rebuild: ${broken.value}` });
  }

  chooseRecordedOptions(container);

  const appRoot = container.firstElementChild;

  if (appRoot === null || normalizeHtml(appRoot) !== `${Array.join(body, "\n")}\n`) {
    return yield* GoldenPageMissing.make({ reason: "the rebuilt markup does not print back as the golden file" });
  }

  const slots = container.querySelectorAll(slot);
  const pages = slots.length === 1 ? (slots[0]?.children ?? []) : [];

  if (slots.length !== 1 || pages.length !== 1) {
    return yield* GoldenPageMissing.make({
      reason: `${slots.length} elements match ${slot}, holding ${pages.length} pages; a page needs exactly one of each`,
    });
  }

  const page = pages[0];

  if (page === undefined) {
    return yield* GoldenPageMissing.make({ reason: `${slot} holds no page` });
  }

  return normalizeHtml(page);
});
