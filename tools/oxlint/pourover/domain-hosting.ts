import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree, RuleOptionsSchema, Visitor } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

const modelProperties = {
  model: { type: "string", minLength: 1, description: "The Domain model's exported class name, such as `Onboarding`." },
  module: {
    type: "string",
    minLength: 1,
    description: "The last path segment of the module that exports it, without `.ts`, such as `Onboarding.model`.",
  },
} as const;

const HOST_OPTIONS_SCHEMA: RuleOptionsSchema = [
  { type: "object", properties: modelProperties, required: ["model", "module"], additionalProperties: false },
];

const SINGLE_HOST_SCHEMA: RuleOptionsSchema = [
  {
    type: "object",
    properties: {
      ...modelProperties,
      host: {
        type: "string",
        minLength: 1,
        description: "The one file, relative to the repository root, that may host the model.",
      },
    },
    required: ["model", "module", "host"],
    additionalProperties: false,
  },
];

const ModelOptions = Schema.Struct({ model: Schema.String, module: Schema.String });

const decodeModel = Schema.decodeUnknownOption(ModelOptions);

const decodeHost = Schema.decodeUnknownOption(Schema.Struct({ ...ModelOptions.fields, host: Schema.String }));

type ModelOptions = typeof ModelOptions.Type;

const isModelModule = (source: string, module: string): boolean => {
  const start = Option.match(String.lastIndexOf("/")(source), { onNone: () => 0, onSome: (index) => index + 1 });
  const segment = String.slice(start)(source);

  return segment === module || segment === `${module}.ts`;
};

const importedName = (specifier: ESTree.ImportSpecifier): string =>
  specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;

type ModelBindings = { readonly direct: Set<string>; readonly namespaces: Set<string> };

const collectBindings = (program: ESTree.Program, { model, module }: ModelOptions): ModelBindings => {
  const direct = new Set<string>();
  const namespaces = new Set<string>();

  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || !isModelModule(statement.source.value, module)) {
      continue;
    }

    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && importedName(specifier) === model) {
        direct.add(specifier.local.name);
      }

      if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.add(specifier.local.name);
      }
    }
  }

  return { direct, namespaces };
};

const isModel = (node: Node, model: string, bindings: ModelBindings): boolean => {
  const target = unwrap(node);

  if (target.type === "Identifier") {
    return bindings.direct.has(target.name);
  }

  if (target.type !== "MemberExpression" || target.computed || target.property.name !== model) {
    return false;
  }

  const namespace = unwrap(target.object);

  return namespace.type === "Identifier" && bindings.namespaces.has(namespace.name);
};

const isHostingCall = (call: ESTree.CallExpression, model: string, bindings: ModelBindings): boolean => {
  const callee = unwrap(call.callee);

  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.name === "layer" &&
    isModel(callee.object, model, bindings)
  );
};

const hostingCalls = (options: ModelOptions, onCall: (call: ESTree.CallExpression) => void): Visitor => {
  let bindings: ModelBindings = { direct: new Set(), namespaces: new Set() };

  return {
    Program(program) {
      bindings = collectBindings(program, options);
    },
    CallExpression(call) {
      if (isHostingCall(call, options.model, bindings)) {
        onCall(call);
      }
    },
  };
};

const normalized = (file: string): string => String.replaceAll("\\", "/")(file);

// Whether `filename`, as oxlint gives it, is the file at `path` relative to the repository root: the same path, or one
// that ends with it after a `/`, so the match does not depend on the directory oxlint runs in.
export const isFileAt = (filename: string, path: string): boolean => {
  const file = normalized(filename);
  const target = normalized(path);

  return file === target || String.endsWith(`/${target}`)(file);
};

export const noHostOptions = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Host a Domain model with its handlers alone, so no option such as `lazy` makes a view refold the aggregate's stored history.",
    },
    messages: {
      noHostOptions:
        "`{{model}}.layer` takes only its handlers. A `lazy` view folds the aggregate's stored history, which an erase shortens, so its state would be wrong or its delivery would die and hold the client's queue.",
    },
    schema: HOST_OPTIONS_SCHEMA,
  },
  create(context) {
    return Option.match(decodeModel(context.options[0]), {
      onNone: () => ({}),
      onSome: (options) =>
        hostingCalls(options, (call) => {
          const passesMore =
            call.arguments.length > 1 || Array.some(call.arguments, (arg) => arg.type === "SpreadElement");

          if (passesMore) {
            context.report({ node: call, messageId: "noHostOptions", data: { model: options.model } });
          }
        }),
    });
  },
});

export const singleHost = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Host a Domain model for a Worker in one composition only." },
    messages: {
      singleHost:
        "Only `{{host}}` hosts `{{model}}` for a Worker, so one place decides how it is hosted. Build the Worker's model through it.",
    },
    schema: SINGLE_HOST_SCHEMA,
  },
  create(context) {
    return Option.match(decodeHost(context.options[0]), {
      onNone: () => ({}),
      onSome: (options) => {
        if (isFileAt(context.filename, options.host)) {
          return {};
        }

        return hostingCalls(options, (call) => {
          context.report({ node: call, messageId: "singleHost", data: { model: options.model, host: options.host } });
        });
      },
    });
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-domain-hosting" },
  rules: {
    "no-host-options": noHostOptions,
    "single-host": singleHost,
  },
});
