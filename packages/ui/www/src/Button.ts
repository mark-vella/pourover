import type * as Html from "@effect/ui/html/Html";

/**
 * A `button` with `@foldkit/ui`'s button attributes, for the caller to style and fill: `type` (`button` by default) and
 * `tabindex="0"`; when disabled, `aria-disabled="true"` and `data-disabled`, and no click handler, so it stays
 * focusable and announced but does nothing.
 */
export const Button = <M>(
  h: Html.H<M>,
  options: {
    readonly type?: "button" | "submit" | "reset";
    readonly isDisabled?: boolean;
    readonly onClick?: M;
  } = {},
) => {
  const { type = "button", isDisabled = false, onClick } = options;

  const button = h.button
    .attr("type", type)
    .attr("tabindex", "0")
    .attr("aria-disabled", isDisabled ? "true" : undefined)
    .attr("data-disabled", isDisabled ? "" : undefined);

  return onClick === undefined || isDisabled ? button : button.on("click", onClick);
};
