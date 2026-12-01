import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as Struct from "effect/Struct";
import { Field, NotValidated } from "foldkit/fieldValidation";
import { defineTaggedUnion } from "foldkit/schema";

import { Password, redactPassword } from "../../../../domain/Password.ts";
import { ResetToken } from "../../../../domain/ResetToken.ts";

export const Mode = defineTaggedUnion({
  SignIn: {},
  SignUp: {},
  RequestReset: {},
  ChooseNewPassword: { token: ResetToken },
});

export type Mode = typeof Mode.Type;

export const AuthProblem = defineTaggedUnion({
  InvalidCredentials: {},
  EmailNotVerified: {},
  SignUpRejected: {},
  Unavailable: {},
  TooManyRequests: {},
  ResetLinkInvalid: {},
  PasswordRejected: {},
});

export const Submission = defineTaggedUnion({
  Idle: {},
  Submitting: {},
  Failed: { problem: AuthProblem },
  SentVerification: { email: Schema.String },
  SentMagicLink: { email: Schema.String },
  SentPasswordReset: { email: Schema.String },
  PasswordReset: {},
});

const Form = Schema.Struct({
  mode: Mode,
  name: Field(Schema.String),
  email: Field(Schema.String),
  password: Field(Password),
  submission: Submission,
  stopReminders: Schema.Boolean,
});

const preservedFields = ["mode", "name", "email", "submission", "stopReminders"] as const;

const PreservedForm = Form.mapFields(Struct.pick(preservedFields));

export interface ModelSchema extends Schema.decodeTo<typeof Form, typeof PreservedForm> {}

// Foldkit's dev model preservation sends `Schema.toCodecJson(Model)` to the Vite server.
export const Model: ModelSchema = PreservedForm.pipe(
  Schema.decodeTo(Form, {
    decode: SchemaGetter.transform((saved) => ({
      ...saved,
      password: NotValidated({ value: redactPassword("") }),
      submission: Submission.guards.Submitting(saved.submission) ? Submission.Idle() : saved.submission,
    })),
    encode: SchemaGetter.transform(Struct.pick(preservedFields)),
  }),
);

export type Model = typeof Model.Type;
