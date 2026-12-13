import type * as Html from "effect/ui/html/Html";

/**
 * Renders a focusable `button` (`type="button"` by default) that stays focusable via `aria-disabled="true"` and
 * `data-disabled` instead of native `disabled` while dropping its click handler when `isDisabled` is true.
 */
export const Button = <M>(
  h: Html.H<M>,
  options: {
    readonly type?: "button" | "submit" | "reset" | undefined;
    readonly isDisabled?: boolean | undefined;
    readonly onClick?: M | undefined;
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
