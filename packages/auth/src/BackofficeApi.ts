import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";

import {
  BackofficeForbidden,
  BackofficeIdentity,
  BackofficeUnauthorized,
  BackofficeUnavailable,
  EmployeeAccount,
  EmployeeAlreadyExists,
  EmployeeCreationUnavailable,
  EmployeeEmail,
  EmployeeInputInvalid,
  EmployeeName,
} from "./BackofficeRpcs.ts";

const admissionErrors = [BackofficeUnauthorized, BackofficeForbidden, BackofficeUnavailable];

/**
 * The backoffice website's endpoints on BackofficeGateway. Both credentials travel as the request's `cookie` and
 * `Cf-Access-Jwt-Assertion` headers, never in a body. A body that does not decode, or names any field beside `name`
 * and `email`, is an empty 400.
 */
class Backoffice extends HttpApiGroup.make("backoffice")
  .add(HttpApiEndpoint.get("me", "/api/backoffice/me", { success: BackofficeIdentity, error: admissionErrors }))
  .add(
    HttpApiEndpoint.post("createEmployee", "/api/backoffice/employees", {
      payload: Schema.Struct({ name: EmployeeName, email: EmployeeEmail }),
      success: EmployeeAccount.pipe(HttpApiSchema.status(201)),
      error: [...admissionErrors, EmployeeAlreadyExists, EmployeeInputInvalid, EmployeeCreationUnavailable],
    }),
  ) {}

export class BackofficeApi extends HttpApi.make("BackofficeApi")
  .add(Backoffice)
  .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" }) {}
