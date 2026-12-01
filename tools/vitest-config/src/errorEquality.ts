import type { Vite } from "vitest/node";

const setupFile = `${import.meta.dirname}/errorEqualitySetup.ts`;

export const errorEquality = (): Vite.Plugin => ({
  name: "pourover:error-equality",
  config: () => ({ test: { setupFiles: [setupFile] } }),
});
