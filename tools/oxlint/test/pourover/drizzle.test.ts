import { enforceDeleteWithWhere, enforceUpdateWithWhere } from "../../pourover/drizzle.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "src/repo.ts";

const effectProgram = (body: string): string => `
  import * as Effect from "effect/Effect";
  export const program = Effect.gen(function* () {
    const db = yield* Database;
    ${body}
  });
`;

ruleTester.run("enforce-delete-with-where", enforceDeleteWithWhere, {
  valid: [
    { filename: FILE, code: "const a = db.delete({}).where({});" },
    { filename: FILE, code: "delete db.something" },
    { filename: FILE, code: "dataSource\n  .delete()\n  .where(cond)" },
    { filename: FILE, code: "this.database.delete({}).where(cond)" },
    { filename: FILE, code: "const a = db.delete(t).where(cond).returning();" },
    { filename: FILE, code: "const a = db.delete(t).returning().where(cond);" },
    { filename: FILE, code: "const a = db?.delete(t).where(cond);" },
    { filename: FILE, code: "const a = db!.delete(t).where(cond);" },
    { filename: FILE, code: "const a = db.with(cte).delete(t).where(cond);" },
    { filename: FILE, code: "const a = db.delete(t).where(cond).prepare();" },
    { filename: FILE, code: effectProgram("yield* db.delete(users).where(eq(users.id, 1)).returning();") },
    {
      filename: FILE,
      code: effectProgram(
        "yield* db.transaction((tx) => Effect.gen(function* () { yield* tx.delete(users).where(cond); }));",
      ),
      options: [{ drizzleObjectName: ["db", "tx"] }],
    },
    {
      filename: FILE,
      code: 'new Map().delete("k"); cache.delete(key);',
      options: [{ drizzleObjectName: ["db", "tx"] }],
    },
    { filename: FILE, code: "const a = db.delete({}).where({});", options: [{ drizzleObjectName: "db" }] },
    {
      filename: FILE,
      code: "const a = this.database.db.delete({}).where({});",
      options: [{ drizzleObjectName: "db" }],
    },
    { filename: FILE, code: "const a = something.delete({})", options: [{ drizzleObjectName: "db" }] },
    { filename: FILE, code: "const a = database\n  .delete({})", options: [{ drizzleObjectName: "db" }] },
    { filename: FILE, code: "const a = getDatabase(arg1, arg2).delete({})", options: [{ drizzleObjectName: "db" }] },
    {
      filename: FILE,
      code: "const a = this.database.getDatabase().delete({})",
      options: [{ drizzleObjectName: "db" }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().getDatabase(arg1, arg2).delete({})",
      options: [{ drizzleObjectName: "db" }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().db.delete({})",
      options: [{ drizzleObjectName: "getDataSource" }],
    },
    {
      filename: FILE,
      code: "const a = this.database.dataSource.delete({}).where({});",
      options: [{ drizzleObjectName: ["db", "dataSource"] }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().db.delete({})",
      options: [{ drizzleObjectName: ["getDataSource"] }],
    },
    {
      name: "a stray `.where` member elsewhere does not leak state into later files or statements",
      filename: FILE,
      code: "foo.where;\nconst ok = db.delete(t).where(cond);",
    },
  ],
  invalid: [
    {
      filename: FILE,
      code: "db.delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "db" } }],
    },
    {
      filename: FILE,
      code: "this.dataSource.db.delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "this.dataSource.db" } }],
    },
    {
      filename: FILE,
      code: "const a = await db.delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "db" } }],
    },
    {
      filename: FILE,
      code: "const a = getDatabase(arg1, arg2).delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "getDatabase(...)" } }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().getDatabase(arg1, arg2).delete({})",
      errors: [
        { messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "this.getDataSource(...).getDatabase(...)" } },
      ],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().db.delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "this.getDataSource(...).db" } }],
      options: [{ drizzleObjectName: "db" }],
    },
    {
      filename: FILE,
      code: "dataSource.delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "dataSource" } }],
      options: [{ drizzleObjectName: ["db", "dataSource"] }],
    },
    {
      filename: FILE,
      code: "const a = this.dataSource.getDatabase(arg1, arg2).delete({})",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "this.dataSource.getDatabase(...)" } }],
      options: [{ drizzleObjectName: ["getDatabase", "dataSource"] }],
    },
    {
      name: "Effect: yield* without where",
      filename: FILE,
      code: effectProgram("yield* db.delete(users);"),
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "db" }, line: 5 }],
      options: [{ drizzleObjectName: ["db", "tx"] }],
    },
    {
      name: "Effect: returning() is not a where",
      filename: FILE,
      code: effectProgram("yield* db.delete(users).returning();"),
      errors: [{ messageId: "enforceDeleteWithWhere" }],
      options: [{ drizzleObjectName: ["db", "tx"] }],
    },
    {
      name: "Effect: transaction handle",
      filename: FILE,
      code: effectProgram("yield* db.transaction((tx) => Effect.gen(function* () { yield* tx.delete(users); }));"),
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "tx" } }],
      options: [{ drizzleObjectName: ["db", "tx"] }],
    },
    {
      name: "Effect: yielded service receiver",
      filename: FILE,
      code: effectProgram("yield* (yield* Database).delete(users);"),
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "(yield* Database)" } }],
      options: [{ drizzleObjectName: ["db", "tx", "Database"] }],
    },
    {
      name: "CTE receiver resolves through .with(...)",
      filename: FILE,
      code: "db.with(cte).delete(t);",
      errors: [{ messageId: "enforceDeleteWithWhere", data: { drizzleObjName: "db.with(...)" } }],
      options: [{ drizzleObjectName: ["db"] }],
    },
    {
      name: "optional chaining and non-null receivers",
      filename: FILE,
      code: "db?.delete(t);\ndb!.delete(t);",
      errors: [
        { messageId: "enforceDeleteWithWhere", line: 1 },
        { messageId: "enforceDeleteWithWhere", line: 2 },
      ],
      options: [{ drizzleObjectName: "db" }],
    },
    {
      name: "where() without a usable condition",
      filename: FILE,
      code: "db.delete(t).where();\ndb.delete(t).where(undefined);\ndb.delete(t).where(void 0);",
      errors: [
        { messageId: "enforceDeleteWithWhere", line: 1 },
        { messageId: "enforceDeleteWithWhere", line: 2 },
        { messageId: "enforceDeleteWithWhere", line: 3 },
      ],
    },
    {
      name: "Effect.tryPromise wrapper",
      filename: FILE,
      code: "Effect.tryPromise(() => db.delete(t));",
      errors: [{ messageId: "enforceDeleteWithWhere" }],
      options: [{ drizzleObjectName: "db" }],
    },
  ],
});

ruleTester.run("enforce-update-with-where", enforceUpdateWithWhere, {
  valid: [
    { filename: FILE, code: "const a = db.update({}).set().where({});" },
    { filename: FILE, code: "const a = db.update();" },
    { filename: FILE, code: "update()" },
    { filename: FILE, code: "db\n  .update()\n  .set()\n  .where(cond)" },
    { filename: FILE, code: "this\n  .dataSource\n  .update()\n  .set()\n  .where(cond)" },
    { filename: FILE, code: "db.update(t).set(v).from(other).where(cond).returning()" },
    { filename: FILE, code: effectProgram("yield* db.update(users).set({ name: 'x' }).where(eq(users.id, 1));") },
    {
      filename: FILE,
      code: "const a = this.database.db.update({}).set().where({});",
      options: [{ drizzleObjectName: "db" }],
    },
    { filename: FILE, code: "update.db.update()", options: [{ drizzleObjectName: "db" }] },
    { filename: FILE, code: "dataSource\n  .update()\n  .set()", options: [{ drizzleObjectName: "db" }] },
    {
      filename: FILE,
      code: "const a = getDatabase(arg1, arg2).update({}).set()",
      options: [{ drizzleObjectName: "db" }],
    },
    {
      filename: FILE,
      code: "const a = this.database.getDatabase().update({}).set()",
      options: [{ drizzleObjectName: "db" }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().db.update({}).set()",
      options: [{ drizzleObjectName: "getDataSource" }],
    },
    { filename: FILE, code: "update.db.something", options: [{ drizzleObjectName: ["db"] }] },
    {
      filename: FILE,
      code: "const a = this.database.getDatabase().update({}).set()",
      options: [{ drizzleObjectName: ["db", "database"] }],
    },
    { filename: FILE, code: "store.update(key).set(value);", options: [{ drizzleObjectName: ["db", "tx"] }] },
  ],
  invalid: [
    {
      filename: FILE,
      code: "db.update({}).set()",
      errors: [{ messageId: "enforceUpdateWithWhere", data: { drizzleObjName: "db" } }],
    },
    { filename: FILE, code: "this.database.db.update({}).set()", errors: [{ messageId: "enforceUpdateWithWhere" }] },
    { filename: FILE, code: "const a = await db.update({}).set()", errors: [{ messageId: "enforceUpdateWithWhere" }] },
    { filename: FILE, code: "const a = db.update({}).set", errors: [{ messageId: "enforceUpdateWithWhere" }] },
    {
      filename: FILE,
      code: "const a = database\n  .update({})\n  .set()",
      errors: [{ messageId: "enforceUpdateWithWhere" }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().getDatabase(arg1, arg2).update({}).set()",
      errors: [
        { messageId: "enforceUpdateWithWhere", data: { drizzleObjName: "this.getDataSource(...).getDatabase(...)" } },
      ],
    },
    {
      filename: FILE,
      code: "db.update({}).set({})",
      errors: [{ messageId: "enforceUpdateWithWhere" }],
      options: [{ drizzleObjectName: "db" }],
    },
    {
      filename: FILE,
      code: "const a = getDatabase(arg1, arg2).update({}).set()",
      errors: [{ messageId: "enforceUpdateWithWhere", data: { drizzleObjName: "getDatabase(...)" } }],
      options: [{ drizzleObjectName: ["getDatabase", "db"] }],
    },
    {
      filename: FILE,
      code: "const a = this.getDataSource().db.update({}).set()",
      errors: [{ messageId: "enforceUpdateWithWhere", data: { drizzleObjName: "this.getDataSource(...).db" } }],
      options: [{ drizzleObjectName: ["db"] }],
    },
    {
      name: "Effect: yield* without where, including returning()",
      filename: FILE,
      code: effectProgram("yield* db.update(users).set({ a: 1 });\nyield* db.update(users).set({ a: 1 }).returning();"),
      errors: [
        { messageId: "enforceUpdateWithWhere", line: 5 },
        { messageId: "enforceUpdateWithWhere", line: 6 },
      ],
      options: [{ drizzleObjectName: ["db", "tx"] }],
    },
    {
      name: "Effect: nested transaction handle",
      filename: FILE,
      code: effectProgram(
        "yield* db.transaction((tx) => tx.transaction((tx2) => Effect.gen(function* () { yield* tx2.update(users).set({ a: 1 }); })));",
      ),
      errors: [{ messageId: "enforceUpdateWithWhere", data: { drizzleObjName: "tx2" } }],
      options: [{ drizzleObjectName: ["db", "tx", "tx2"] }],
    },
    {
      name: "where(undefined) is not a condition",
      filename: FILE,
      code: "db.update(t).set(v).where(undefined);",
      errors: [{ messageId: "enforceUpdateWithWhere" }],
    },
  ],
});
