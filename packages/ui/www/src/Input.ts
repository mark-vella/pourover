import type * as Html from "@effect/ui/html/Html";

type Attributed<R> = { readonly attr: (name: string, value: string | undefined) => R };

/**
 * An `input` with `@foldkit/ui`'s input attributes, and the attributes its label and description take, for the caller
 * to lay out: `label` points at the input, and with `hasDescription` the input points at the description, whose id is
 * `<id>-description`. Disabled, it carries `disabled` and `data-disabled` and drops its input handler; invalid,
 * `aria-invalid="true"` and `data-invalid`.
 */
export const Input = <M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly type?: string;
    readonly value?: string;
    readonly placeholder?: string;
    readonly onInput?: (value: string) => M;
    readonly isDisabled?: boolean;
    readonly isInvalid?: boolean;
    readonly hasDescription?: boolean;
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
