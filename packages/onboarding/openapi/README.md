# Generated OpenAPI documents

Each JSON file here describes one onboarding Api in the shape Domain's HTTP
projection would serve it. No server serves these paths. Clients reach each Api
on its own single path. A command or a one-off read is an Effect RPC `POST`,
which the RPC server answers with HTTP 200 and its outcome, error included, in
the body. A live read (`watch`, `events`) is a WebSocket upgrade on the same
path: it answers 101 and sends its error as a frame. So no error here is ever
sent with the status this file gives it. Statuses sent before a request reaches
the RPC server are outside these documents. These are the Onboarding Worker's
request bounds (400, 413, 415), a refused upgrade (400, 501), the gateway's
empty 426 and 503, and the maintenance receiver's and its ingress's own answers,
such as 401, 403, 404 and 503.

`pnpm openapi` writes the files from the Onboarding model
(`tools/openapi/src/main.ts`). `tools/openapi/test/OnboardingOpenApi.test.ts`
fails when a file differs from the model, so do not edit them by hand. Change a
block's schema or description, then run `pnpm openapi`.
