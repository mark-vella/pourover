/**
 * @title Sharing a component across hosts
 *
 * Write a cart's logic once with no host import, finish it for the browser
 * and the terminal, add what only one host has, and test the logic alone.
 */
import { Command, Component, Head, UiSchema } from "@effect/ui"
import {
  OpenTui,
  OpenTuiCommand,
  OpenTuiSubscription
} from "@effect/ui-opentui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Story } from "@effect/ui/testing"
import { Effect, Schema } from "effect"

// ---------------------------------------------------------------------------
// The logic, in a package that imports no host
// ---------------------------------------------------------------------------

// Messages name what the user asked for, not the gesture, which differs by
// host: `RequestedPlace` is a click on the web and Enter in the terminal.
export const CartMessage = UiSchema.TaggedEnum({
  ChangedQuantity: { quantity: Schema.Number },
  RequestedPlace: {},
  FailedPlace: { reason: Schema.String }
})

// The write is a `Command.Service`: each app provides its Layer.
export class PlaceOrder
  extends Command.Service<PlaceOrder>()("cart/PlaceOrder", {
    args: { quantity: Schema.Number },
    success: CartMessage
  })
{}

const CartDef = Component.define({
  name: "Cart",
  props: Schema.Struct({ stock: Schema.Number }),
  model: Schema.Struct({
    quantity: Schema.Number,
    placing: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  }),
  message: CartMessage
})

// The empty view lets Story test CartLogic without a host.
export const CartLogic = CartDef.logic({
  init: () => ({ quantity: 1, placing: false, error: null }),
  update: {
    ChangedQuantity: ($, { quantity }) =>
      $.evolve({ quantity: Math.max(0, Math.min($.props.stock, quantity)) }),
    RequestedPlace: ($) =>
      $.model.placing
        ? $.model
        : $.evolve({ placing: true, error: null }).run(
          PlaceOrder.make({ quantity: $.model.quantity })
        ),
    FailedPlace: ($, { reason }) => $.evolve({ placing: false, error: reason })
  },
  head: ({ model }) => [Head.title(`Cart (${model.quantity})`)]
})

export const logicTested = Effect.gen(function*() {
  const story = yield* Story.make(CartLogic, { stock: 3 })
  story.send(CartMessage.ChangedQuantity({ quantity: 9 }))
  story.send(CartMessage.RequestedPlace())
    .expectExact(PlaceOrder.make({ quantity: 3 }))
    .resolve(PlaceOrder, CartMessage.FailedPlace({ reason: "Sold out" }))
  return story.model
})

// ---------------------------------------------------------------------------
// The browser host
// ---------------------------------------------------------------------------

// The shared FailedPlace handler records the error before the host focuses it.
const WebMessage = UiSchema.TaggedEnum({ ToggledHelp: {}, PressedEscape: {} })
const ErrorText = Html.ref("Cart.error", "p")

export const WebCart = Html.component(CartLogic, {
  message: WebMessage,
  model: Schema.Struct({ helpOpen: Schema.Boolean })
}).make({
  init: () => ({ helpOpen: false }),
  update: {
    FailedPlace: ($) =>
      $.run(HtmlCommand.focus(ErrorText, () => Component.noop)),
    ToggledHelp: ($) => $.evolve({ helpOpen: (open) => !open }),
    PressedEscape: ($) => $.evolve({ helpOpen: false })
  },
  subscriptions: ({ model }) => [
    model.helpOpen && HtmlSubscription.shortcuts([
      { key: "Escape", message: WebMessage.PressedEscape() }
    ])
  ],
  view: (h, model) =>
    h.div(
      h.input.attr("type", "number").prop("value", String(model.quantity)).on(
        "input",
        (event) =>
          CartMessage.ChangedQuantity({ quantity: Number(event.value) })
      ),
      h.button.on("click", CartMessage.RequestedPlace()).children(
        "Place order"
      ),
      h.button.on("click", WebMessage.ToggledHelp()).children("Help"),
      model.helpOpen && h.p("Orders ship in two days."),
      model.error !== null &&
        h.p.ref(ErrorText).attr("tabindex", "-1").children(model.error)
    )
})

// ---------------------------------------------------------------------------
// The terminal host
// ---------------------------------------------------------------------------

const TuiMessage = UiSchema.TaggedEnum({ PressedQuit: {} })

export const TuiCart = OpenTui.component(CartLogic, { message: TuiMessage })
  .make({
    update: { PressedQuit: ($) => $.run(OpenTuiCommand.quit()) },
    subscriptions: ({ model }) => [
      OpenTuiSubscription.shortcuts([
        {
          key: "up",
          message: CartMessage.ChangedQuantity({ quantity: model.quantity + 1 })
        },
        {
          key: "down",
          message: CartMessage.ChangedQuantity({ quantity: model.quantity - 1 })
        },
        { key: "return", message: CartMessage.RequestedPlace() },
        { key: "q", message: TuiMessage.PressedQuit() }
      ])
    ],
    view: (h, model) =>
      h.box.style({ flexDirection: "column" }).children(
        h.text(
          `Quantity: ${model.quantity}  (up/down, Enter to order, q to quit)`
        ),
        model.error !== null && h.text(model.error)
      )
  })
