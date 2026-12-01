import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, ESTree, RuleOptionsSchema } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

const OPTIONS_SCHEMA: RuleOptionsSchema = [
  {
    type: "object",
    properties: {
      drizzleObjectName: {
        anyOf: [
          { type: "string", minLength: 1 },
          { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        ],
        description:
          "Receiver names treated as Drizzle databases or transactions (e.g. `db`, `tx`). An empty array matches every receiver.",
      },
    },
    additionalProperties: false,
  },
];

const isTransparentParent = (node: Node): boolean =>
  node.type === "ChainExpression" ||
  node.type === "ParenthesizedExpression" ||
  node.type === "TSNonNullExpression" ||
  node.type === "TSAsExpression" ||
  node.type === "TSSatisfiesExpression" ||
  node.type === "TSTypeAssertion";

const staticName = (node: Node): string | undefined => {
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return node.name;
  }

  if (node.type === "Literal" && Predicate.isString(node.value)) {
    return node.value;
  }

  return undefined;
};

const memberName = (node: ESTree.MemberExpression): string | undefined =>
  node.computed ? staticName(unwrap(node.property)) : staticName(node.property);

const calledMember = (call: ESTree.CallExpression, name: string): ESTree.MemberExpression | undefined => {
  const callee = unwrap(call.callee);

  return callee.type === "MemberExpression" && memberName(callee) === name ? callee : undefined;
};

const decodeOptions = Schema.decodeUnknownOption(
  Schema.Struct({ drizzleObjectName: Schema.String.pipe(Schema.ArrayEnsure, Schema.optionalKey) }),
);

const configuredNames = (options: Context["options"]): ReadonlyArray<string> => {
  const [first] = options;

  return Option.match(decodeOptions(first), {
    onNone: () => [],
    onSome: ({ drizzleObjectName = [] }) => drizzleObjectName,
  });
};

const receiverName = (node: Node): string | undefined => {
  const target = unwrap(node);

  switch (target.type) {
    case "Identifier":
      return target.name;
    case "ThisExpression":
      return "this";
    case "MemberExpression":
      return memberName(target);
    case "AwaitExpression":
      return receiverName(target.argument);
    case "YieldExpression":
      return target.argument === null ? undefined : receiverName(target.argument);
    case "CallExpression": {
      const callee = unwrap(target.callee);

      if (callee.type === "MemberExpression" && memberName(callee) === "with") {
        return receiverName(callee.object);
      }

      if (callee.type === "Identifier") {
        return callee.name;
      }

      return callee.type === "MemberExpression" ? memberName(callee) : undefined;
    }

    default:
      return undefined;
  }
};

const receiverPath = (node: Node): string => {
  const target = unwrap(node);

  switch (target.type) {
    case "Identifier":
      return target.name;
    case "ThisExpression":
      return "this";
    case "MemberExpression": {
      const name = memberName(target) ?? "[...]";

      return `${receiverPath(target.object)}.${name}`;
    }

    case "AwaitExpression":
      return `(await ${receiverPath(target.argument)})`;
    case "YieldExpression":
      return target.argument === null ? "(yield)" : `(yield* ${receiverPath(target.argument)})`;
    case "CallExpression":
      return `${receiverPath(target.callee)}(...)`;
    default:
      return "...";
  }
};

const isDrizzleReceiver = (node: Node, names: ReadonlyArray<string>): boolean => {
  if (names.length === 0) {
    return true;
  }

  const name = receiverName(node);

  return name !== undefined && names.includes(name);
};

const isUsableWhere = (call: ESTree.CallExpression): boolean => {
  const [condition] = call.arguments;

  if (condition === undefined) {
    return false;
  }

  const value = unwrap(condition);

  if (value.type === "Identifier" && value.name === "undefined") {
    return false;
  }

  if (value.type === "Literal" && value.value === null) {
    return false;
  }

  return !(value.type === "UnaryExpression" && value.operator === "void");
};

interface ChainLink {
  readonly name: string;
  readonly member: ESTree.MemberExpression;
  readonly call: ESTree.CallExpression | undefined;
}

const chainAfter = (call: ESTree.CallExpression): ReadonlyArray<ChainLink> => {
  const links: globalThis.Array<ChainLink> = [];
  let current: Node = call;

  for (;;) {
    let parent: Node | null = current.parent;

    while (parent !== null && isTransparentParent(parent)) {
      current = parent;
      parent = current.parent;
    }

    if (parent === null || parent.type !== "MemberExpression" || parent.object !== current) {
      return links;
    }

    const name = memberName(parent);
    const grandparent: Node | null = parent.parent;

    const invoked: ESTree.CallExpression | undefined =
      grandparent?.type === "CallExpression" && grandparent.callee === parent ? grandparent : undefined;

    if (name !== undefined) {
      links.push({ name, member: parent, call: invoked });
    }

    current = invoked ?? parent;
  }
};

const hasWhere = (links: ReadonlyArray<ChainLink>): boolean =>
  Array.some(links, (link) => link.name === "where" && link.call !== undefined && isUsableWhere(link.call));

export const enforceDeleteWithWhere = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Require `.where(...)` on Drizzle `delete` queries so a missing condition cannot delete every row.",
    },
    messages: {
      enforceDeleteWithWhere:
        "Without `.where(...)` this deletes every row in the table. Use `{{drizzleObjName}}.delete(...).where(...)`; if deleting every row is intended, disable this rule here with a reason.",
    },
    schema: OPTIONS_SCHEMA,
    defaultOptions: [{ drizzleObjectName: [] }],
  },
  create(context) {
    const names = configuredNames(context.options);

    return {
      CallExpression(node) {
        const member = calledMember(node, "delete");

        if (member === undefined || !isDrizzleReceiver(member.object, names) || hasWhere(chainAfter(node))) {
          return;
        }

        context.report({
          node: member,
          messageId: "enforceDeleteWithWhere",
          data: { drizzleObjName: receiverPath(member.object) },
        });
      },
    };
  },
});

export const enforceUpdateWithWhere = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require `.where(...)` on Drizzle `update(...).set(...)` queries so a missing condition cannot update every row.",
    },
    messages: {
      enforceUpdateWithWhere:
        "Without `.where(...)` this updates every row in the table. Use `{{drizzleObjName}}.update(...).set(...).where(...)`; if updating every row is intended, disable this rule here with a reason.",
    },
    schema: OPTIONS_SCHEMA,
    defaultOptions: [{ drizzleObjectName: [] }],
  },
  create(context) {
    const names = configuredNames(context.options);

    return {
      CallExpression(node) {
        const member = calledMember(node, "update");

        if (member === undefined || !isDrizzleReceiver(member.object, names)) {
          return;
        }

        const links = chainAfter(node);
        const set = Array.findFirst(links, (link) => link.name === "set");

        if (Option.isNone(set) || hasWhere(links)) {
          return;
        }

        context.report({
          node: set.value.member,
          messageId: "enforceUpdateWithWhere",
          data: { drizzleObjName: receiverPath(member.object) },
        });
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-drizzle" },
  rules: {
    "enforce-delete-with-where": enforceDeleteWithWhere,
    "enforce-update-with-where": enforceUpdateWithWhere,
  },
});
