import * as Array from "effect/Array";
/// <reference types="vite/client" />
// Transitional: holds the Effect UI onboarding page to the Foldkit app's recorded markup; the migration's last unit deletes it.
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as Socket from "effect/socket/Socket";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as BrowserCase from "@effect/ui/html/testing/BrowserCase";
import * as Router from "@effect/ui/Router";
import * as Case from "@effect/ui/testing/Case";
import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import { Invalid, Valid } from "@pourover/ui-www/Field";

import { ApplicationRoute, LoggedInRoute } from "../../routes.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { goldenPage, loggedInPageSlot } from "../../testing/goldenPage.ts";
import { normalizeHtml } from "../../testing/normalizeHtml.ts";
import { Action, Intent, type OnboardingPageModel, Problem, ReminderStop, Workflow, initModel } from "./model.ts";
import { OnboardingPage } from "./OnboardingPage.ts";
import { applyProgress } from "./update.ts";

const goldenFiles = Record.mapKeys(
  import.meta.glob<string>("../../testing/golden/*.html", { query: "?raw", import: "default", eager: true }),
  (path) => Function.pipe(path, String.replace("../../testing/golden/", ""), String.replace(".html", "")),
);

const userId = UserId.make("u-sam");

const commandId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const atOnboarding = LoggedInRoute.Onboarding();

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-28T10:00:00Z");

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const needsTerms: Progress = { state: "in-progress", profile, next: ["profile", "terms"] };

const ready: Progress = { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] };

const completed: Progress = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] };

const expired: Progress = { state: "not-started", next: [] };

const initial = initModel(userId, atOnboarding);

const stopped = (problem: Problem): OnboardingPageModel => ({ ...initial, workflow: Workflow.Failed({ problem }) });

const loaded = (progress: Progress, fields: Partial<OnboardingPageModel> = {}): OnboardingPageModel => ({
  ...applyProgress(initial, progress),
  ...fields,
});

const saveProfile = Intent.SaveProfile({ profile });

/** Every onboarding state of `src/golden.test.ts`. */
const states: ReadonlyArray<readonly [name: string, model: OnboardingPageModel]> = [
  // Page screens
  ["loading", initial],
  ["failed", stopped(Problem.Unavailable())],
  ["failed-forbidden", stopped(Problem.Forbidden())],
  ["failed-signed-out", stopped(Problem.SignedOut())],
  ["failed-step-not-allowed", stopped(Problem.StepNotAllowed({ step: "terms" }))],
  ["profile", loaded(needsProfile)],
  [
    "profile-filled",
    loaded(needsProfile, { displayName: Valid({ value: "Lin" }), countryCode: Valid({ value: "MT" }) }),
  ],
  [
    "profile-invalid",
    loaded(needsProfile, {
      displayName: Invalid({ value: " ", errors: ["Display name is required"] }),
      countryCode: Valid({ value: "MT" }),
    }),
  ],
  [
    "profile-saving",
    loaded(needsProfile, {
      displayName: Valid({ value: "Sam" }),
      countryCode: Valid({ value: "MT" }),
      action: Action.Sending({ intent: saveProfile, recorded: false }),
    }),
  ],
  ["terms", loaded(needsTerms)],
  ["terms-predicted", loaded(needsProfile, { action: Action.Predicting({ intent: saveProfile }) })],
  ["terms-confirming", loaded(needsProfile, { action: Action.Confirming({ intent: saveProfile }) })],
  [
    "terms-accepting",
    loaded(needsTerms, { action: Action.Sending({ intent: Intent.AcceptTerms(), recorded: false }) }),
  ],
  [
    "terms-refused",
    loaded(needsTerms, { action: Action.Refused({ problem: Problem.StepNotAllowed({ step: "terms" }) }) }),
  ],
  [
    "terms-unconfirmed",
    loaded(needsTerms, { action: Action.Unconfirmed({ intent: Intent.AcceptTerms(), commandId }) }),
  ],
  ["churned", loaded({ ...needsTerms, state: "churned" })],
  ["submit", loaded(ready)],
  ["submit-predicted", loaded(needsTerms, { action: Action.Predicting({ intent: Intent.AcceptTerms() }) })],
  ["submit-submitting", loaded(ready, { action: Action.Sending({ intent: Intent.Submit(), recorded: false }) })],
  ["submit-refused-forbidden", loaded(ready, { action: Action.Refused({ problem: Problem.Forbidden() }) })],
  ["finishing", loaded(finishing)],
  ["finishing-predicted", loaded(ready, { action: Action.Predicting({ intent: Intent.Submit() }) })],
  ["finishing-unconfirmed", loaded(finishing, { action: Action.Unconfirmed({ intent: Intent.Submit(), commandId }) })],
  ["resolution-required", loaded({ ...finishing, accountWrite: "resolution-required", next: [] })],
  ["abandoned", loaded({ ...finishing, accountWrite: "abandoned", next: [] })],
  ["completed", loaded(completed)],
  ["onboarding-expired", loaded(expired)],

  // Reminder stop notices
  ["reminders-stopping", loaded(needsProfile, { reminderStop: ReminderStop.Stopping() })],
  ["reminders-stopped", loaded(needsProfile, { reminderStop: ReminderStop.Stopped() })],
  ["reminders-stopped-expired", loaded(expired, { reminderStop: ReminderStop.Stopped() })],
  ["reminders-not-needed", loaded(finishing, { reminderStop: ReminderStop.NotNeeded() })],
  ["reminders-failed", loaded(needsProfile, { reminderStop: ReminderStop.Failed({ problem: Problem.Unavailable() }) })],
];

// A state starts from its Model, so no Command runs. The watch dials a socket that never answers, so no frame
// changes the state before it is printed.
const silentSocket = Layer.succeed(Socket.WebSocketConstructor, () => ({
  readyState: 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  close: () => {},
  send: () => {},
}));

const services = Onboarding.layerAt("https://app.test").pipe(Layer.provide([FetchHttpClient.layer, silentSocket]));

/**
 * The states whose profile form shows a chosen country. `goldenPage` rebuilds a golden file with attributes only, and a
 * `select`'s `value` attribute does not choose its option, so those files do not print back; their page is read from
 * the file's text instead: the lines inside the logged-in shell's `main`, dedented.
 */
const chosenCountry: ReadonlyArray<string> = ["profile-filled", "profile-invalid", "profile-saving"];

const indentOf = (line: string): number => line.length - String.trimStart(line).length;

const pageLinesOf = Effect.fnUntraced(function* (golden: string) {
  const lines = String.split(golden, "\n");

  const index = yield* Effect.fromOption(
    Array.findFirstIndex(lines, (line) => String.trim(line) === '<main class="py-8">'),
  );

  const main = yield* Effect.fromOption(Array.get(lines, index));
  const depth = indentOf(main) + 2;

  const page = Array.takeWhile(
    Array.drop(lines, index + 1),
    (line) => String.isNonEmpty(line) && indentOf(line) >= depth,
  );

  return `${Array.join(Array.map(page, String.slice(depth)), "\n")}\n`;
});

const recordedPage = (name: string, golden: string) =>
  Array.contains(chosenCountry, name) ? pageLinesOf(golden) : goldenPage(golden, loggedInPageSlot);

const pageRoot = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);

    return container;
  }),
  (container) => Effect.sync(() => container.remove()),
);

/** Mounts the page at `model`, with the Router at the onboarding address, and prints the normalized markup of the page's root. */
const renderedPage = Effect.fnUntraced(function* (model: OnboardingPageModel) {
  const container = yield* pageRoot;

  const router = Router.memory({ routes: ApplicationRoute, url: ApplicationRoute.print(atOnboarding) });

  const { golden } = Case.make(OnboardingPage, {
    golden: { props: { initialRoute: atOnboarding, userId }, model, layer: Layer.merge(services, router) },
  });

  yield* BrowserCase.mount(golden, container);

  const page = yield* Effect.fromNullishOr(container.firstElementChild);

  return normalizeHtml(page);
}, Effect.scoped);

describe("golden markup of the onboarding page", () => {
  it.effect.each(states)("%s renders the page the Foldkit app recorded", ([name, model]) =>
    Effect.gen(function* () {
      const file = yield* Effect.fromNullishOr(goldenFiles[name]);
      const recorded = yield* recordedPage(name, file);
      const rendered = yield* renderedPage(model);

      expect(rendered).toBe(recorded);
    }),
  );
});
