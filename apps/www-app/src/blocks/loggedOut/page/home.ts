import * as Option from "effect/Option";
import type { Html } from "foldkit/html";

import { loginRouter } from "../../../route.ts";
import type { LoggedOutViewBuilder } from "../composition.ts";
import { Notice } from "../model.ts";

const featureCard = (title: string, description: string, h: LoggedOutViewBuilder): Html =>
  h.div(
    [h.Class("bg-white rounded-lg shadow-md p-6")],
    [
      h.h2([h.Class("text-xl font-semibold text-gray-800 mb-3")], [title]),
      h.p([h.Class("text-gray-600")], [description]),
    ],
  );

const noticeView = (maybeNotice: Option.Option<Notice>, h: LoggedOutViewBuilder): Html =>
  Option.match(maybeNotice, {
    onNone: () => h.empty,
    onSome: (notice) =>
      h.p(
        [h.Role("status"), h.Class("p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-800")],
        [Notice.match(notice, { AccountDeleted: () => "Your account has been deleted." })],
      ),
  });

export const view = (maybeNotice: Option.Option<Notice>, h: LoggedOutViewBuilder): Html =>
  h.div(
    [h.Class("max-w-4xl mx-auto px-4")],
    [
      noticeView(maybeNotice, h),
      h.div(
        [h.Class("text-center py-16")],
        [
          h.h1([h.Class("text-5xl font-bold text-gray-800 mb-6")], ["Welcome to Pourover"]),
          h.p(
            [h.Class("text-xl text-gray-600 mb-8")],
            ["A Foldkit app on Cloudflare, Alchemy and Effect, with onboarding run by a Durable Object."],
          ),
          h.a(
            [
              h.Href(loginRouter({ stopReminders: false })),
              h.Class(
                "inline-block px-8 py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 transition",
              ),
            ],
            ["Sign In"],
          ),
        ],
      ),
      h.div(
        [h.Class("grid grid-cols-1 md:grid-cols-3 gap-8 mt-16")],
        [
          featureCard(
            "Model as Union",
            "App state is fundamentally LoggedOut | LoggedIn, not a flat struct with optional session.",
            h,
          ),
          featureCard(
            "Route Guards",
            "Protected routes redirect to login. Auth routes redirect to onboarding when logged in.",
            h,
          ),
          featureCard(
            "Server Sessions",
            "Better Auth keeps the session in a first-party cookie. The app asks the gateway who is signed in.",
            h,
          ),
        ],
      ),
    ],
  );
