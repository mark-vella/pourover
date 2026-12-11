import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { EmployeeEmail, EmployeeName } from "@pourover/auth/BackofficeRpcs";
import { Rule, allValid, makeRules, validate } from "@pourover/ui-www/Field";

import type { EmployeeForm, Login } from "./model.ts";

const isEmployeeName = Schema.is(EmployeeName);

const decodeEmployeeEmail = Schema.decodeUnknownOption(EmployeeEmail);

const loginEmailRules = makeRules({
  required: "Email is required",
  rules: [Rule.email("Enter a valid email address")],
});

const nameRules = makeRules({
  required: "Name is required",
  rules: [
    [(value: string) => String.trim(value) !== "", "Name is required"],
    [(value: string) => isEmployeeName(String.trim(value)), "Name must be at most 64 characters"],
  ],
});

const employeeEmailRules = makeRules({
  required: "Email is required",
  rules: [[(value: string) => Option.isSome(decodeEmployeeEmail(value)), "Enter a valid email address"]],
});

/** Validates a backoffice sign-in email, requiring a non-empty address with an `@` and domain. */
export const validateLoginEmail = validate(loginEmailRules);

/** Validates an employee name, requiring non-whitespace text of at most 64 code points after trimming. */
export const validateName = validate(nameRules);

/** Validates an employee email, normalizing whitespace and case and enforcing a 254-character limit. */
export const validateEmployeeEmail = validate(employeeEmailRules);

/** Checks whether the sign-in email field is `Valid` so the login form may submit. */
export const isLoginValid = (login: Login): boolean => allValid([[login.email, loginEmailRules]]);

/** Checks whether both employee name and email fields are `Valid` so account creation may submit. */
export const isEmployeeFormValid = (form: EmployeeForm): boolean =>
  allValid([
    [form.name, nameRules],
    [form.email, employeeEmailRules],
  ]);
