import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

export type Answer = { readonly status: number; readonly text: string };

/**
 * Where an ingress answer came from. `decision` is the only class that records anything; `not-applied` reached
 * `decide`, so admission, the request bounds and the writer check all ran.
 */
type AnswerClass =
  | "decision"
  | "not-applied"
  | "refused-at-admission"
  | "refused-writers-off"
  | "refused-before-hop"
  | "other";

const receiverRefusals: globalThis.Record<string, AnswerClass> = {
  '401 {"_tag":"MaintenanceUnauthorized"}': "refused-at-admission",
  '403 {"_tag":"MaintenanceDisabled"}': "refused-writers-off",
  "404 ": "refused-before-hop",
  "413 ": "refused-before-hop",
  "415 ": "refused-before-hop",
};

export const classifyAnswer = ({ status, text }: Answer): AnswerClass => {
  if (status === 200 && String.startsWith('{"_tag":"Exit"')(text)) {
    if (String.includes('"exit":{"_tag":"Success"')(text)) {
      return "decision";
    }

    return String.includes('"_tag":"MaintenanceNotApplicable"')(text) ? "not-applied" : "other";
  }

  return receiverRefusals[`${status} ${text}`] ?? "other";
};

export type Spelling = {
  readonly target: string;
  readonly method: "POST" | "GET" | "PUT";
  readonly contentType: "application/x-ndjson" | "application/json";
  readonly oversized: boolean;
  readonly upgrade: boolean;
};

const post = (target: string): Spelling => ({
  target,
  method: "POST",
  contentType: "application/x-ndjson",
  oversized: false,
  upgrade: false,
});

/**
 * Spellings Cloudflare's edge forwards byte for byte, as far as its documentation describes: method, content type,
 * size, query, case and extra segments. Each keeps its local answer, so the drill asserts it as a literal.
 */
export const edgeInvariantSpellings = (path: string, inspectPath: string) =>
  ({
    query: post(`${path}?x=1`),
    subPath: post(`${path}/retry`),
    upperCase: post(String.replace("/maintenance/", "/Maintenance/")(path)),
    inspectSlash: { ...post(`${inspectPath}/`), contentType: "application/json" },
    publicClient: post("/api/onboarding/client"),
    root: post("/"),
    get: { ...post(path), method: "GET" },
    put: { ...post(path), method: "PUT" },
    oversized: { ...post(path), oversized: true },
    jsonMaintenance: { ...post(path), contentType: "application/json" },
    ndjsonInspect: post(inspectPath),
  }) satisfies globalThis.Record<string, Spelling>;

/**
 * Spellings an edge may normalise before the ingress sees them: empty segments, percent-encoding, dot segments, a
 * backslash and an `Upgrade` header. Each is sent on a raw socket, so no client rewrites it first.
 */
export const edgeDependentSpellings = (path: string) =>
  ({
    trailingEmptySegment: post(`${path}//`),
    leadingEmptySegment: post(`/${path}`),
    innerEmptySegment: post(String.replace("/maintenance/", "/maintenance//")(path)),
    encodedSlash: post(String.replace("/maintenance/", "/maintenance%2F")(path)),
    lowercaseEncodedSlash: post(`${path}%2f`),
    encodedLetter: post(String.replace("/maintenance/", "/%6Daintenance/")(path)),
    encodedDot: post(String.replace("/maintenance/", "/maintenance/%2e/")(path)),
    dotSegment: post(String.replace("/maintenance/", "/maintenance/./")(path)),
    dotDotSegment: post(String.replace("/maintenance/", "/maintenance/x/../")(path)),
    backslash: post(String.replace("/maintenance/", "/maintenance\\")(path)),
    upgrade: { ...post(path), upgrade: true },
  }) satisfies globalThis.Record<string, Spelling>;

export const requestText = (
  spelling: Spelling,
  host: string,
  body: string,
  headers: globalThis.Record<string, string>,
): string => {
  const padded = spelling.oversized ? `${body}${String.repeat(2048)(" ")}` : body;
  const sent = spelling.method === "GET" ? "" : padded;
  const length = new TextEncoder().encode(sent).length;

  const lengthLine = spelling.method === "GET" ? [] : [`content-length: ${length}`];

  const upgradeLine = spelling.upgrade ? ["upgrade: websocket"] : [];

  return Array.join(
    [
      `${spelling.method} ${spelling.target} HTTP/1.1`,
      `host: ${host}`,
      `content-type: ${spelling.contentType}`,
      ...lengthLine,
      "connection: close",
      ...upgradeLine,
      ...Array.map(Record.toEntries(headers), ([name, value]) => `${name}: ${value}`),
      "",
      sent,
    ],
    "\r\n",
  );
};

const dechunk = (body: string, parts: ReadonlyArray<string> = []): Option.Option<string> =>
  Option.flatMap(String.indexOf("\r\n")(body), (lineEnd) => {
    const size = Number.parseInt(Function.pipe(body, String.slice(0, lineEnd), String.split(";"))[0], 16);

    if (Number.isNaN(size)) {
      return Option.none();
    }

    if (size === 0) {
      return Option.some(Array.join(parts, ""));
    }

    const start = lineEnd + 2;

    return dechunk(String.slice(start + size + 2)(body), [...parts, String.slice(start, start + size)(body)]);
  });

/**
 * Reads an HTTP/1.1 answer received in full on a closed connection. A chunked body is decoded; chunk sizes count
 * characters, which equal bytes for the ASCII JSON the receiver answers.
 */
export const decodeHttpResponse = (raw: string): Answer => {
  const headEnd = String.indexOf("\r\n\r\n")(raw);
  const head = Option.match(headEnd, { onNone: () => raw, onSome: (end) => String.slice(0, end)(raw) });
  const body = Option.match(headEnd, { onNone: () => "", onSome: (end) => String.slice(end + 4)(raw) });
  const [statusLine, ...headerLines] = String.split(head, "\r\n");
  const status = Number(String.split(statusLine, " ")[1] ?? "");
  const chunked = Array.some(headerLines, (line) => /^transfer-encoding:\s*chunked\s*$/iu.test(line));

  return { status, text: chunked ? Option.getOrElse(dechunk(body), () => body) : body };
};

export class NoAnswer extends Schema.TaggedError<NoAnswer, { readonly brand: unique symbol }>()("NoAnswer", {
  received: Schema.Int,
}) {}

const isHttpStatus = (status: number) => Number.isInteger(status) && status >= 100 && status <= 599;

export const exchangeOver = Effect.fnUntraced(
  function* (socket: Socket.Socket, request: string) {
    const writer = yield* socket.writer;

    const reading = Socket.toStream(socket).pipe(
      Stream.catchReason("SocketError", "SocketCloseError", (reason, error) =>
        reason.code === 1000 ? Stream.empty : Stream.fail(error),
      ),
      Stream.decodeText(),
      Stream.mkString,
    );

    const [raw] = yield* Effect.all([reading, writer.write(request)], { concurrency: 2 });
    const answer = decodeHttpResponse(raw);

    if (!isHttpStatus(answer.status)) {
      return yield* NoAnswer.make({ received: raw.length });
    }

    return answer;
  },
  Effect.timeout("15 seconds"),
  Effect.scoped,
);

/** Every workers.dev URL on one account shares the account subdomain, so a sibling Worker's URL follows. */
export const siblingWorkersDevOrigin = (workersDevUrl: string, workerName: string) => {
  const { protocol, hostname } = new URL(workersDevUrl);
  const [, ...accountSubdomain] = String.split(hostname, ".");

  return `${protocol}//${Array.join([workerName, ...accountSubdomain], ".")}`;
};

/** The names of the canaries any text holds. Run it on a text that must hold one, as its positive control. */
export const canaryHits = (canaries: globalThis.Record<string, string>, texts: ReadonlyArray<string>) =>
  Array.map(
    Array.filter(Record.toEntries(canaries), ([, canary]) =>
      Array.some(texts, (text) => String.includes(canary)(text)),
    ),
    ([name]) => name,
  );
