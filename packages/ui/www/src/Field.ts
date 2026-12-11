import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

/** Tagged union of a form field's stored value and last validation outcome. */
export type Field<A> = Data.TaggedEnum<{
  NotValidated: { readonly value: A };
  Validating: { readonly value: A };
  Valid: { readonly value: A };
  Invalid: { readonly value: A; readonly errors: Array.NonEmptyReadonlyArray<string> };
}>;

interface FieldDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Field<this["A"]>;
}

const fields = Data.taggedEnum<FieldDefinition>();

/** Constructs a `NotValidated` field state before any rule has run. */
export const NotValidated = fields.NotValidated;

/** Constructs a `Validating` field state while an external check runs. */
export const Validating = fields.Validating;

/** Constructs a `Valid` field state after every rule passes. */
export const Valid = fields.Valid;

/** Constructs an `Invalid` field state carrying the failing rule messages. */
export const Invalid = fields.Invalid;

/** Builds a Schema for a `Field` whose control stores values decoded by `value`. */
export const Field = <A, I>(value: Schema.Codec<A, I>) =>
  Schema.Union([
    Schema.TaggedStruct("NotValidated", { value }),
    Schema.TaggedStruct("Validating", { value }),
    Schema.TaggedStruct("Valid", { value }),
    Schema.TaggedStruct("Invalid", { value, errors: Schema.NonEmptyArray(Schema.String) }),
  ]);

/** Pair of a value predicate and the error message shown when it returns false. */
export type Rule<A> = readonly [predicate: Predicate.Predicate<A>, message: string];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const decodesWith = <A, I>(schema: Schema.Codec<A, I>): Predicate.Predicate<I> =>
  Function.flow(Schema.decodeOption(schema), Option.isSome);

/** Built-in field validation rule constructors. */
export const Rule = {
  /** Passes an address with one `@`, a dot after it, and no whitespace. */
  email: (message: string): Rule<string> => [Function.flow(String.match(EMAIL), Option.isSome), message],
  /** Passes one of `values`, compared exactly. */
  oneOf: (values: ReadonlyArray<string>, message: string): Rule<string> => [
    (value) => Array.contains(values, value),
    message,
  ],
  /** Passes a value that `schema` decodes without running an effect. */
  fromSchema: <A, I>(schema: Schema.Codec<A, I>, message: string): Rule<I> => [decodesWith(schema), message],
};

/** Validation configuration specifying optional requiredness, ordered rules, and emptiness check for a field. */
export type Rules<A> = {
  readonly maybeRequired: Option.Option<string>;
  readonly rules: ReadonlyArray<Rule<A>>;
  readonly isEmpty: Predicate.Predicate<A>;
};

/**
 * Builds a field's validation rules, treating empty strings or arrays as empty unless `isEmpty` overrides it.
 * When `required` is set, empty values become `Invalid` and only `Valid` passes `allValid`; otherwise empty values
 * stay `NotValidated` and pass.
 */
export const makeRules = <A = string>(
  options: {
    readonly required?: string | undefined;
    readonly rules?: ReadonlyArray<Rule<A>> | undefined;
    readonly isEmpty?: Predicate.Predicate<A> | undefined;
  } = {},
): Rules<A> => ({
  maybeRequired: Option.fromNullishOr(options.required),
  rules: options.rules ?? [],
  isEmpty:
    options.isEmpty ??
    ((value) =>
      Predicate.isString(value) ? String.isEmpty(value) : Array.isArray(value) && Array.isReadonlyArrayEmpty(value)),
});

/** Validates `value` under `rules`, returning `Invalid` with the first failing rule's message. */
export const validate =
  <A>(rules: Rules<A>) =>
  (value: A): Field<A> => {
    if (rules.isEmpty(value)) {
      return Option.match(rules.maybeRequired, {
        onNone: () => fields.NotValidated({ value }),
        onSome: (message) => fields.Invalid({ value, errors: [message] }),
      });
    }

    return Option.match(
      Array.findFirst(rules.rules, ([predicate]) => !predicate(value)),
      {
        onNone: () => fields.Valid({ value }),
        onSome: ([, message]) => fields.Invalid({ value, errors: [message] }),
      },
    );
  };

const isValid =
  <A>(rules: Rules<A>) =>
  (field: Field<A>): boolean =>
    fields.$match(field, {
      NotValidated: () => Option.isNone(rules.maybeRequired),
      Validating: () => false,
      Valid: () => true,
      Invalid: () => false,
    });

/** Returns whether every paired field satisfies its rules, accepting `NotValidated` only when not required. */
export const allValid = <A>(pairs: ReadonlyArray<readonly [field: Field<A>, rules: Rules<A>]>): boolean =>
  Array.every(pairs, ([field, rules]) => Function.pipe(field, isValid(rules)));

/** Returns whether `field` is in the `Invalid` state. */
export const isInvalid: <A>(field: Field<A>) => boolean = fields.$is("Invalid");

/** Matches `field` across all four validation states, exposing `errors` only on `onInvalid`. */
export const match = <A, B, C = B, D = B, E = B>(
  field: Field<A>,
  handlers: {
    readonly onNotValidated: (value: A) => B;
    readonly onValidating: (value: A) => C;
    readonly onValid: (value: A) => D;
    readonly onInvalid: (invalid: { readonly value: A; readonly errors: Array.NonEmptyReadonlyArray<string> }) => E;
  },
) =>
  fields.$match(field, {
    NotValidated: (state) => handlers.onNotValidated(state.value),
    Validating: (state) => handlers.onValidating(state.value),
    Valid: (state) => handlers.onValid(state.value),
    Invalid: (state) => handlers.onInvalid({ value: state.value, errors: state.errors }),
  });
