import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

/** A form field as the Model stores it: the value as typed, and what the last validation made of it. */
export type Field<A> = Data.TaggedEnum<{
  /** Before any rule has run on the value. */
  NotValidated: { readonly value: A };
  /** While a check outside the rules runs. */
  Validating: { readonly value: A };
  /** The value passed every rule. */
  Valid: { readonly value: A };
  /** The value failed a rule; `errors` holds that rule's message. */
  Invalid: { readonly value: A; readonly errors: Array.NonEmptyReadonlyArray<string> };
}>;

interface FieldDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Field<this["A"]>;
}

const fields = Data.taggedEnum<FieldDefinition>();

export const { NotValidated, Validating, Valid, Invalid } = fields;

/** The Schema of a field whose control holds a value of `value`, for a Model. */
export const Field = <A, I>(value: Schema.Codec<A, I>) =>
  Schema.Union([
    Schema.TaggedStruct("NotValidated", { value }),
    Schema.TaggedStruct("Validating", { value }),
    Schema.TaggedStruct("Valid", { value }),
    Schema.TaggedStruct("Invalid", { value, errors: Schema.NonEmptyArray(Schema.String) }),
  ]);

/** A predicate a field's value must pass, and the message shown when it fails. */
export type Rule<A> = readonly [predicate: Predicate.Predicate<A>, message: string];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const decodesWith =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (value: I): boolean =>
    Option.isSome(Schema.decodeOption(schema)(value));

export const Rule = {
  /** Passes an address with one `@`, a dot after it, and no whitespace: Foldkit's pattern, kept so no address changes verdict. */
  email: (message: string): Rule<string> => [(value) => Option.isSome(String.match(EMAIL)(value)), message],
  /** Passes one of `values`, compared exactly. */
  oneOf: (values: ReadonlyArray<string>, message: string): Rule<string> => [
    (value) => Array.contains(values, value),
    message,
  ],
  /** Passes a value that `schema` decodes without running an effect. */
  fromSchema: <A, I>(schema: Schema.Codec<A, I>, message: string): Rule<I> => [decodesWith(schema), message],
};

/** A field's rules: the message for an empty required value, the rules in order, and what counts as empty. */
export type Rules<A> = {
  readonly required: Option.Option<string>;
  readonly rules: ReadonlyArray<Rule<A>>;
  readonly isEmpty: Predicate.Predicate<A>;
};

/**
 * Builds a field's rules. With `required`, an empty value is `Invalid` with that message, and only `Valid` passes
 * `allValid`; without it, an empty value stays `NotValidated`, which passes. Empty means an empty string or array
 * unless `isEmpty` says otherwise.
 */
export const makeRules = <A = string>(
  options: {
    readonly required?: string;
    readonly rules?: ReadonlyArray<Rule<A>>;
    readonly isEmpty?: Predicate.Predicate<A>;
  } = {},
): Rules<A> => ({
  required: Option.fromNullishOr(options.required),
  rules: options.rules ?? [],
  isEmpty:
    options.isEmpty ??
    ((value) =>
      Predicate.isString(value) ? String.isEmpty(value) : Array.isArray(value) && Array.isReadonlyArrayEmpty(value)),
});

/** The field `value` makes under `rules`: the first rule it fails decides its message. */
export const validate =
  <A>(rules: Rules<A>) =>
  (value: A): Field<A> => {
    if (rules.isEmpty(value)) {
      return Option.match(rules.required, {
        onNone: () => NotValidated({ value }),
        onSome: (message) => Invalid({ value, errors: [message] }),
      });
    }

    return Option.match(
      Array.findFirst(rules.rules, ([predicate]) => !predicate(value)),
      {
        onNone: () => Valid({ value }),
        onSome: ([, message]) => Invalid({ value, errors: [message] }),
      },
    );
  };

const isValid =
  <A>(rules: Rules<A>) =>
  (field: Field<A>): boolean =>
    fields.$match(field, {
      NotValidated: () => Option.isNone(rules.required),
      Validating: () => false,
      Valid: () => true,
      Invalid: () => false,
    });

/** Whether every field is acceptable under its rules, for a form's submit gate. */
export const allValid = <A>(pairs: ReadonlyArray<readonly [field: Field<A>, rules: Rules<A>]>): boolean =>
  Array.every(pairs, ([field, rules]) => isValid(rules)(field));

/** Whether the field failed a rule, for a red border or an error message. */
export const isInvalid = <A>(field: Field<A>): boolean => fields.$is("Invalid")(field);

/** Handles every state of a field; only `Invalid` carries its errors. */
export const match = <A, B, C = B, D = B, E = B>(
  field: Field<A>,
  handlers: {
    readonly onNotValidated: (value: A) => B;
    readonly onValidating: (value: A) => C;
    readonly onValid: (value: A) => D;
    readonly onInvalid: (invalid: { readonly value: A; readonly errors: Array.NonEmptyReadonlyArray<string> }) => E;
  },
): B | C | D | E => {
  if (fields.$is("NotValidated")(field)) {
    return handlers.onNotValidated(field.value);
  }

  if (fields.$is("Validating")(field)) {
    return handlers.onValidating(field.value);
  }

  if (fields.$is("Valid")(field)) {
    return handlers.onValid(field.value);
  }

  return handlers.onInvalid({ value: field.value, errors: field.errors });
};
