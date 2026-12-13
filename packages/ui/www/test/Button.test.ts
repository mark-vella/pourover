import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Html from "@effect/ui/html/Html";
import * as HtmlScene from "@effect/ui/html/testing/HtmlScene";
import * as Locator from "@effect/ui/testing/Locator";
import * as UiSchema from "@effect/ui/UiSchema";
import { describe, expect, it } from "@effect/vitest";

import { Button } from "../src/Button.ts";

const Message = UiSchema.TaggedEnum({ ClickedSave: {} });

const Props = Schema.Struct({ isDisabled: Schema.Boolean, type: Schema.Literals(["button", "submit"]) });

// Counts the clicks that reached `update`, so a test sees whether the button sent its message.
const Clicks = Html.component({ name: "Clicks", props: Props, model: Schema.String, message: Message }).make({
  init: () => "",
  update: ($) => `${$.model}+`,
  view: (h, clicks) =>
    h.div.children(
      Button(h, { type: h.props.type, isDisabled: h.props.isDisabled, onClick: Message.ClickedSave() }).children(
        "Save",
      ),
      h.p.children(clicks),
    ),
});

const button = Locator.tag("button");

describe("Button", () => {
  it.effect("writes @foldkit/ui's attributes on an enabled button, and its click sends the message", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Clicks, { isDisabled: false, type: "submit" });

      s.expect(button)
        .toHaveAttributes({ type: "submit", tabindex: "0", "aria-disabled": false, "data-disabled": false })
        .click(button)
        .click(button)
        .expect(Locator.tag("p"))
        .toHaveText("++");
    }),
  );

  it.effect("marks a disabled button without disabling it, and drops its click", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Clicks, { isDisabled: true, type: "button" });

      s.expect(button).toHaveAttributes({
        type: "button",
        tabindex: "0",
        "aria-disabled": "true",
        "data-disabled": "",
        disabled: false,
      });

      expect(() => s.fire(button, "click")).toThrow('nothing handles "click" at <button>');
    }),
  );

  it.effect("is a button of type button unless told otherwise", () =>
    Effect.gen(function* () {
      const Plain = Html.component({ name: "Plain", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => Button(h).children("Close"),
      });

      const s = yield* HtmlScene.make(Plain, {});

      s.expect(button).toHaveAttributes({ type: "button", tabindex: "0", "aria-disabled": false });
    }),
  );
});
