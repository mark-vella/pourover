import * as Function from "effect/Function";
import * as String from "effect/String";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

// A comment as oxlint and oxc-parser both give it, so the suppression count reads directives as this rule does.
type Comment = Pick<ESTree.Comment, "type" | "value">;

interface Directive {
  readonly name: string;
  readonly reason: string;
  readonly style: "dashes" | "trailing";
}

const LINT_DIRECTIVE = /^(?<name>(?:oxlint|eslint)-disable(?:-next-line|-line)?)(?=\s|$)/u;

const TS_DIRECTIVE = /^[/*\s]*(?<name>@ts-(?:expect-error|ignore|nocheck))(?![\w-])/u;

const EFFECT_DIRECTIVE = /(?<name>@effect-diagnostics(?:-next-line)?)(?=\s+(?:\w+|\*):\w)/u;

const DASH_SEPARATOR = /\s-{2,}\s/u;

const MIN_REASON_LENGTH = 3;

const dashedReason = (rest: string): string => {
  const match = DASH_SEPARATOR.exec(rest);

  return match === null ? "" : Function.pipe(rest, String.slice(match.index + match[0].length), String.trim);
};

const trailingReason = (rest: string): string =>
  Function.pipe(rest, String.replace(/^\s*(?::|-+)?\s*/u, ""), String.trim);

const lintDirective = (comment: Comment): Directive | undefined => {
  const text = String.trimStart(comment.value);
  const name = LINT_DIRECTIVE.exec(text)?.groups?.name;

  if (name === undefined) {
    return undefined;
  }

  return { name, reason: dashedReason(String.slice(name.length)(text)), style: "dashes" };
};

const tsDirective = (comment: Comment): Directive | undefined => {
  const lines = comment.type === "Line" ? [comment.value] : String.split(comment.value, "\n");

  for (const line of lines) {
    const match = TS_DIRECTIVE.exec(line);
    const name = match?.groups?.name;

    if (match === null || name === undefined) {
      continue;
    }

    return { name, reason: trailingReason(String.slice(match[0].length)(line)), style: "trailing" };
  }

  return undefined;
};

const effectDirective = (comment: Comment): Directive | undefined => {
  const match = EFFECT_DIRECTIVE.exec(comment.value);
  const name = match?.groups?.name;

  if (match === null || name === undefined) {
    return undefined;
  }

  return {
    name,
    reason: dashedReason(String.slice(match.index + name.length)(comment.value)),
    style: "dashes",
  };
};

export const directiveOf = (comment: Comment): Directive | undefined =>
  lintDirective(comment) ?? tsDirective(comment) ?? effectDirective(comment);

const isMeaningful = (reason: string): boolean => reason.length >= MIN_REASON_LENGTH && /[\p{L}\p{N}]/u.test(reason);

export const requireReason = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require every lint, TypeScript, and Effect diagnostic suppression comment to state why it is needed.",
    },
    messages: {
      dashes: `\`{{name}}\` needs a reason: append \` -- <why this is safe>\` (at least ${MIN_REASON_LENGTH} characters).`,
      trailing: `\`{{name}}\` needs a reason: write it after the directive, e.g. \`// {{name}} -- <why>\` (at least ${MIN_REASON_LENGTH} characters).`,
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === "Shebang") {
            continue;
          }

          const directive = directiveOf(comment);

          if (directive === undefined || isMeaningful(directive.reason)) {
            continue;
          }

          context.report({
            node: comment,
            messageId: directive.style,
            data: { name: directive.name },
          });
        }
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-directives" },
  rules: {
    "require-reason": requireReason,
  },
});
