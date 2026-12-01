import * as Schema from "effect/Schema";

/** The request's `Authorization` is missing, malformed, not the configured capability, or past its expiry. HTTP 401. */
export class MaintenanceUnauthorized extends Schema.TaggedError<
  MaintenanceUnauthorized,
  { readonly brand: unique symbol }
>()("MaintenanceUnauthorized", {}) {}

/** The receiver does not record account resolutions. HTTP 403. */
export class MaintenanceDisabled extends Schema.TaggedError<MaintenanceDisabled, { readonly brand: unique symbol }>()(
  "MaintenanceDisabled",
  {},
) {}

/** The receiver has no usable maintenance capability configured. HTTP 503. */
export class MaintenanceUnavailable extends Schema.TaggedError<
  MaintenanceUnavailable,
  { readonly brand: unique symbol }
>()("MaintenanceUnavailable", {}) {}

/** The JSON body of a maintenance request the receiver refuses before the Api runs. Such a refusal records nothing. */
export const ClientMaintenanceRefusal = Schema.Union([
  MaintenanceUnauthorized,
  MaintenanceDisabled,
  MaintenanceUnavailable,
]);
