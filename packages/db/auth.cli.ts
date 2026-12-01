import { type BetterAuthOptions, betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";

import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";

import { makeAuthOptions } from "@pourover/auth/AuthOptions";

import { account, session, user, verification } from "./src/schema/relationships.ts";

const noMail = {
  sendMagicLink: () => Promise.resolve(),
  sendVerificationEmail: () => Promise.resolve(),
  sendPasswordReset: () => Promise.resolve(),
};

// The CLI reads only `auth.options`, at runtime. Instantiating at `BetterAuthOptions` gives the export Better Auth's named
// `Auth<BetterAuthOptions>`: the type inferred from these options reaches zod's `$strip` through the plugins, which this
// package's declarations cannot name (TS2883 on TypeScript 7.1 and tsrs).
// @public -- the Better Auth CLI reads `auth` from its `--config` module.
export const auth = betterAuth<BetterAuthOptions>({
  ...makeAuthOptions({ mail: noMail, logger: { disabled: true } }),
  database: drizzleAdapter(drizzle.mock(), { provider: "pg", schema: { user, session, account, verification } }),
});
