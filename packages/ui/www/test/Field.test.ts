import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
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

describe("validate over a table of inputs", () => {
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
    "\u00fcn\u00ef@c\u00f6d\u00e9.t\u00ebst",
    "\u{1F600}@\u{1F600}.\u{1F600}",
    "\uD800@b.c",
    "MT",
    "IT",
    "mt",
    "12",
    "twelve",
  ];

  const emailError = "Enter a valid email address";
  const countryError = "Choose a country";
  const numberError = "Enter a number";

  const cases = [
    [
      "an email",
      makeRules({ required: "Email is required", rules: [Rule.email(emailError)] }),
      [
        "Email is required",
        emailError,
        emailError,
        "valid",
        "valid",
        "valid",
        emailError,
        emailError,
        emailError,
        emailError,
        emailError,
        emailError,
        emailError,
        emailError,
        "valid",
        emailError,
        emailError,
        "valid",
        "valid",
        "valid",
        emailError,
        emailError,
        emailError,
        emailError,
        emailError,
      ],
    ],
    [
      "an optional country",
      makeRules({ rules: [Rule.oneOf(["MT", "IT"], countryError)] }),
      [
        "not validated",
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        countryError,
        "valid",
        "valid",
        countryError,
        countryError,
        countryError,
      ],
    ],
    [
      "a required number, blank when only whitespace",
      makeRules({
        required: "Required",
        isEmpty: (value: string) => String.trim(value) === "",
        rules: [Rule.fromSchema(Schema.FiniteFromString, numberError)],
      }),
      [
        "Required",
        "Required",
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        numberError,
        "valid",
        numberError,
      ],
    ],
  ] as const;

  const fieldOf = (value: string, outcome: string) => {
    if (outcome === "valid") {
      return Valid({ value });
    }

    if (outcome === "not validated") {
      return NotValidated({ value });
    }

    return Invalid({ value, errors: [outcome] });
  };

  it.each(cases)(
    "validates %s, and lets a submit through only when it is Valid or NotValidated",
    (_, rules, outcomes) => {
      const results = Array.map(inputs, (input) => {
        const field = validate(rules)(input);

        return [field, allValid([[field, rules]])] as const;
      });

      const expected = Array.map(
        Array.zip(inputs, outcomes),
        ([input, outcome]) => [fieldOf(input, outcome), outcome === "valid" || outcome === "not validated"] as const,
      );

      expect(results).toStrictEqual(expected);
    },
  );
});
