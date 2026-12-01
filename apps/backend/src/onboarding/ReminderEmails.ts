import * as Array from "effect/Array";

import { type MailContent, escapeHtml } from "@pourover/mail";
import type { ReminderStage } from "@pourover/onboarding/Client/RemindClient.command";

export type ReminderLinks = {
  readonly onboardingUrl: string;
  readonly stopUrl: string;
};

export const reminderLinks = (appUrl: URL): ReminderLinks => {
  const onboarding = new URL("/onboarding", appUrl);
  const stop = new URL(onboarding);
  stop.search = "stop-reminders";

  return { onboardingUrl: onboarding.href, stopUrl: stop.href };
};

type ReminderCopy = {
  readonly subject: string;
  readonly lead: string;
  readonly closing?: string;
};

const appName = "Pourover";

const footer = `You're getting this because you started signing up for ${appName}. Don't want reminders?`;

const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`;

const link = (url: string) => `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;

const reminderEmail = ({ subject, lead, closing }: ReminderCopy, { onboardingUrl, stopUrl }: ReminderLinks) => {
  const closingLines = Array.fromNullishOr(closing);

  return {
    subject,
    text: Array.join([lead, onboardingUrl, ...closingLines, `${footer} ${stopUrl}`], "\n\n") + "\n",
    html: Array.join(
      [
        paragraph(lead),
        `<p>${link(onboardingUrl)}</p>`,
        ...Array.map(closingLines, paragraph),
        `<p>${escapeHtml(footer)} ${link(stopUrl)}</p>`,
      ],
      "",
    ),
  };
};

export const reminderEmails = {
  "12h": (links) =>
    reminderEmail(
      {
        subject: `Finish setting up your ${appName} account`,
        lead: `You started setting up your ${appName} account but haven't finished yet. It only takes a few minutes. Pick up where you left off:`,
      },
      links,
    ),
  "1w": (links) =>
    reminderEmail(
      {
        subject: `Your ${appName} account is almost ready`,
        lead: `Your ${appName} account is still waiting for a few details. Finish setting it up here:`,
      },
      links,
    ),
  "1m": (links) =>
    reminderEmail(
      {
        subject: `Last reminder: finish your ${appName} account`,
        lead: `This is our last reminder. If you still want your ${appName} account, finish setting it up here:`,
        closing: "After this we'll stop reminding you, though you can come back at any time.",
      },
      links,
    ),
} satisfies { readonly [Stage in ReminderStage]: (links: ReminderLinks) => MailContent };
