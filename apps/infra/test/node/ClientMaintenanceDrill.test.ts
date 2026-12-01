import * as Array from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Socket from "effect/socket/Socket";
import type * as SocketServer from "effect/socket/SocketServer";
import * as String from "effect/String";

import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { describe, expect, it } from "@effect/vitest";

import {
  type NoAnswer,
  canaryHits,
  classifyAnswer,
  decodeHttpResponse,
  edgeDependentSpellings,
  edgeInvariantSpellings,
  exchangeOver,
  requestText,
  siblingWorkersDevOrigin,
} from "../ClientMaintenanceDrill.ts";

const path = "/maintenance/client-account-resolution";

const inspectPath = `${path}/inspect`;

describe("classifyAnswer", () => {
  it("names each ingress and receiver answer the local suite measured, and nothing else", () => {
    const answers = {
      decision: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"decision":{"_tag":"Abandoned"}}}}\n',
      },
      notApplied: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"MaintenanceNotApplicable"}}]}}\n',
      },
      otherFailure: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"MaintenanceTargetMissing"}}]}}\n',
      },
      defect: { status: 200, text: '{"_tag":"Defect","defect":"Invalid request id: true"}\n' },
      unauthorized: { status: 401, text: '{"_tag":"MaintenanceUnauthorized"}' },
      writersOff: { status: 403, text: '{"_tag":"MaintenanceDisabled"}' },
      unavailable: { status: 503, text: '{"_tag":"MaintenanceUnavailable"}' },
      notFound: { status: 404, text: "" },
      tooLarge: { status: 413, text: "" },
      wrongType: { status: 415, text: "" },
      edgeNotFound: { status: 404, text: "error code: 1042" },
      edgeBadRequest: { status: 400, text: "<html>Bad Request</html>" },
    };

    expect(Record.map(answers, classifyAnswer)).toStrictEqual({
      decision: "decision",
      notApplied: "not-applied",
      otherFailure: "other",
      defect: "other",
      unauthorized: "refused-at-admission",
      writersOff: "refused-writers-off",
      unavailable: "other",
      notFound: "refused-before-hop",
      tooLarge: "refused-before-hop",
      wrongType: "refused-before-hop",
      edgeNotFound: "other",
      edgeBadRequest: "other",
    });
  });
});

describe("spellings", () => {
  it("send each near spelling as its own bytes, which a URL parser would partly rewrite to the canonical path", () => {
    const dependent = edgeDependentSpellings(path);

    const canonicalAfterParsing = Record.map(
      dependent,
      ({ target }) => new URL(target, "https://ingress.example").pathname === path,
    );

    expect(Record.map(dependent, ({ target, upgrade }) => [target, upgrade])).toStrictEqual({
      trailingEmptySegment: [`${path}//`, false],
      leadingEmptySegment: [`/${path}`, false],
      innerEmptySegment: ["/maintenance//client-account-resolution", false],
      encodedSlash: ["/maintenance%2Fclient-account-resolution", false],
      lowercaseEncodedSlash: [`${path}%2f`, false],
      encodedLetter: ["/%6Daintenance/client-account-resolution", false],
      encodedDot: ["/maintenance/%2e/client-account-resolution", false],
      dotSegment: ["/maintenance/./client-account-resolution", false],
      dotDotSegment: ["/maintenance/x/../client-account-resolution", false],
      backslash: ["/maintenance\\client-account-resolution", false],
      upgrade: [path, true],
    });

    expect(canonicalAfterParsing).toStrictEqual({
      trailingEmptySegment: false,
      leadingEmptySegment: false,
      innerEmptySegment: false,
      encodedSlash: false,
      lowercaseEncodedSlash: false,
      encodedLetter: false,
      encodedDot: true,
      dotSegment: true,
      dotDotSegment: true,
      backslash: true,
      upgrade: true,
    });
  });

  it("vary one property of the canonical request at a time for the edge-invariant set", () => {
    const invariant = edgeInvariantSpellings(path, inspectPath);

    expect(
      Record.map(invariant, ({ target, method, contentType, oversized }) =>
        Array.join([target, method, contentType, `${oversized}`], " "),
      ),
    ).toStrictEqual({
      query: `${path}?x=1 POST application/x-ndjson false`,
      subPath: `${path}/retry POST application/x-ndjson false`,
      upperCase: "/Maintenance/client-account-resolution POST application/x-ndjson false",
      inspectSlash: `${inspectPath}/ POST application/json false`,
      publicClient: "/api/onboarding/client POST application/x-ndjson false",
      root: "/ POST application/x-ndjson false",
      get: `${path} GET application/x-ndjson false`,
      put: `${path} PUT application/x-ndjson false`,
      oversized: `${path} POST application/x-ndjson true`,
      jsonMaintenance: `${path} POST application/json false`,
      ndjsonInspect: `${inspectPath} POST application/x-ndjson false`,
    });
  });
});

describe("requestText", () => {
  it("writes the target unparsed, counts the body in bytes, pads only an oversized body past 2048 bytes and sends a GET without a body", () => {
    const { backslash, upgrade } = edgeDependentSpellings(path);
    const { oversized, get } = edgeInvariantSpellings(path, inspectPath);
    const headers = { authorization: "Bearer k" };

    expect(requestText(get, "ingress.example", "x", {})).toBe(
      Array.join(
        [
          "GET /maintenance/client-account-resolution HTTP/1.1",
          "host: ingress.example",
          "content-type: application/x-ndjson",
          "connection: close",
          "",
          "",
        ],
        "\r\n",
      ),
    );

    expect(requestText(backslash, "ingress.example", "é\n", headers)).toBe(
      Array.join(
        [
          "POST /maintenance\\client-account-resolution HTTP/1.1",
          "host: ingress.example",
          "content-type: application/x-ndjson",
          "content-length: 3",
          "connection: close",
          "authorization: Bearer k",
          "",
          "é\n",
        ],
        "\r\n",
      ),
    );

    expect(String.split(requestText(upgrade, "ingress.example", "", {}), "\r\n").slice(4, 6)).toStrictEqual([
      "connection: close",
      "upgrade: websocket",
    ]);

    expect(String.split(requestText(oversized, "ingress.example", "x", {}), "\r\n")[3]).toBe("content-length: 2049");
  });
});

describe("decodeHttpResponse", () => {
  it("reads the status and a plain body", () => {
    expect(
      decodeHttpResponse('HTTP/1.1 401 Unauthorized\r\ncontent-length: 34\r\n\r\n{"_tag":"MaintenanceUnauthorized"}'),
    ).toStrictEqual({ status: 401, text: '{"_tag":"MaintenanceUnauthorized"}' });
  });

  it("joins a chunked body and drops its framing", () => {
    expect(
      decodeHttpResponse(
        'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\n{"_tag"\r\n7;x=1\r\n:"Exit"\r\n1\r\n}\r\n0\r\n\r\n',
      ),
    ).toStrictEqual({ status: 200, text: '{"_tag":"Exit"}' });
  });

  it("keeps a body whose chunk framing does not parse, and an empty body", () => {
    expect(
      decodeHttpResponse("HTTP/1.1 502 Bad Gateway\r\ntransfer-encoding: chunked\r\n\r\nnot-a-size\r\n"),
    ).toStrictEqual({ status: 502, text: "not-a-size\r\n" });

    expect(decodeHttpResponse("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n")).toStrictEqual({
      status: 404,
      text: "",
    });
  });
});

describe("siblingWorkersDevOrigin", () => {
  it("swaps the script label and keeps the account subdomain", () => {
    expect(
      siblingWorkersDevOrigin("https://drill-ingress-abc.example-account.workers.dev", "drill-onboarding-def"),
    ).toBe("https://drill-onboarding-def.example-account.workers.dev");
  });
});

describe("canaryHits", () => {
  const canaries = { key: "KEY-CANARY", profile: "PROFILE-CANARY", email: "e@example.invalid" };

  it("names every canary a text holds, as the positive control does", () => {
    expect(canaryHits(canaries, ["x PROFILE-CANARY y", "<e@example.invalid>"])).toStrictEqual(["profile", "email"]);
  });

  it("does not join a canary split across texts, and finds nothing in clean texts", () => {
    expect(canaryHits(canaries, ["KEY-CANA", "RY", "clean"])).toStrictEqual([]);
    expect(canaryHits(canaries, [])).toStrictEqual([]);
  });
});

describe("exchangeOver", () => {
  const request = "POST / HTTP/1.1\r\nhost: loopback\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";

  const serveWith = (reply: (writer: Socket.Writer) => Effect.Effect<void, Socket.SocketError>) =>
    Effect.fnUntraced(function* (socket: Socket.Socket) {
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;

      yield* reader.pull;
      yield* reply(writer);
    }, Effect.scoped);

  const withPeer = Effect.fnUntraced(function* (
    reply: (writer: Socket.Writer) => Effect.Effect<void, Socket.SocketError>,
  ) {
    const server = yield* NodeSocketServer.make({ host: "127.0.0.1", port: 0 });

    yield* Effect.forkScoped(server.run(serveWith(reply)));

    const port = Predicate.isTagged(server.address, "InetAddressV4") ? server.address.port : 0;
    const client = yield* NodeSocket.makeNet({ host: "127.0.0.1", port });

    return yield* exchangeOver(client, request);
  }, Effect.scoped);

  type ExchangeFailure = Socket.SocketError | NoAnswer | Cause.TimeoutError | SocketServer.SocketServerError;

  const failureOf = <A, R>(exchange: Effect.Effect<A, ExchangeFailure, R>) =>
    exchange.pipe(
      Effect.timeout("2 seconds"),
      Effect.flip,
      Effect.map((error) => [error._tag, Predicate.isTagged(error, "SocketError") ? error.reason._tag : null]),
    );

  it.live("returns the answer a peer sends before it closes normally", () =>
    Effect.gen(function* () {
      const answer = yield* withPeer((writer) =>
        writer
          .write('HTTP/1.1 401 Unauthorized\r\ncontent-length: 34\r\n\r\n{"_tag":"MaintenanceUnauthorized"}')
          .pipe(Effect.andThen(writer.write(new Socket.CloseEvent(1000)))),
      );

      expect(answer).toStrictEqual({ status: 401, text: '{"_tag":"MaintenanceUnauthorized"}' });
    }),
  );

  it.live("fails with NoAnswer when the peer closes without a status line", () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(withPeer((writer) => writer.write(new Socket.CloseEvent(1000))));

      expect(failure).toStrictEqual(["NoAnswer", null]);
    }),
  );

  it.live("fails with the read error when the peer resets the connection mid-answer", () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(
        withPeer((writer) =>
          writer
            .write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\npartial")
            .pipe(
              Effect.andThen(Effect.serviceOption(NodeSocket.NetSocket)),
              Effect.map(Option.map((connection) => connection.resetAndDestroy())),
            ),
        ),
      );

      expect(failure).toStrictEqual(["SocketError", "SocketReadError"]);
    }),
  );

  it.live("fails at once with the open error when nothing listens on the port", () =>
    Effect.gen(function* () {
      const client = yield* NodeSocket.makeNet({ host: "127.0.0.1", port: 1 });
      const failure = yield* failureOf(exchangeOver(client, request));

      expect(failure).toStrictEqual(["SocketError", "SocketOpenError"]);
    }),
  );
});
