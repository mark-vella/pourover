import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Html from "@effect/ui/html/Html";
import * as HtmlLocator from "@effect/ui/html/testing/HtmlLocator";
import * as HtmlScene from "@effect/ui/html/testing/HtmlScene";
import * as Locator from "@effect/ui/testing/Locator";
import * as UiSchema from "@effect/ui/UiSchema";
import { describe, expect, it } from "@effect/vitest";

import { Input } from "../src/Input.ts";

const Message = UiSchema.TaggedEnum({ ChangedEmail: { value: Schema.String } });

const Props = Schema.Struct({ isDisabled: Schema.Boolean, isInvalid: Schema.Boolean });

const Email = Html.component({ name: "Email", props: Props, model: Schema.String, message: Message }).make({
  init: () => "ada",
  update: (_, { value }) => value,
  view: (h, value) => {
    const email = Input(h, {
      id: "email",
      type: "email",
      value,
      placeholder: "you@example.com",
      onInput: (typed) => Message.ChangedEmail({ value: typed }),
      isDisabled: h.props.isDisabled,
      isInvalid: h.props.isInvalid,
      hasDescription: h.props.isInvalid,
    });

    return h.div.children(
      email.label(h.label).children("Email"),
      email.input,
      h.props.isInvalid && email.description(h.p).children("Enter a valid email address"),
    );
  },
});

const input = Locator.tag("input");

describe("Input", () => {
  it.effect("ties the label to the input and sends what is typed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Email, { isDisabled: false, isInvalid: false });

      s.expect(input)
        .toHaveAttributes({
          id: "email",
          type: "email",
          placeholder: "you@example.com",
          "aria-describedby": false,
          "aria-invalid": false,
          "data-invalid": false,
          disabled: false,
          "data-disabled": false,
        })
        .expect(Locator.tag("label"))
        .toHaveAttribute("for", "email")
        .type(HtmlLocator.label("Email"), "ada@example.test")
        .expect(input)
        .toHaveValue("ada@example.test");
    }),
  );

  it.effect("marks an invalid input and points it at its description", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Email, { isDisabled: false, isInvalid: true });

      s.expect(input)
        .toHaveAttributes({ "aria-invalid": "true", "data-invalid": "", "aria-describedby": "email-description" })
        .expect(Locator.tag("p"))
        .toHaveAttribute("id", "email-description");
    }),
  );

  it.effect("disables a disabled input and drops its input handler", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Email, { isDisabled: true, isInvalid: false });

      s.expect(input).toHaveAttributes({ disabled: "", "data-disabled": "" }).expect(input).toHaveValue("ada");

      expect(() => s.fire(input, "input", { value: "eve" })).toThrow('nothing handles "input" at <input>');
    }),
  );
});
