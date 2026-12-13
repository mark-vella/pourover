import type * as Html from "effect/ui/html/Html";

type Attributed<R> = { readonly attr: (name: string, value: string | undefined) => R };

/**
 * Renders an `input` with paired `label` and `description` binders wiring `aria-describedby` to `<id>-description`
 * when `hasDescription` is true, and omits the input listener when `isDisabled` is true.
 */
export const Input = <M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly type?: string | undefined;
    readonly value?: string | undefined;
    readonly placeholder?: string | undefined;
    readonly onInput?: ((value: string) => M) | undefined;
    readonly isDisabled?: boolean | undefined;
    readonly isInvalid?: boolean | undefined;
    readonly hasDescription?: boolean | undefined;
  },
) => {
  const { id, type = "text", value, placeholder, onInput, isDisabled = false, isInvalid = false } = options;
  const descriptionId = `${id}-description`;

  const attributed = h.input
    .attr("id", id)
    .attr("type", type)
    .attr("aria-describedby", options.hasDescription === true ? descriptionId : undefined)
    .attr("disabled", isDisabled ? "" : undefined)
    .attr("data-disabled", isDisabled ? "" : undefined)
    .attr("aria-invalid", isInvalid ? "true" : undefined)
    .attr("data-invalid", isInvalid ? "" : undefined)
    .attr("placeholder", placeholder);

  const valued = value === undefined ? attributed : attributed.value(value);
  const input = onInput === undefined || isDisabled ? valued : valued.on("input", (event) => onInput(event.value));

  return {
    input,
    label: <R>(builder: Attributed<R>): R => builder.attr("for", id),
    description: <R>(builder: Attributed<R>): R => builder.attr("id", descriptionId),
  };
};
