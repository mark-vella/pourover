import { expect, it } from "@effect/vitest";

import { magicLinkEmail, verificationEmail } from "../src/AuthEmails.ts";

const url = "https://api.example.com/api/auth/verify-email?token=abc&callbackURL=%2F";

it("puts the link in both the text and the html body", () => {
  const mail = verificationEmail({ email: "ada@example.com", url });

  expect(mail.text).toContain(url);
  expect(mail.html).toContain('href="https://api.example.com/api/auth/verify-email?token=abc&amp;callbackURL=%2F"');
});

it("escapes a hostile url and email in the html body", () => {
  const mail = magicLinkEmail({
    email: '<img src=x onerror="alert(1)">@example.com',
    url: 'https://api.example.com/"><script>alert(1)</script>',
  });

  expect(mail.html).not.toContain("<script>");
  expect(mail.html).not.toContain("<img");
  expect(mail.html).toContain('href="https://api.example.com/&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
  expect(mail.html).toContain("as &lt;img src=x onerror=&quot;alert(1)&quot;&gt;@example.com:");
});
