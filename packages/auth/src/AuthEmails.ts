import * as Duration from "effect/Duration";

import { type MailContent, escapeHtml } from "@pourover/mail";

import { passwordResetLinkLifetime } from "./LinkLifetimes.ts";

export type MailLink = {
  readonly email: string;
  readonly url: string;
};

type LinkCopy = {
  readonly subject: string;
  readonly intro: string;
  readonly action: string;
  readonly ignore: string;
};

const appName = "Pourover";

const linkEmail = (copy: LinkCopy, url: string): MailContent => ({
  subject: copy.subject,
  text: `${copy.intro}\n\n${url}\n\n${copy.ignore}\n`,
  html: `<p>${escapeHtml(copy.intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(copy.action)}</a></p><p>${escapeHtml(copy.ignore)}</p>`,
});

export const verificationEmail = ({ email, url }: MailLink): MailContent =>
  linkEmail(
    {
      subject: `Verify your ${appName} email address`,
      intro: `Open this link to verify ${email} for your ${appName} account:`,
      action: "Verify email address",
      ignore: `If you did not create a ${appName} account, ignore this email.`,
    },
    url,
  );

export const passwordResetEmail = ({ email, url }: MailLink): MailContent =>
  linkEmail(
    {
      subject: `Reset your ${appName} password`,
      intro: `Open this link within ${Duration.toMinutes(passwordResetLinkLifetime)} minutes to choose a new password for ${email}. Every device signed in to your ${appName} account will be signed out:`,
      action: "Choose a new password",
      ignore: "If you did not ask to reset your password, ignore this email. Your password stays as it is.",
    },
    url,
  );

export const magicLinkEmail = ({ email, url }: MailLink): MailContent =>
  linkEmail(
    {
      subject: `Sign in to ${appName}`,
      intro: `Open this link to sign in to ${appName} as ${email}:`,
      action: `Sign in to ${appName}`,
      ignore: "If you did not ask to sign in, ignore this email.",
    },
    url,
  );
