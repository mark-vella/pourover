import * as Effect from "effect/Effect";

import {
  type BackofficeForbidden,
  type BackofficeIdentity,
  type BackofficeUnauthorized,
  BackofficeUnavailable,
  type EmployeeAccount,
  type EmployeeAlreadyExists,
  type EmployeeCreationUnavailable,
  type EmployeeInputInvalid,
} from "@pourover/auth/BackofficeRpcs";

import type { BackofficeCredentials } from "../BackofficeCredentials.ts";
import type { EmployeeAccountRequest } from "./EmployeeAccounts.ts";

type BackofficeRefusal = BackofficeUnauthorized | BackofficeForbidden | BackofficeUnavailable;

export type BackofficeHandlers<R> = {
  readonly getIdentity: (credentials: BackofficeCredentials) => Effect.Effect<BackofficeIdentity, BackofficeRefusal, R>;
  readonly createEmployeeAccount: (
    request: EmployeeAccountRequest,
  ) => Effect.Effect<
    EmployeeAccount,
    BackofficeRefusal | EmployeeAlreadyExists | EmployeeInputInvalid | EmployeeCreationUnavailable,
    R
  >;
};

export const backofficeUnavailable: BackofficeHandlers<never> = {
  getIdentity: () => Effect.fail(BackofficeUnavailable.make({})),
  createEmployeeAccount: () => Effect.fail(BackofficeUnavailable.make({})),
};
