// Prefer Effect helpers for collections, bigint and bytes. Bare and `globalThis.` access are reported;
// imports and local bindings shadow the global. Byte callers should preserve existing buffers through
// Effect's HTTP APIs or use its encoding/schema codecs; Effect 4 has no general Uint8Array module.
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, ESTree } from "@oxlint/plugins";

import { namespaceImports, resolvesToImport } from "./effect-namespace.ts";

const REPLACEMENTS: Record.ReadonlyRecord<string, string> = {
  "Array.from": "Array.fromIterable or Array.makeBy from effect/Array",
  "Array.isArray": "Array.isArray from effect/Array",
  "Array.of": "Array.make from effect/Array",
  "Object.keys": "Record.keys from effect/Record",
  "Object.values": "Record.values from effect/Record",
  "Object.entries": "Record.toEntries from effect/Record",
  "Object.fromEntries": "Record.fromEntries from effect/Record",
  "Object.hasOwn": "Record.has from effect/Record",
  BigInt: "BigInt.fromString or BigInt.fromNumber from effect/BigInt, which return an Option instead of throwing",
  Uint8Array: "Effect HTTP body helpers for existing buffers, or Effect encoding/schema codecs for encoded bytes",
  "Uint8Array.from":
    "Effect HTTP body helpers for existing buffers, or Effect encoding/schema codecs for encoded bytes",
  "Uint8Array.of": "Effect HTTP body helpers for existing buffers, or Effect encoding/schema codecs for encoded bytes",
};

// Global types an Effect module of the same name shadows in a reader's eye, though not in TypeScript's.
const SHADOWED_TYPES = ["Array", "Record", "BigInt"] as const;

// Unresolved, or resolved to a configured global without definitions. Property names and bindings are not references.
const isGlobal = (context: Context, node: ESTree.Node): boolean =>
  Option.match(
    Array.findFirst(context.sourceCode.getScope(node).references, (reference) => reference.identifier === node),
    { onNone: () => false, onSome: ({ resolved }) => resolved === null || resolved.defs.length === 0 },
  );

const propertyName = (node: ESTree.MemberExpression): string | undefined => {
  if (!node.computed) {
    return node.property.type === "Identifier" ? node.property.name : undefined;
  }

  return node.property.type === "Literal" && Predicate.isString(node.property.value) ? node.property.value : undefined;
};

// `Object.keys`, `globalThis.Object.keys` and `Object["keys"]` all resolve to "Object.keys".
const nativePath = (context: Context, node: ESTree.Node): string | undefined => {
  if (node.type === "Identifier") {
    return isGlobal(context, node) ? node.name : undefined;
  }

  if (node.type !== "MemberExpression") {
    return undefined;
  }

  const object = nativePath(context, node.object);
  const property = propertyName(node);

  if (object === undefined || property === undefined) {
    return undefined;
  }

  return object === "globalThis" ? property : `${object}.${property}`;
};

export const preferEffect = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Prefer Effect helpers over native Array, Object, BigInt and Uint8Array value operations." },
    messages: { native: "Native `{{name}}`: use {{replacement}}." },
    schema: [],
  },
  create(context) {
    const check = (node: ESTree.Node): void => {
      const { parent } = node;

      // Only full value paths count: `BigInt` in `BigInt.asIntN` or `let n: BigInt` is not a call to `BigInt`.
      if (parent?.type === "TSTypeReference" || parent?.type === "TSTypeQuery") {
        return;
      }

      if (parent?.type === "MemberExpression" && parent.object === node) {
        return;
      }

      const name = nativePath(context, node);

      if (name === undefined) {
        return;
      }

      const replacement = Record.get(REPLACEMENTS, name);

      if (Option.isSome(replacement)) {
        context.report({ node, messageId: "native", data: { name, replacement: replacement.value } });
      }
    };

    return { Identifier: check, MemberExpression: check };
  },
});

export const shadowedNativeType = defineRule({
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: {
      description:
        "Write `globalThis.Array<T>`, not `Array<T>`, in a file that imports `effect/Array` as `Array`, and the same for `Record` with `effect/Record` and `BigInt` with `effect/BigInt`. A namespace import has no type meaning, so TypeScript resolves the bare name to the global type (measured with tsrs on all three), while a reader takes it for the Effect module. It reports a bare type reference, `Array<T>`, `Record<K, V>` or `BigInt`, whose name a value namespace import of that module binds, and fixes it to `globalThis.<name>`. It leaves alone, neither reporting nor fixing, a reference that a type parameter, type alias, interface or other declaration in scope binds instead of the import, as `<BigInt>(value: BigInt) => value` or a block's own `type Array<T>`. It does not see the name in an `extends` or `implements` clause, or a namespace imported under another name.",
    },
    messages: {
      shadowed:
        "`{{name}}` here is the global type, not the `effect/{{name}}` module this file imports as `{{name}}`. Write `globalThis.{{name}}`.",
    },
    schema: [],
  },
  create(context) {
    let shadowed: ReadonlySet<string> = new Set();

    return {
      Program(program) {
        shadowed = new Set(
          Array.filter(SHADOWED_TYPES, (name) => namespaceImports(program, `effect/${name}`).has(name)),
        );
      },
      TSTypeReference(node) {
        const { typeName } = node;

        if (typeName.type !== "Identifier" || !shadowed.has(typeName.name)) {
          return;
        }

        const { name } = typeName;

        if (!resolvesToImport(context, typeName)) {
          return;
        }

        context.report({
          node: typeName,
          messageId: "shadowed",
          data: { name },
          fix: (fixer) => fixer.replaceText(typeName, `globalThis.${name}`),
        });
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-globals" },
  rules: { "prefer-effect": preferEffect, "shadowed-native-type": shadowedNativeType },
});
