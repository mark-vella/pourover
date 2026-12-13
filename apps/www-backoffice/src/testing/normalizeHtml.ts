import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";

// Transitional: the golden-markup check that guards the move from Foldkit to Effect UI. The migration's last unit deletes it.

/**
 * Attributes that only a rendering framework reads. Neither a user, a stylesheet, a test locator nor assistive
 * technology sees them, so they are dropped. Neither the renderer that recorded the golden files nor Effect UI's writes
 * any (measured on every golden state), so the list is empty.
 */
const frameworkAttributes: ReadonlyArray<string> = [];

const VOID_ELEMENTS: ReadonlyArray<string> = ["area", "br", "col", "embed", "hr", "img", "input", "source", "wbr"];

/** Elements a space between two of them renders between, so whitespace between two of them is kept as one space. */
const INLINE_ELEMENTS: ReadonlyArray<string> = [
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "button",
  "cite",
  "code",
  "data",
  "dfn",
  "em",
  "i",
  "img",
  "input",
  "kbd",
  "label",
  "mark",
  "meter",
  "output",
  "progress",
  "q",
  "s",
  "samp",
  "select",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "textarea",
  "time",
  "u",
  "var",
  "wbr",
];

/** Elements whose text renders as written, so it is printed without collapsing its whitespace. */
const PREFORMATTED_ELEMENTS: ReadonlyArray<string> = ["pre", "textarea"];

const INDENT = "  ";

const escapeText = (text: string): string =>
  Function.pipe(text, String.replaceAll("&", "&amp;"), String.replaceAll("<", "&lt;"), String.replaceAll(">", "&gt;"));

const escapeAttribute = (value: string): string => Function.pipe(escapeText(value), String.replaceAll('"', "&quot;"));

const collapseWhitespace = (text: string): string => String.replaceAll(/\s+/gu, " ")(text);

const classValue = (value: string): string =>
  Function.pipe(
    String.split(collapseWhitespace(String.trim(value)), " "),
    Array.filter(String.isNonEmpty),
    Array.dedupe,
    Array.sort(Order.String),
    Array.join(" "),
  );

type Attribute = readonly [name: string, value: string];

/**
 * The attributes of a form control whose live value is a DOM property. A renderer may write either the attribute or
 * the property, and the browser shows the property, so on these elements the attribute is dropped and `liveState`
 * prints the property in its place. Every other element keeps them as written.
 */
const liveStateAttributes = (element: Element): ReadonlyArray<string> => {
  if (element instanceof HTMLInputElement) {
    return ["value", "checked", "disabled"];
  }

  if (element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
    return ["value", "disabled"];
  }

  if (element instanceof HTMLOptionElement) {
    return ["value", "selected", "disabled"];
  }

  return element instanceof HTMLButtonElement ? ["disabled"] : [];
};

const isCheckable = (element: Element): boolean =>
  element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio");

const liveState = (element: Element): ReadonlyArray<Attribute> => {
  const disabled: ReadonlyArray<Attribute> =
    (element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLOptionElement) &&
    element.disabled
      ? [["disabled", ""]]
      : [];

  if (element instanceof HTMLInputElement) {
    const state: ReadonlyArray<Attribute> = isCheckable(element)
      ? Array.filter(
          [
            ["value", element.getAttribute("value") ?? "on"],
            ["checked", ""],
          ],
          ([name]) => name === "value" || element.checked,
        )
      : [["value", element.value]];

    return Array.appendAll(state, disabled);
  }

  if (element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
    return Array.append(disabled, ["value", element.value]);
  }

  if (element instanceof HTMLOptionElement) {
    const selected: ReadonlyArray<Attribute> = element.selected ? [["selected", ""]] : [];

    return Array.appendAll(Array.append(selected, ["value", element.value]), disabled);
  }

  return disabled;
};

const attributesOf = (element: Element): ReadonlyArray<Attribute> => {
  const live = liveStateAttributes(element);

  const written = Function.pipe(
    Array.fromIterable(element.attributes),
    Array.filter(({ name }) => !Array.contains(frameworkAttributes, name) && !Array.contains(live, name)),
    Array.map(({ name, value }): Attribute => [name, name === "class" ? classValue(value) : collapseWhitespace(value)]),
    Array.filter(([name, value]) => name !== "class" || String.isNonEmpty(value)),
  );

  return Array.sort(
    Array.appendAll(written, liveState(element)),
    Order.mapInput(Order.String, ([name]: Attribute) => name),
  );
};

const openTag = (element: Element): string => {
  const tag = String.toLowerCase(element.tagName);
  const attributes = Array.map(attributesOf(element), ([name, value]) => ` ${name}="${escapeAttribute(value)}"`);

  return `<${tag}${Array.join(attributes, "")}>`;
};

/** A child is an element or a run of text. Adjacent text nodes merge, since two renderers may split one run differently. */
const childrenOf = (element: Element): ReadonlyArray<Element | string> =>
  Array.reduce(Array.fromIterable(element.childNodes), Array.empty<Element | string>(), (children, node) => {
    if (node instanceof Element) {
      return Array.append(children, node);
    }

    if (!(node instanceof Text)) {
      return children;
    }

    return Function.pipe(
      Array.last(children),
      Option.filter(Predicate.isString),
      Option.match({
        onNone: () => Array.append(children, node.data),
        onSome: (text) => Array.append(Array.dropRight(children, 1), `${text}${node.data}`),
      }),
    );
  });

const isInline = (child: Option.Option<Element | string>): boolean =>
  Option.exists(
    child,
    (node) => !Predicate.isString(node) && Array.contains(INLINE_ELEMENTS, String.toLowerCase(node.tagName)),
  );

const lines = (element: Element, depth: number, isPreformatted: boolean): ReadonlyArray<string> => {
  const indent = String.repeat(depth)(INDENT);
  const tag = String.toLowerCase(element.tagName);
  const open = `${indent}${openTag(element)}`;
  const keepsWhitespace = isPreformatted || Array.contains(PREFORMATTED_ELEMENTS, tag);

  if (Array.contains(VOID_ELEMENTS, tag)) {
    return [open];
  }

  const children = childrenOf(element);

  const inner = Array.flatMap(children, (child, index): ReadonlyArray<string> => {
    if (!Predicate.isString(child)) {
      return lines(child, depth + 1, keepsWhitespace);
    }

    const text = keepsWhitespace ? child : collapseWhitespace(child);

    const isBetweenInline = isInline(Array.get(children, index - 1)) && isInline(Array.get(children, index + 1));

    const isDropped = !keepsWhitespace && (String.isEmpty(text) || (text === " " && !isBetweenInline));

    return isDropped ? [] : [`${indent}${INDENT}"${escapeAttribute(text)}"`];
  });

  return Array.isReadonlyArrayEmpty(inner)
    ? [`${open}</${tag}>`]
    : Array.appendAll(Array.prepend(inner, open), [`${indent}</${tag}>`]);
};

/**
 * Prints an element and its subtree one node per line, so that two renderers of the same view agree and a diff names
 * the node that differs. Attributes are sorted, class tokens sorted and deduplicated, whitespace runs collapsed, text
 * escaped, text quoted with its spaces, comments dropped, and form controls printed with their live state. Whitespace-only
 * text is dropped unless it sits between two inline elements, where it prints as one space; text inside `pre` and
 * `textarea` prints as written. Kept: every element, attribute, class and text a user, a stylesheet, a test locator or
 * assistive technology can observe.
 */
export const normalizeHtml = (element: Element): string => `${Array.join(lines(element, 0, false), "\n")}\n`;

/** The document's title on the first line, as the browser tab and a screen reader show it, then the normalized body. */
export const normalizeDocument = (title: string, body: Element): string =>
  `<title>${escapeText(title)}</title>\n${normalizeHtml(body)}`;
