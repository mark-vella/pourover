import * as Match from "effect/Match";
import type { Html } from "foldkit/html";

import { Button } from "@foldkit/ui";

import { notFoundView } from "../../notFoundView.ts";
import { accountRouter, onboardingRouter } from "../../route.ts";
import {
  AccountModelBinding,
  LoggedInComposition,
  type LoggedInViewBuilder,
  OnboardingModelBinding,
} from "./composition.ts";
import { Message } from "./message.ts";
import { Logout } from "./model.ts";

const signOutLabel = (logout: typeof Logout.Type): string =>
  Logout.match(logout, { Idle: () => "Sign Out", SigningOut: () => "Signing out...", Failed: () => "Sign Out" });

const signOutFailure = (logout: typeof Logout.Type, h: LoggedInViewBuilder): Html =>
  Logout.match(logout, {
    Idle: () => h.empty,
    SigningOut: () => h.empty,
    Failed: () =>
      h.div(
        [
          h.Role("alert"),
          h.Class(
            "max-w-4xl mx-auto mt-4 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center",
          ),
        ],
        [
          h.p([], ["We could not confirm that you signed out. You may still be signed in."]),
          h.button(
            [h.Type("button"), h.OnClick(Message.ClickedLogout()), h.Class("font-medium underline cursor-pointer")],
            ["Try again"],
          ),
        ],
      ),
  });

const navigationView = (logout: typeof Logout.Type, h: LoggedInViewBuilder): Html =>
  h.nav(
    [h.Class("bg-blue-600 text-white p-4")],
    [
      h.div(
        [h.Class("max-w-4xl mx-auto flex justify-between items-center")],
        [
          h.a(
            [
              h.Href(onboardingRouter({ stopReminders: false })),
              h.Class("hover:bg-blue-700 font-medium px-3 py-1 rounded transition"),
            ],
            ["Pourover"],
          ),
          h.div(
            [h.Class("flex items-center gap-2")],
            [
              h.a(
                [
                  h.Href(accountRouter({ linkExpired: false })),
                  h.Class("hover:bg-blue-700 font-medium px-3 py-1 rounded transition"),
                ],
                ["Account"],
              ),
              Button.view(
                {
                  isDisabled: Logout.guards.SigningOut(logout),
                  onClick: Message.ClickedLogout(),
                  toView: (attributes) =>
                    h.button(
                      [
                        ...attributes.button,
                        h.Class(
                          "px-4 py-1 bg-blue-700 rounded font-medium hover:bg-blue-800 transition cursor-pointer",
                        ),
                      ],
                      [signOutLabel(logout)],
                    ),
                },
                h,
              ),
            ],
          ),
        ],
      ),
    ],
  );

export const view = LoggedInComposition.makeView((model, h) =>
  h.div(
    [h.Class("min-h-screen")],
    [
      navigationView(model.logout, h),
      signOutFailure(model.logout, h),
      h.main(
        [h.Class("py-8")],
        [
          Match.value(model.route).pipe(
            Match.tagsExhaustive({
              Onboarding: () =>
                h.block(OnboardingModelBinding.embedView({ slotId: "onboarding", model: model.onboardingModel })),
              Account: () => h.block(AccountModelBinding.embedView({ slotId: "account", model: model.accountModel })),
              NotFound: ({ path }) =>
                notFoundView(path, onboardingRouter({ stopReminders: false }), "Go to onboarding", h),
            }),
          ),
        ],
      ),
    ],
  ),
);
