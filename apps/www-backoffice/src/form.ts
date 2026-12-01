import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { Rule, allValid, makeRules, validate } from "foldkit/fieldValidation";

import { EmployeeEmail, EmployeeName } from "@pourover/auth/BackofficeRpcs";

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

export const validateLoginEmail = validate(loginEmailRules);

export const validateName = validate(nameRules);

export const validateEmployeeEmail = validate(employeeEmailRules);

export const isLoginValid = (login: Login): boolean => allValid([[login.email, loginEmailRules]]);

export const isEmployeeFormValid = (form: EmployeeForm): boolean =>
  allValid([
    [form.name, nameRules],
    [form.email, employeeEmailRules],
  ]);
