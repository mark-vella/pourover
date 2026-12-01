import * as Array from "effect/Array";
import * as Result from "effect/Result";

// The tag of every case that writes a screenshot, which `pnpm shots` runs (`playwright.config.ts`).
export const SHOT = "@shot";

// The widths AGENTS.md "Pull requests" asks for, and the specs' viewports.
const SHOT_WIDTHS = [390, 1440] as const;

const SCREEN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

const SHOT_FILE = /^(?:390|1440)-[a-z0-9]+(?:-[a-z0-9]+)*\.png$/u;

/**
 * The file name a pull request's screenshot takes, `<width>-<screen>.png` (AGENTS.md "Pull requests"): the width of the
 * page's viewport and a kebab-case screen name, which `pnpm pr-media` accepts. Fails with the reason for any other width
 * or screen.
 */
export const shotName = ({ width, screen }: { readonly width: number; readonly screen: string }) => {
  if (!Array.some(SHOT_WIDTHS, (allowed) => allowed === width)) {
    return Result.fail(`a screenshot is taken at 390 or 1440 px wide, not ${width}`);
  }

  if (!SCREEN.test(screen)) {
    return Result.fail(`a screen name is lowercase words joined by hyphens, not "${screen}"`);
  }

  return Result.succeed(`${width}-${screen}.png`);
};

/** Whether a file name is one {@link shotName} gives. */
export const isShotFile = (name: string) => SHOT_FILE.test(name);
