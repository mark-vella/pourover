import * as Option from "effect/Option";
import type * as Html from "effect/ui/html/Html";

import { Notice } from "../domain/Notice.ts";
import { ApplicationRoute } from "../routes.ts";

/** Renders the signed-out welcome page with any post-redirect notice. */
export const HomePage = <M>(h: Html.H<M>, maybeNotice: Option.Option<Notice>) => {
  const featureCard = (card: { readonly title: string; readonly description: string }) =>
    h.div
      .class("bg-white rounded-lg shadow-md p-6")
      .children(
        h.h2.class("text-xl font-semibold text-gray-800 mb-3").children(card.title),
        h.p.class("text-gray-600").children(card.description),
      );

  const noticeBanner = Option.match(maybeNotice, {
    onNone: () => null,
    onSome: (notice) =>
      h.p
        .attr("role", "status")
        .class("p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-800")
        .children(Notice.match(notice, { AccountDeleted: () => "Your account has been deleted." })),
  });

  return h.div.class("max-w-4xl mx-auto px-4").children(
    noticeBanner,
    h.div
      .class("text-center py-16")
      .children(
        h.h1.class("text-5xl font-bold text-gray-800 mb-6").children("Welcome to Pourover"),
        h.p
          .class("text-xl text-gray-600 mb-8")
          .children("An Effect UI app on Cloudflare, Alchemy and Effect, with onboarding run by a Durable Object."),
        h.a
          .attr("href", ApplicationRoute.Login.href())
          .class("inline-block px-8 py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 transition")
          .children("Sign In"),
      ),
    h.div.class("grid grid-cols-1 md:grid-cols-3 gap-8 mt-16").children(
      featureCard({
        title: "Model as Union",
        description: "App state is fundamentally LoggedOut | LoggedIn, not a flat struct with optional session.",
      }),
      featureCard({
        title: "Route Guards",
        description: "Protected routes redirect to login. Auth routes redirect to onboarding when logged in.",
      }),
      featureCard({
        title: "Server Sessions",
        description:
          "Better Auth keeps the session in a first-party cookie. The app asks the gateway who is signed in.",
      }),
    ),
  );
};
