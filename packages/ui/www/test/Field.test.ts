import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { describe, expect, it } from "vitest";

import * as Field from "../src/Field.ts";

const email = Field.makeRules({
  required: "Email is required",
  rules: [Field.Rule.email("Enter a valid email address")],
});

const optional = Field.makeRules({ rules: [Field.Rule.oneOf(["MT", "IT"], "Choose a country")] });

describe("validate", () => {
  it("makes an empty required value Invalid with the required message", () => {
    expect(Function.pipe("", Field.validate(email))).toStrictEqual(
      Field.Invalid({ value: "", errors: ["Email is required"] }),
    );
  });

  it("leaves an empty optional value NotValidated", () => {
    expect(Function.pipe("", Field.validate(optional))).toStrictEqual(Field.NotValidated({ value: "" }));
  });

  it("makes a value Invalid with the message of the first rule it fails", () => {
    const rules = Field.makeRules({
      rules: [
        [String.isNonEmpty, "first"],
        [(value: string) => value.length > 3, "second"],
        [(value: string) => value.length > 5, "third"],
      ],
    });

    expect(Function.pipe("abc", Field.validate(rules))).toStrictEqual(
      Field.Invalid({ value: "abc", errors: ["second"] }),
    );
  });

  it("makes a value that passes every rule Valid", () => {
    expect(Function.pipe("ada@example.test", Field.validate(email))).toStrictEqual(
      Field.Valid({ value: "ada@example.test" }),
    );
  });

  it("treats what isEmpty says as empty", () => {
    const rules = Field.makeRules({
      required: "Name is required",
      isEmpty: (value: string) => String.trim(value) === "",
    });

    expect(Function.pipe("  ", Field.validate(rules))).toStrictEqual(
      Field.Invalid({ value: "  ", errors: ["Name is required"] }),
    );
  });

  it("passes what a Schema decodes and refuses what it does not", () => {
    const rules = Field.makeRules({ rules: [Field.Rule.fromSchema(Schema.FiniteFromString, "Enter a number")] });

    expect([Function.pipe("12", Field.validate(rules)), Function.pipe("twelve", Field.validate(rules))]).toStrictEqual([
      Field.Valid({ value: "12" }),
      Field.Invalid({ value: "twelve", errors: ["Enter a number"] }),
    ]);
  });
});

describe("allValid", () => {
  it("passes only Valid for a required field, and NotValidated too for an optional one", () => {
    expect([
      Field.allValid([[Field.Valid({ value: "a@b.c" }), email]]),
      Field.allValid([[Field.NotValidated({ value: "" }), email]]),
      Field.allValid([[Field.NotValidated({ value: "" }), optional]]),
      Field.allValid([[Field.Validating({ value: "MT" }), optional]]),
      Field.allValid([[Field.Invalid({ value: "x", errors: ["Choose a country"] }), optional]]),
      Field.allValid([
        [Field.Valid({ value: "a@b.c" }), email],
        [Field.NotValidated({ value: "" }), email],
      ]),
    ]).toStrictEqual([true, false, true, false, false, false]);
  });
});

describe("isInvalid and match", () => {
  it("tell the states apart, and only Invalid carries its errors", () => {
    const fields = [
      Field.NotValidated({ value: "n" }),
      Field.Validating({ value: "v" }),
      Field.Valid({ value: "ok" }),
      Field.Invalid({ value: "bad", errors: ["wrong"] }),
    ];

    expect(Array.map(fields, Field.isInvalid)).toStrictEqual([false, false, false, true]);
    expect(
      Array.map(fields, (field) =>
        Field.match(field, {
          onNotValidated: (value) => `not validated ${value}`,
          onValidating: (value) => `validating ${value}`,
          onValid: (value) => `valid ${value}`,
          onInvalid: (invalid) => `invalid ${invalid.value}: ${Array.join(invalid.errors, ", ")}`,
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
      Field.makeRules({ required: "Email is required", rules: [Field.Rule.email(emailError)] }),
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
      Field.makeRules({ rules: [Field.Rule.oneOf(["MT", "IT"], countryError)] }),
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
      Field.makeRules({
        required: "Required",
        isEmpty: (value: string) => String.trim(value) === "",
        rules: [Field.Rule.fromSchema(Schema.FiniteFromString, numberError)],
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
      return Field.Valid({ value });
    }

    if (outcome === "not validated") {
      return Field.NotValidated({ value });
    }

    return Field.Invalid({ value, errors: [outcome] });
  };

  it.each(cases)(
    "validates %s, and lets a submit through only when it is Valid or NotValidated",
    (_, rules, outcomes) => {
      const results = Array.map(inputs, (input) => {
        const field = Function.pipe(input, Field.validate(rules));

        return [field, Field.allValid([[field, rules]])] as const;
      });

      const expected = Array.map(
        Array.zip(inputs, outcomes),
        ([input, outcome]) => [fieldOf(input, outcome), outcome === "valid" || outcome === "not validated"] as const,
      );

      expect(results).toStrictEqual(expected);
    },
  );
});
