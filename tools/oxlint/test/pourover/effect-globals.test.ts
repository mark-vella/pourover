import { preferEffect as rule, shadowedNativeType } from "../../pourover/effect-globals.ts";
import { ruleTester } from "../support/rule-tester.ts";

const bytes = "Effect HTTP body helpers for existing buffers, or Effect encoding/schema codecs for encoded bytes";

const advice = {
  "Array.from": "Array.fromIterable or Array.makeBy from effect/Array",
  "Array.isArray": "Array.isArray from effect/Array",
  "Array.of": "Array.make from effect/Array",
  "Object.keys": "Record.keys from effect/Record",
  "Object.values": "Record.values from effect/Record",
  "Object.entries": "Record.toEntries from effect/Record",
  "Object.fromEntries": "Record.fromEntries from effect/Record",
  "Object.hasOwn": "Record.has from effect/Record",
  BigInt: "BigInt.fromString or BigInt.fromNumber from effect/BigInt, which return an Option instead of throwing",
  Uint8Array: bytes,
  "Uint8Array.from": bytes,
  "Uint8Array.of": bytes,
} as const;

const native = (name: keyof typeof advice) => ({ messageId: "native", data: { name, replacement: advice[name] } });

ruleTester.run("prefer-effect", rule, {
  valid: [
    {
      name: "Effect modules shadow the globals",
      code: `
        import * as Array from "effect/Array";
        import * as BigInt from "effect/BigInt";
        import * as Record from "effect/Record";
        Array.isArray([]);
        Array.fromIterable(new Set([1]));
        BigInt.fromString("1");
        Record.keys({});
      `,
    },
    {
      name: "local bindings shadow the globals",
      code: `
        function f(Array, Object, globalThis) {
          Array.from([]);
          Object.keys({});
          globalThis.Array.isArray([]);
        }
      `,
    },
    {
      name: "statics without an Effect counterpart",
      code: `Object.freeze({}); Object.assign({}, {}); BigInt.asIntN(64, 1n); Array.prototype.slice; Uint8Array.BYTES_PER_ELEMENT;`,
    },
    {
      name: "Effect handles existing byte buffers and encoded bytes",
      code: `
        import * as HttpServerResponse from "effect/http/HttpServerResponse";
        import * as Schema from "effect/Schema";
        HttpServerResponse.raw(buffer);
        Schema.decodeUnknownEffect(Schema.Uint8ArrayFromHex)("00ff");
      `,
    },
    {
      name: "local byte constructors shadow the global",
      code: `
        function make(Uint8Array, globalThis) {
          return [new Uint8Array(buffer), Uint8Array.from(values), new globalThis.Uint8Array(buffer)];
        }
      `,
    },
    {
      name: "byte type positions",
      filename: "fixture.ts",
      code: `
        let bytes: Uint8Array<ArrayBuffer>;
        let other: globalThis.Uint8Array;
        type Constructor = typeof Uint8Array;
      `,
    },
    {
      name: "property names and type positions",
      filename: "fixture.ts",
      code: `
        const keys = { Object: 1, BigInt: 2 };
        keys.Object;
        sdk.Object.keys({});
        sdk.Array.from([]);
        let value: BigInt | undefined;
        type Keys = typeof Object.keys;
      `,
    },
  ],
  invalid: [
    {
      name: "Array statics",
      code: `Array.from(items); Array.isArray(value); Array.of(1, 2);`,
      errors: [native("Array.from"), native("Array.isArray"), native("Array.of")],
    },
    {
      name: "Object statics",
      code: `Object.keys(a); Object.values(a); Object.entries(a); Object.fromEntries(e); Object.hasOwn(a, "k");`,
      errors: [
        native("Object.keys"),
        native("Object.values"),
        native("Object.entries"),
        native("Object.fromEntries"),
        native("Object.hasOwn"),
      ],
    },
    {
      name: "BigInt calls and references",
      code: `BigInt(value); values.map(BigInt);`,
      errors: [native("BigInt"), native("BigInt")],
    },
    {
      name: "globalThis and computed access",
      code: `globalThis.Array.isArray(value); globalThis.BigInt(value); Object["entries"](a); globalThis["Object"].keys(a);`,
      errors: [native("Array.isArray"), native("BigInt"), native("Object.entries"), native("Object.keys")],
    },
    {
      name: "a static passed by reference",
      code: `const read = Object.keys;`,
      errors: [native("Object.keys")],
    },
    {
      name: "native byte construction and constructor references",
      code: `new Uint8Array(buffer); const Bytes = Uint8Array; Uint8Array.from(values); Uint8Array.of(1, 2);`,
      errors: [native("Uint8Array"), native("Uint8Array"), native("Uint8Array.from"), native("Uint8Array.of")],
    },
    {
      name: "globalThis and computed byte operations",
      code: `new globalThis.Uint8Array(buffer); new globalThis["Uint8Array"](buffer); Uint8Array["from"](values); globalThis.Uint8Array.of(1);`,
      errors: [native("Uint8Array"), native("Uint8Array"), native("Uint8Array.from"), native("Uint8Array.of")],
    },
  ],
});

const shadowed = (name: string) => ({ messageId: "shadowed", data: { name } });

ruleTester.run("shadowed-native-type", shadowedNativeType, {
  valid: [
    {
      name: "globalThis names the global type",
      filename: "fixture.ts",
      code: `
        import * as Array from "effect/Array";
        import * as Record from "effect/Record";
        let values: globalThis.Array<number>;
        let index: globalThis.Record<string, globalThis.Array<number>>;
      `,
    },
    {
      name: "a file without the import",
      filename: "fixture.ts",
      code: `
        import * as Arr from "effect/Array";
        let values: Array<number>;
        let index: Record<string, BigInt>;
      `,
    },
    {
      name: "a member of the module, a type query and a value",
      filename: "fixture.ts",
      code: `
        import * as Array from "effect/Array";
        import * as Record from "effect/Record";
        let values: Array.NonEmptyReadonlyArray<number>;
        let index: Record.ReadonlyRecord<string, number>;
        type Make = typeof Array.make;
        Array.make(1);
      `,
    },
    {
      name: "another module's namespace under that name",
      filename: "fixture.ts",
      code: `
        import * as Array from "./Array.ts";
        let values: Array<number>;
      `,
    },
    {
      name: "a type parameter of the same name",
      filename: "fixture.ts",
      code: `
        import * as BigInt from "effect/BigInt";
        export const id = <BigInt>(value: BigInt): BigInt => value;
        export function first<Array>(values: ReadonlyArray<Array>): Array | undefined { return values[0]; }
      `,
    },
    {
      name: "a local type alias or interface of the same name",
      filename: "fixture.ts",
      code: `
        import * as Array from "effect/Array";
        import * as Record from "effect/Record";
        export const run = () => {
          type Array<T> = ReadonlyArray<T>;
          interface Record<K extends string, V> { readonly entries: ReadonlyArray<[K, V]> }
          const values: Array<number> = [];
          const index: Record<"a", number> = { entries: [] };
          return [values, index];
        };
      `,
    },
  ],
  invalid: [
    {
      name: "Array, Record and BigInt under their Effect modules",
      filename: "fixture.ts",
      code: `
        import * as Array from "effect/Array";
        import * as BigInt from "effect/BigInt";
        import * as Record from "effect/Record";
        let index: Record<string, Array<BigInt>>;
      `,
      output: `
        import * as Array from "effect/Array";
        import * as BigInt from "effect/BigInt";
        import * as Record from "effect/Record";
        let index: globalThis.Record<string, globalThis.Array<globalThis.BigInt>>;
      `,
      errors: [shadowed("Record"), shadowed("Array"), shadowed("BigInt")],
    },
    {
      name: "in a function signature and a type alias",
      filename: "fixture.ts",
      code: `
        import * as Array from "effect/Array";
        type Entries = ReadonlyArray<Array<string>>;
        const first = (values: Array<number>): Array<number> => values;
      `,
      output: `
        import * as Array from "effect/Array";
        type Entries = ReadonlyArray<globalThis.Array<string>>;
        const first = (values: globalThis.Array<number>): globalThis.Array<number> => values;
      `,
      errors: [shadowed("Array"), shadowed("Array"), shadowed("Array")],
    },
    {
      name: "outside the scope of a same-named type parameter",
      filename: "fixture.ts",
      code: `
        import * as Array from "effect/Array";
        const first = <Array>(value: Array): Array => value;
        let values: Array<number>;
      `,
      output: `
        import * as Array from "effect/Array";
        const first = <Array>(value: Array): Array => value;
        let values: globalThis.Array<number>;
      `,
      errors: [shadowed("Array")],
    },
  ],
});
