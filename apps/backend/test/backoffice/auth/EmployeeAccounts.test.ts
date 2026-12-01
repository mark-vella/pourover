import { APIError } from "better-auth/api";
import { DrizzleQueryError } from "drizzle-orm";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { DatabaseError } from "pg";

import { BetterAuthApiError } from "@alchemy.run/better-auth";
import { assert, describe, it } from "@effect/vitest";

import type { AccessAssertionService } from "../../../src/access/AccessAssertion.ts";
import type { BackofficeAccess } from "../../../src/access/BackofficeAccess.ts";
import { serveAuthRpcs } from "../../../src/auth/Session.ts";
import { admitBackofficeOwner } from "../../../src/backoffice/auth/BackofficeAdmission.ts";
import { type EmployeeAuth, createEmployeeAccount } from "../../../src/backoffice/auth/EmployeeAccounts.ts";
import { withLogLines } from "../../support/withLogLines.ts";

const access: BackofficeAccess = {
  ownerEmail: "owner@example.test",
  application: { issuer: "https://pourover-test.cloudflareaccess.com", audience: String.repeat(64)("a") },
};

const ownerCookie = "better-auth.session_token=owner-sentinel.sig";

// The test clock starts at the epoch, so this session is current.
const ownerSession = {
  user: { id: "user_owner", email: "owner@example.test", emailVerified: true, role: "superadmin", banned: false },
  session: { expiresAt: DateTime.toDate(DateTime.makeUnsafe(3_600_000)), impersonatedBy: null },
};

const signedOwner: AccessAssertionService = {
  verify: () => Effect.succeed({ subject: "access-owner", email: "owner@example.test" }),
};

const createdRow = {
  id: "user_employee",
  name: "Ada Lovelace",
  email: "ada@example.test",
  role: "client",
  emailVerified: false,
  status: "created",
  banned: false,
  createdAt: DateTime.toDate(DateTime.makeUnsafe(0)),
};

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

type CreateInput = Parameters<EmployeeAuth<never>["api"]["createUser"]>[0];

type Payload = Readonly<Record<string, string | boolean | { readonly role: string }>>;

type Fixture = {
  readonly sessions?: ReadonlyArray<object | null>;
  readonly createUser?: (input: CreateInput) => Effect.Effect<unknown, BetterAuthApiError>;
  readonly existing?: object | null;
  readonly findUserByEmail?: () => Promise<object | null>;
  readonly sessionFailure?: BetterAuthApiError;
};

const call = Effect.fnUntraced(function* (fixture: Fixture, payloads: ReadonlyArray<Payload>) {
  const initialSessions = fixture.sessions ?? [ownerSession];
  const sessions = [...initialSessions];
  const creates: globalThis.Array<{ readonly body: object; readonly cookie: string | null }> = [];
  const observed = { assertionReads: 0, sessionReads: 0, creates, lookups: 0 };

  const auth: EmployeeAuth<never> = {
    api: {
      createUser: (input) =>
        Effect.suspend(() => {
          observed.creates.push({ body: input.body, cookie: input.headers.get("cookie") });

          return fixture.createUser === undefined ? Effect.succeed({ user: createdRow }) : fixture.createUser(input);
        }),
    },
    auth: Effect.succeed({
      $context: Promise.resolve({
        internalAdapter: {
          findUserByEmail: () => {
            observed.lookups += 1;

            return fixture.findUserByEmail === undefined
              ? Promise.resolve(fixture.existing ?? null)
              : fixture.findUserByEmail();
          },
        },
      }),
    }),
  };

  const getSession = () =>
    Effect.suspend(() => {
      observed.sessionReads += 1;

      return fixture.sessionFailure === undefined
        ? Effect.succeed(sessions.length > 1 ? sessions.shift() : sessions[0])
        : Effect.fail(fixture.sessionFailure);
    });

  const handler = yield* serveAuthRpcs(
    {
      api: { getSession: () => Effect.die("CreateEmployeeAccount reads the full session") },
      auth: Effect.die("CreateEmployeeAccount never opens the account-write instance"),
    },
    Option.none(),
    {
      getIdentity: () => Effect.die("this test creates accounts only"),
      createEmployeeAccount: (request) =>
        createEmployeeAccount(
          auth,
          (operation, credentials) =>
            admitBackofficeOwner(
              {
                verify: (input) =>
                  Effect.suspend(() => {
                    observed.assertionReads += 1;

                    return signedOwner.verify(input);
                  }),
              },
              Option.some(access),
              getSession,
              operation,
              credentials,
            ),
          request,
        ),
    },
  );

  const { result, lines } = yield* withLogLines(
    Effect.forEach(
      payloads,
      (payload, index) =>
        handler({
          // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- this message is built by hand on purpose: a binding holder needs no typed client to send it.
          _tag: "Request",
          id: `${index + 1}`,
          tag: "CreateEmployeeAccount",
          headers: [],
          payload,
        }).pipe(Effect.flatMap((answer) => encodeJson(answer).pipe(Effect.orDie))),
      { concurrency: 1 },
    ),
  );

  return { answers: result, lines, ...observed };
});

const credentials = { accessAssertion: "synthetic-assertion", cookie: ownerCookie };

const request = { ...credentials, name: "Ada Lovelace", email: "  Ada@Example.TEST " };

const failure = (id: string, error: string) =>
  `[{"_tag":"Exit","requestId":"${id}","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":${error}}]}}]`;

const created =
  '[{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"userId":"user_employee","name":"Ada Lovelace","email":"ada@example.test","role":"client","emailVerified":false,"status":"created"}}}]';

const defect = '[{"_tag":"Defect","defect":{"name":"EmployeeCreationDefect","message":""}}]';

const taken = () =>
  Effect.fail(apiError(400, "BAD_REQUEST", { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", message: "exists" }));

describe("CreateEmployeeAccount over the native transport", () => {
  it.effect("admits the owner, then sends Better Auth only the name, normalized email and owner cookie", () =>
    Effect.gen(function* () {
      const outcome = yield* call({}, [request]);

      assert.deepStrictEqual(
        { answers: outcome.answers, sessionReads: outcome.sessionReads, creates: outcome.creates },
        {
          answers: [created],
          sessionReads: 1,
          creates: [{ body: { name: "Ada Lovelace", email: "ada@example.test" }, cookie: ownerCookie }],
        },
      );
    }),
  );

  it.effect("refuses a hand-built payload carrying any privilege field before admission or creation", () =>
    Effect.gen(function* () {
      const extras = [
        { role: "superadmin" },
        { status: "onboarded" },
        { password: "correct horse battery staple" },
        { data: { role: "superadmin" } },
        { emailVerified: true },
        { banned: false },
        { userId: "user_owner" },
      ];

      const outcome = yield* call(
        {},
        Array.map(extras, (extra) => ({ ...request, ...extra })),
      );

      const actual = {
        defects: Array.map(outcome.answers, (answer) => String.includes('"_tag":"Die"')(answer)),
        sessionReads: outcome.sessionReads,
        creates: outcome.creates.length,
      };

      assert.deepStrictEqual(actual, { defects: Array.map(extras, () => true), sessionReads: 0, creates: 0 });
    }),
  );

  it.effect("refuses an invalid name or email before admission or creation", () =>
    Effect.gen(function* () {
      const outcome = yield* call({}, [
        { ...request, name: "" },
        { ...request, name: " Ada" },
        { ...request, name: String.repeat(65)("x") },
        { ...request, email: "not-an-address" },
        { ...credentials, name: "Ada" },
      ]);

      const actual = {
        defects: Array.map(outcome.answers, (answer) => String.includes('"_tag":"Die"')(answer)),
        sessionReads: outcome.sessionReads,
        creates: outcome.creates.length,
      };

      assert.deepStrictEqual(actual, { defects: [true, true, true, true, true], sessionReads: 0, creates: 0 });
    }),
  );

  it.effect("bounds the normalized employee email before admission or creation", () =>
    Effect.gen(function* () {
      const atLimit = `${String.repeat(241)("a")}@example.test`;

      const accepted = yield* call({ createUser: ({ body }) => Effect.succeed({ user: { ...createdRow, ...body } }) }, [
        { ...request, email: `  ${String.toUpperCase(atLimit)}  ` },
      ]);

      assert.deepStrictEqual(
        {
          answers: accepted.answers,
          assertionReads: accepted.assertionReads,
          sessionReads: accepted.sessionReads,
          creates: accepted.creates,
        },
        {
          answers: [String.replace('"email":"ada@example.test"', `"email":"${atLimit}"`)(created)],
          assertionReads: 1,
          sessionReads: 1,
          creates: [{ body: { name: "Ada Lovelace", email: atLimit }, cookie: ownerCookie }],
        },
      );

      const oversized = [`${String.repeat(242)("a")}@example.test`, `${String.repeat(1000)("a")}@example.test`];

      const refused = yield* call(
        {},
        Array.map(oversized, (email) => ({ ...request, email })),
      );

      const actual = {
        defects: Array.map(refused.answers, (answer) => String.includes('"_tag":"Die"')(answer)),
        assertionReads: refused.assertionReads,
        sessionReads: refused.sessionReads,
        creates: refused.creates,
        lookups: refused.lookups,
        lines: refused.lines,
        leaked: Array.some([...refused.answers, ...refused.lines], (text) =>
          Array.some([...oversized, credentials.accessAssertion, ownerCookie, request.name], (value) =>
            String.includes(value)(text),
          ),
        ),
      };

      assert.deepStrictEqual(actual, {
        defects: [true, true],
        assertionReads: 0,
        sessionReads: 0,
        creates: [],
        lookups: 0,
        lines: [],
        leaked: false,
      });
    }),
  );

  it.effect("reads the owner's session again on every creation, so a revoked or demoted owner is refused", () =>
    Effect.gen(function* () {
      const outcome = yield* call(
        {
          sessions: [
            ownerSession,
            null,
            { ...ownerSession, user: { ...ownerSession.user, role: "client" } },
            ownerSession,
          ],
        },
        [request, request, request, request],
      );

      assert.deepStrictEqual(
        { answers: outcome.answers, sessionReads: outcome.sessionReads, creates: outcome.creates.length },
        {
          answers: [
            created,
            failure("2", '{"_tag":"BackofficeUnauthorized"}'),
            failure("3", '{"_tag":"BackofficeForbidden"}'),
            String.replace('"requestId":"1"', '"requestId":"4"')(created),
          ],
          sessionReads: 4,
          creates: 2,
        },
      );
    }),
  );

  it.effect("answers an email Better Auth already holds with the existing account's id", () =>
    Effect.gen(function* () {
      const outcome = yield* call(
        {
          createUser: () =>
            Effect.fail(
              apiError(400, "BAD_REQUEST", { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", message: "exists" }),
            ),
          existing: { user: { id: "user_public" }, accounts: [] },
        },
        [request],
      );

      assert.deepStrictEqual(
        { answers: outcome.answers, lookups: outcome.lookups },
        { answers: [failure("1", '{"_tag":"EmployeeAlreadyExists","userId":"user_public"}')], lookups: 1 },
      );
    }),
  );

  it.effect("maps Better Auth's own refusals and failures to the contract's errors", () =>
    Effect.gen(function* () {
      const answers = yield* Effect.forEach(
        [
          apiError(401, "UNAUTHORIZED", { code: "UNAUTHORIZED" }),
          apiError(403, "FORBIDDEN", { code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_USERS" }),
          apiError(400, "BAD_REQUEST", { code: "INVALID_EMAIL" }),
          apiError(400, "BAD_REQUEST", { code: "VALIDATION_ERROR" }),
          apiError(500, "INTERNAL_SERVER_ERROR", { code: "FAILED_TO_CREATE_USER" }),
        ],
        (error) =>
          call({ createUser: () => Effect.fail(error) }, [request]).pipe(Effect.map((outcome) => outcome.answers[0])),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(answers, [
        failure("1", '{"_tag":"BackofficeUnauthorized"}'),
        failure("1", '{"_tag":"BackofficeForbidden"}'),
        failure("1", '{"_tag":"EmployeeInputInvalid"}'),
        defect,
        failure("1", '{"_tag":"EmployeeCreationUnavailable"}'),
      ]);
    }),
  );

  it.effect("distinguishes wrapped programming errors from observed connection and permission failures", () =>
    Effect.gen(function* () {
      const permission = new DatabaseError("permission-sentinel", 0, "error");
      permission.code = "42501";
      const connection = Object.assign(new Error("connection-sentinel"), { code: "ECONNREFUSED" });
      const causes = [new TypeError("programming-sentinel"), connection, permission];

      const outcomes = yield* Effect.forEach(
        causes,
        (cause) =>
          call(
            {
              createUser: () => Effect.die(new DrizzleQueryError("insert into synthetic", ["ada@example.test"], cause)),
            },
            [request],
          ),
        { concurrency: 1 },
      );

      const actual = {
        answers: Array.map(outcomes, (outcome) => outcome.answers[0]),
        lookups: Array.map(outcomes, (outcome) => outcome.lookups),
        leaked: Array.some(outcomes, (outcome) =>
          Array.some([Array.join(outcome.answers, "\n"), Array.join(outcome.lines, "\n")], (text) =>
            Array.some(
              ["programming-sentinel", "connection-sentinel", "permission-sentinel", "insert into", "ada@example"],
              (sentinel) => String.includes(sentinel)(text),
            ),
          ),
        ),
      };

      assert.deepStrictEqual(actual, {
        answers: [
          '[{"_tag":"Defect","defect":{"name":"EmployeeCreationDefect","message":""}}]',
          failure("1", '{"_tag":"EmployeeCreationUnavailable"}'),
          failure("1", '{"_tag":"EmployeeCreationUnavailable"}'),
        ],
        lookups: [0, 0, 0],
        leaked: false,
      });
    }),
  );

  it.effect("keeps a programming defect a defect, without its message on the wire or in the logs", () =>
    Effect.gen(function* () {
      const outcome = yield* call({ createUser: () => Effect.die(new TypeError("defect-sentinel ada@example.test")) }, [
        request,
      ]);

      const answer = outcome.answers[0] ?? "";
      const logged = Array.join(outcome.lines, "\n");

      const actual = {
        answer,
        leaked: Array.some(
          [answer, logged],
          (text) => String.includes("defect-sentinel")(text) || String.includes("ada@example")(text),
        ),
        lookups: outcome.lookups,
        lines: Array.map(outcome.lines, (line) => String.replace(/ error=.*$/u, "")(line)),
      };

      assert.deepStrictEqual(actual, {
        answer: '[{"_tag":"Defect","defect":{"name":"EmployeeCreationDefect","message":""}}]',
        leaked: false,
        lookups: 0,
        lines: [
          'level=ERROR message="Employee account creation failed" message=<redacted> operation=CreateEmployeeAccount stage=defect',
        ],
      });
    }),
  );

  it.effect(
    "keeps a failed or corrupt duplicate lookup from becoming a duplicate or, unless it is an outage, unavailable",
    () =>
      Effect.gen(function* () {
        const refused = Object.assign(new Error("connection-sentinel"), { code: "ECONNREFUSED" });

        const lookups = [
          () => Promise.reject(new TypeError("programming-sentinel ada@example.test")),
          () => Promise.reject(new DrizzleQueryError("select synthetic", ["ada@example.test"], refused)),
          () => Promise.resolve({ user: { email: "ada@example.test" } }),
          () => Promise.resolve(null),
        ];

        const outcomes = yield* Effect.forEach(
          lookups,
          (findUserByEmail) => call({ createUser: taken, findUserByEmail }, [request]),
          { concurrency: 1 },
        );

        const actual = {
          answers: Array.map(outcomes, (outcome) => outcome.answers[0]),
          stages: Array.map(outcomes, (outcome) => Array.map(outcome.lines, (line) => /stage=(\w+)/u.exec(line)?.[1])),
          leaked: Array.some(outcomes, (outcome) =>
            Array.some([...outcome.answers, ...outcome.lines], (text) =>
              Array.some(
                ["programming-sentinel", "connection-sentinel", "select synthetic", "ada@example"],
                (sentinel) => String.includes(sentinel)(text),
              ),
            ),
          ),
        };

        assert.deepStrictEqual(actual, {
          answers: [
            defect,
            failure("1", '{"_tag":"EmployeeCreationUnavailable"}'),
            defect,
            failure("1", '{"_tag":"EmployeeCreationUnavailable"}'),
          ],
          stages: [["defect"], ["lookup"], ["defect"], ["lookup"]],
          leaked: false,
        });
      }),
  );

  it.effect("answers an admission store outage as unavailable and never reaches creation", () =>
    Effect.gen(function* () {
      const outcome = yield* call(
        { sessionFailure: apiError(500, "INTERNAL_SERVER_ERROR", { code: "FAILED_TO_GET_SESSION" }) },
        [request],
      );

      assert.deepStrictEqual(
        { answers: outcome.answers, creates: outcome.creates.length, lookups: outcome.lookups },
        { answers: [failure("1", '{"_tag":"BackofficeUnavailable"}')], creates: 0, lookups: 0 },
      );
    }),
  );

  it.effect("answers only a normalized address as the created account's email", () =>
    Effect.gen(function* () {
      const outcomes = yield* Effect.forEach(
        ["ADA@Example.test", "not-an-address"],
        (email) => call({ createUser: () => Effect.succeed({ user: { ...createdRow, email } }) }, [request]),
        { concurrency: 1 },
      );

      const answers = Array.map(outcomes, (outcome) => outcome.answers[0]);

      assert.deepStrictEqual(answers, [created, defect]);
    }),
  );
});

const apiError = (
  statusCode: 400 | 401 | 403 | 500,
  status: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "INTERNAL_SERVER_ERROR",
  body: { readonly code: string; readonly message?: string },
) => new BetterAuthApiError({ status, statusCode, body, headers: new Headers(), cause: new APIError(status, body) });
