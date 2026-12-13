import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as FoldkitField from "foldkit/fieldValidation";
import { describe, expect, it } from "vitest";

import {
  Invalid,
  NotValidated,
  Rule,
  Valid,
  Validating,
  allValid,
  isInvalid,
  makeRules,
  match,
  validate,
} from "../src/Field.ts";

const email = makeRules({ required: "Email is required", rules: [Rule.email("Enter a valid email address")] });

const optional = makeRules({ rules: [Rule.oneOf(["MT", "IT"], "Choose a country")] });

describe("validate", () => {
  it("makes an empty required value Invalid with the required message", () => {
    expect(validate(email)("")).toStrictEqual(Invalid({ value: "", errors: ["Email is required"] }));
  });

  it("leaves an empty optional value NotValidated", () => {
    expect(validate(optional)("")).toStrictEqual(NotValidated({ value: "" }));
  });

  it("makes a value Invalid with the message of the first rule it fails", () => {
    const rules = makeRules({
      rules: [
        [String.isNonEmpty, "first"],
        [(value: string) => value.length > 3, "second"],
        [(value: string) => value.length > 5, "third"],
      ],
    });

    expect(validate(rules)("abc")).toStrictEqual(Invalid({ value: "abc", errors: ["second"] }));
  });

  it("makes a value that passes every rule Valid", () => {
    expect(validate(email)("ada@example.test")).toStrictEqual(Valid({ value: "ada@example.test" }));
  });

  it("treats what isEmpty says as empty", () => {
    const rules = makeRules({ required: "Name is required", isEmpty: (value: string) => String.trim(value) === "" });

    expect(validate(rules)("  ")).toStrictEqual(Invalid({ value: "  ", errors: ["Name is required"] }));
  });

  it("passes what a Schema decodes and refuses what it does not", () => {
    const rules = makeRules({ rules: [Rule.fromSchema(Schema.FiniteFromString, "Enter a number")] });

    expect([validate(rules)("12"), validate(rules)("twelve")]).toStrictEqual([
      Valid({ value: "12" }),
      Invalid({ value: "twelve", errors: ["Enter a number"] }),
    ]);
  });
});

describe("allValid", () => {
  it("passes only Valid for a required field, and NotValidated too for an optional one", () => {
    expect([
      allValid([[Valid({ value: "a@b.c" }), email]]),
      allValid([[NotValidated({ value: "" }), email]]),
      allValid([[NotValidated({ value: "" }), optional]]),
      allValid([[Validating({ value: "MT" }), optional]]),
      allValid([[Invalid({ value: "x", errors: ["Choose a country"] }), optional]]),
      allValid([
        [Valid({ value: "a@b.c" }), email],
        [NotValidated({ value: "" }), email],
      ]),
    ]).toStrictEqual([true, false, true, false, false, false]);
  });
});

describe("isInvalid and match", () => {
  it("tell the states apart, and only Invalid carries its errors", () => {
    const fields = [
      NotValidated({ value: "n" }),
      Validating({ value: "v" }),
      Valid({ value: "ok" }),
      Invalid({ value: "bad", errors: ["wrong"] }),
    ];

    expect(Array.map(fields, isInvalid)).toStrictEqual([false, false, false, true]);
    expect(
      Array.map(fields, (field) =>
        match(field, {
          onNotValidated: (value) => `not validated ${value}`,
          onValidating: (value) => `validating ${value}`,
          onValid: (value) => `valid ${value}`,
          onInvalid: ({ value, errors }) => `invalid ${value}: ${Array.join(errors, ", ")}`,
        }),
      ),
    ).toStrictEqual(["not validated n", "validating v", "valid ok", "invalid bad: wrong"]);
  });
});

// Transitional: holds this module to foldkit/fieldValidation's results while Foldkit is installed; it goes with Foldkit.
describe("the same results as foldkit/fieldValidation", () => {
  const inputs = [
    "",
    " ",
    "owner",
    "owner@example.test",
    "Ada@Example.test",
    "a@b.c",
    "a@b",
    "@b.c",
    "a@.c",
    "a@b.",
    "a b@c.d",
    "a@b c.d",
    "a@@b.c",
    "a@b@c.d",
    "a@b.c.d",
    "a\t@b.c",
    "a@b.c\n",
    "ünï@cödé.tëst",
    "😀@😀.😀",
    "\uD800@b.c",
    "MT",
    "IT",
    "mt",
    "12",
    "twelve",
  ];

  const ruleSets = [
    [
      makeRules({ required: "Email is required", rules: [Rule.email("Enter a valid email address")] }),
      FoldkitField.makeRules({
        required: "Email is required",
        rules: [FoldkitField.Rule.email("Enter a valid email address")],
      }),
    ],
    [
      makeRules({ rules: [Rule.oneOf(["MT", "IT"], "Choose a country")] }),
      FoldkitField.makeRules({ rules: [FoldkitField.Rule.oneOf(["MT", "IT"], "Choose a country")] }),
    ],
    [
      makeRules({
        required: "Required",
        isEmpty: (value: string) => String.trim(value) === "",
        rules: [Rule.fromSchema(Schema.FiniteFromString, "Enter a number")],
      }),
      FoldkitField.makeRules({
        required: "Required",
        isEmpty: (value: string) => String.trim(value) === "",
        rules: [FoldkitField.Rule.fromSchema(Schema.FiniteFromString, "Enter a number")],
      }),
    ],
  ] as const;

  it.each(Array.map(ruleSets, (rules, index) => [index, ...rules] as const))(
    "rule set %i validates every input as Foldkit does, and gates a submit as Foldkit does",
    (_, rules, foldkitRules) => {
      const ours = Array.map(inputs, (input) => {
        const field = validate(rules)(input);

        return [field, allValid([[field, rules]])] as const;
      });

      const theirs = Array.map(inputs, (input) => {
        const field = FoldkitField.validate(foldkitRules)(input);

        return [field, FoldkitField.allValid([[field, foldkitRules]])] as const;
      });

      expect(ours).toStrictEqual(theirs);
    },
  );
});
