import type { ESTree } from "@oxlint/plugins";

export const unwrap = (node: ESTree.Node): ESTree.Node => {
  let current = node;

  while (
    current.type === "ChainExpression" ||
    current.type === "ParenthesizedExpression" ||
    current.type === "TSNonNullExpression" ||
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSTypeAssertion" ||
    current.type === "TSInstantiationExpression"
  ) {
    current = current.expression;
  }

  return current;
};
