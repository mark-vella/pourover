// Transitional: tests the golden-markup normalizer; the migration's last unit deletes it with the normalizer.
import * as Array from "effect/Array";
import { describe, expect, it } from "vitest";

import { normalizeDocument, normalizeHtml } from "./normalizeHtml.ts";

const parsed = (html: string): Element => {
  const template = document.createElement("template");
  template.innerHTML = html;

  const element = template.content.firstElementChild;

  if (element === null) {
    throw new Error(`no element in ${html}`);
  }

  return element;
};

const normalized = (html: string): string => normalizeHtml(parsed(html));

const printed = (...lines: ReadonlyArray<string>): string => Array.join(Array.append(lines, ""), "\n");

describe("normalizeHtml", () => {
  it("keeps disabled on a fieldset", () => {
    expect(normalized("<fieldset disabled><legend>Who</legend></fieldset>")).toBe(
      printed('<fieldset disabled="">', "  <legend>", '    "Who"', "  </legend>", "</fieldset>"),
    );
  });

  it("keeps value on a button and prints its live disabled state", () => {
    expect(normalized('<button value="delete" disabled="disabled">Delete</button>')).toBe(
      printed('<button disabled="" value="delete">', '  "Delete"', "</button>"),
    );
  });

  it("prints the live value of an input, not the attribute", () => {
    const input = parsed('<input value="typed">');

    if (input instanceof HTMLInputElement) {
      input.value = "changed";
    }

    expect(normalizeHtml(input)).toBe('<input value="changed">\n');
  });

  it("keeps one space between two inline elements and drops whitespace between blocks", () => {
    expect(normalized("<p><b>a</b>  \n <i>b</i></p>")).toBe(
      printed("<p>", "  <b>", '    "a"', "  </b>", '  " "', "  <i>", '    "b"', "  </i>", "</p>"),
    );
    expect(normalized("<div><p>a</p> <p>b</p></div>")).toBe(
      printed("<div>", "  <p>", '    "a"', "  </p>", "  <p>", '    "b"', "  </p>", "</div>"),
    );
  });

  it("prints the text of pre and textarea as written", () => {
    expect(normalized("<pre>a  b\n  c</pre>")).toBe(printed("<pre>", '  "a  b', '  c"', "</pre>"));
    expect(normalized("<textarea>x  y</textarea>")).toBe(printed('<textarea value="x  y">', '  "x  y"', "</textarea>"));
  });
});

describe("normalizeDocument", () => {
  it("prints the title first, then the body", () => {
    expect(normalizeDocument("Sign in · Backoffice", parsed("<main></main>"))).toBe(
      "<title>Sign in · Backoffice</title>\n<main></main>\n",
    );
  });
});
