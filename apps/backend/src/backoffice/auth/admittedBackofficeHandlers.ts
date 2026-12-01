import * as Effect from "effect/Effect";

import { AccessAssertion } from "../../access/AccessAssertion.ts";
import { readBackofficeAccess } from "../../access/BackofficeAccess.ts";
import type { BackofficeCredentials } from "../BackofficeCredentials.ts";
import { type BackofficeOperation, type GetFullSession, admitBackofficeOwner } from "./BackofficeAdmission.ts";
import type { BackofficeHandlers } from "./BackofficeHandlers.ts";
import { type EmployeeAuth, createEmployeeAccount } from "./EmployeeAccounts.ts";

type BackofficeBetterAuth<R> = EmployeeAuth<R> & { readonly api: { readonly getSession: GetFullSession<R> } };

/**
 * The backoffice's handlers on the auth Worker, which serves them on its one native `call`. Each admits the owner
 * first, against the auth Worker's own sessions; `createEmployeeAccount` admits again before it writes.
 */
export const admittedBackofficeHandlers = Effect.fnUntraced(function* <R>(betterAuth: BackofficeBetterAuth<R>) {
  const verifier = yield* AccessAssertion;
  const backofficeAccess = yield* readBackofficeAccess;

  const admit = (operation: BackofficeOperation, credentials: BackofficeCredentials) =>
    admitBackofficeOwner(verifier, backofficeAccess, betterAuth.api.getSession, operation, credentials);

  return {
    getIdentity: (credentials) => admit("GetBackofficeIdentity", credentials),
    createEmployeeAccount: (request) => createEmployeeAccount(betterAuth, admit, request),
  } satisfies BackofficeHandlers<R>;
});
