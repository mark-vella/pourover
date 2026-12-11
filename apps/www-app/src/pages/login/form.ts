import * as Redacted from "effect/Redacted";

import { Rule, allValid, makeRules, validate } from "@pourover/ui-www/Field";

import { MINIMUM_PASSWORD_LENGTH, type Password } from "../../domain/Password.ts";
import { type LoginPageModel, Mode } from "./model.ts";

const nameRules = makeRules({ required: "Name is required" });

const emailRules = makeRules({
  required: "Email is required",
  rules: [Rule.email("Please enter a valid email")],
});

const isEmptyPassword = (password: Password) => Redacted.value(password) === "";

const signInPasswordRules = makeRules<Password>({
  required: "Password is required",
  isEmpty: isEmptyPassword,
});

const signUpPasswordRules = makeRules<Password>({
  required: "Password is required",
  rules: [
    [
      (password) => Redacted.value(password).length >= MINIMUM_PASSWORD_LENGTH,
      `Must be at least ${MINIMUM_PASSWORD_LENGTH} characters`,
    ],
  ],
  isEmpty: isEmptyPassword,
});

const passwordRules = (mode: Mode) =>
  Mode.match(mode, {
    SignIn: () => signInPasswordRules,
    SignUp: () => signUpPasswordRules,
    RequestReset: () => signInPasswordRules,
    ChooseNewPassword: () => signUpPasswordRules,
  });

/** Validator that checks the sign-up display name field is non-empty and returns a Field state. */
export const validateName = validate(nameRules);

/** Validator that checks an email address is non-empty and matches email syntax. */
export const validateEmail = validate(emailRules);

/** Returns a password field validator enforcing minimum length only in sign-up and reset-password modes. */
export const validatePassword = (mode: Mode) => validate(passwordRules(mode));

/** Reports whether the login page's email field currently satisfies email validation rules. */
export const isEmailValid = (model: LoginPageModel): boolean => allValid([[model.email, emailRules]]);

/** Reports whether all fields required by the active login page mode are currently valid. */
export const isFormValid = (model: LoginPageModel): boolean =>
  Mode.match(model.mode, {
    SignIn: () => allValid([[model.email, emailRules]]) && allValid([[model.password, signInPasswordRules]]),
    SignUp: () =>
      allValid([
        [model.name, nameRules],
        [model.email, emailRules],
      ]) && allValid([[model.password, signUpPasswordRules]]),
    RequestReset: () => allValid([[model.email, emailRules]]),
    ChooseNewPassword: () => allValid([[model.password, signUpPasswordRules]]),
  });
