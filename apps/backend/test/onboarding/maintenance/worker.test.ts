import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { CLIENT_MAINTENANCE_PATH } from "@pourover/onboarding/ClientMaintenanceApi.api";
import { CLIENT_MAINTENANCE_DELETION_PATH } from "@pourover/onboarding/ClientMaintenanceDeletionApi.api";
import { CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH } from "@pourover/onboarding/ClientMaintenanceDeletionPreview";
import { CLIENT_MAINTENANCE_REAPPLY_PATH } from "@pourover/onboarding/ClientMaintenanceReapply";

import { ingressFetch } from "../../../src/onboarding/maintenance/worker.ts";
import { withLogLines } from "../../support/withLogLines.ts";

type ServiceBinding = { readonly fetch: (request: Request) => Promise<Response> };

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const keyCanary = "INGRESSKEYCANARY-0123456789abcdef0123456789abcdef";

const bodyCanary = "INGRESSBODYCANARY";

const line = `{"_tag":"Request","id":"1","tag":"ResolveAccountResolution","payload":{"input":{"userId":"${bodyCanary}"}},"headers":[]}\n`;

const resolution = () =>
  new Request(`https://maintenance.example.com${CLIENT_MAINTENANCE_PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${keyCanary}`, "content-type": "application/x-ndjson" },
    body: line,
  });

const send = (request: Request, env: Record<string, ServiceBinding>) =>
  ingressFetch.pipe(
    Effect.map((response) => HttpServerResponse.toWeb(response)),
    Effect.flatMap((answer) =>
      Effect.map(
        Effect.promise(() => answer.text()),
        (body) => ({ status: answer.status, body }),
      ),
    ),
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
    Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
  );

it.effect(
  "answers 503 with no detail and logs only the error tag when the Onboarding binding rejects or is missing",
  () =>
    Effect.gen(function* () {
      const rejecting = {
        Onboarding: { fetch: () => Promise.reject(new Error(`connection lost; key=${keyCanary}`)) },
      };

      const { result, lines } = yield* withLogLines(
        Effect.all([send(resolution(), rejecting), send(resolution(), {})], { concurrency: 1 }),
      );

      expect({ answers: result, lines }).toStrictEqual({
        answers: [
          { status: 503, body: "" },
          { status: 503, body: "" },
        ],
        lines: [
          'level=WARN message="Client maintenance forward failed" binding=Onboarding error=ForwardRejected',
          'level=INFO message="Client maintenance ingress answered" status=503',
          'level=WARN message="Client maintenance forward failed" binding=Onboarding error=NoSuchElementError',
          'level=INFO message="Client maintenance ingress answered" status=503',
        ],
      });
    }),
);

it.effect("hands a Defect frame back byte for byte with its status, and logs none of it", () =>
  Effect.gen(function* () {
    const defectFrame = `{"_tag":"Defect","defect":"Error: ${bodyCanary} ${keyCanary}"}\n`;
    const received: globalThis.Array<string> = [];

    const onboarding = {
      Onboarding: {
        fetch: (request: Request) =>
          request.text().then((text) => {
            received.push(text);

            return new Response(defectFrame, { status: 200, headers: { "content-type": "application/x-ndjson" } });
          }),
      },
    };

    const { result, lines } = yield* withLogLines(send(resolution(), onboarding));

    expect({ answer: result, received, lines }).toStrictEqual({
      answer: { status: 200, body: defectFrame },
      received: [line],
      lines: ['level=INFO message="Client maintenance ingress answered" status=200'],
    });
  }),
);

it.effect("forwards a JSON reapply to the same path, and refuses one that is not JSON", () =>
  Effect.gen(function* () {
    const body = yield* encodeJson({ target: bodyCanary }).pipe(Effect.orDie);
    const received: globalThis.Array<{ readonly path: string; readonly body: string }> = [];

    const onboarding = {
      Onboarding: {
        fetch: (request: Request) =>
          request.text().then((text) => {
            received.push({ path: new URL(request.url).pathname, body: text });

            return new Response('{"reapplied":[]}', { status: 200, headers: { "content-type": "application/json" } });
          }),
      },
    };

    const reapply = (contentType: string) =>
      new Request(`https://maintenance.example.com${CLIENT_MAINTENANCE_REAPPLY_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${keyCanary}`, "content-type": contentType },
        body,
      });

    const json = yield* send(reapply("application/json"), onboarding);
    const ndjson = yield* send(reapply("application/x-ndjson"), onboarding);

    expect({ json, ndjson, received }).toStrictEqual({
      json: { status: 200, body: '{"reapplied":[]}' },
      ndjson: { status: 415, body: "" },
      received: [{ path: "/maintenance/client-account-resolution/reapply", body }],
    });
  }),
);

it.effect("forwards an NDJSON deletion to its own path, with or without the client's slash, and refuses JSON", () =>
  Effect.gen(function* () {
    const deletionLine = `{"_tag":"Request","id":"1","tag":"DeleteClientAccount","payload":{"input":{"userId":"${bodyCanary}"}},"headers":[]}\n`;
    const received: globalThis.Array<{ readonly path: string; readonly body: string }> = [];

    const onboarding = {
      Onboarding: {
        fetch: (request: Request) =>
          request.text().then((text) => {
            received.push({ path: new URL(request.url).pathname, body: text });

            return new Response("frame\n", { status: 200, headers: { "content-type": "application/x-ndjson" } });
          }),
      },
    };

    const deletion = (path: string, contentType: string) =>
      new Request(`https://maintenance.example.com${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${keyCanary}`, "content-type": contentType },
        body: deletionLine,
      });

    const bare = yield* send(deletion(CLIENT_MAINTENANCE_DELETION_PATH, "application/x-ndjson"), onboarding);
    const slashed = yield* send(deletion(`${CLIENT_MAINTENANCE_DELETION_PATH}/`, "application/x-ndjson"), onboarding);
    const json = yield* send(deletion(CLIENT_MAINTENANCE_DELETION_PATH, "application/json"), onboarding);

    const subPath = yield* send(
      deletion(`${CLIENT_MAINTENANCE_DELETION_PATH}/all`, "application/x-ndjson"),
      onboarding,
    );

    expect({ bare, slashed, json, subPath, received }).toStrictEqual({
      bare: { status: 200, body: "frame\n" },
      slashed: { status: 200, body: "frame\n" },
      json: { status: 415, body: "" },
      subPath: { status: 404, body: "" },
      received: [
        { path: "/maintenance/client-account-deletion", body: deletionLine },
        { path: "/maintenance/client-account-deletion/", body: deletionLine },
      ],
    });
  }),
);

it.effect("forwards a JSON deletion preview to its own path, and refuses NDJSON and a slash", () =>
  Effect.gen(function* () {
    const body = `{"target":{"_tag":"Email","email":"${bodyCanary}"}}`;
    const received: globalThis.Array<{ readonly path: string; readonly body: string }> = [];

    const onboarding = {
      Onboarding: {
        fetch: (request: Request) =>
          request.text().then((text) => {
            received.push({ path: new URL(request.url).pathname, body: text });

            return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
          }),
      },
    };

    const preview = (path: string, contentType: string) =>
      new Request(`https://maintenance.example.com${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${keyCanary}`, "content-type": contentType },
        body,
      });

    const json = yield* send(preview(CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH, "application/json"), onboarding);
    const ndjson = yield* send(preview(CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH, "application/x-ndjson"), onboarding);

    const slashed = yield* send(
      preview(`${CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH}/`, "application/json"),
      onboarding,
    );

    expect({ json, ndjson, slashed, received }).toStrictEqual({
      json: { status: 200, body: "{}" },
      ndjson: { status: 415, body: "" },
      slashed: { status: 404, body: "" },
      received: [{ path: "/maintenance/client-account-deletion/preview", body }],
    });
  }),
);
