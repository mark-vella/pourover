import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as String from "effect/String";

export const BROWSER_PASSWORD = "pourover-browser";

/** The one reset token the stub auth Worker accepts; any other answers `INVALID_TOKEN`, as a spent link does. */
export const BROWSER_RESET_TOKEN = "BrowserResetToken24Chars";

const SLOW_PREFIX = "slow-";

const UNWRITABLE_PREFIX = "unwritable-";

const STALE_PREFIX = "stale-";

export const SLOW_ACCOUNT_WRITE = Duration.seconds(3);

export const STALE_SESSION_AGE = Duration.hours(1);

export const browserEmail = (name: string) => `${name}@example.test`;

export const slowBrowserEmail = (name: string) => browserEmail(`${SLOW_PREFIX}${name}`);

export const unwritableBrowserEmail = (name: string) => browserEmail(`${UNWRITABLE_PREFIX}${name}`);

export const staleBrowserEmail = (name: string) => browserEmail(`${STALE_PREFIX}${name}`);

// Without an "@" the end is -1, as the native indexOf gave, which drops the last character.
export const userIdOf = (email: string) =>
  `u-${String.slice(
    0,
    Option.getOrElse(String.indexOf("@")(email), () => -1),
  )(email)}`;

export const browserEmailOf = (userId: string) => browserEmail(String.slice("u-".length)(userId));

export const hasSlowAccountWrite = (userId: string) => String.startsWith(`u-${SLOW_PREFIX}`)(userId);

export const hasUnwritableAccount = (userId: string) => String.startsWith(`u-${UNWRITABLE_PREFIX}`)(userId);

export const hasStaleSession = (userId: string) => String.startsWith(`u-${STALE_PREFIX}`)(userId);
