import * as Array from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- each case calls the Node client it names, as a test file or a library would, and reads whatever that client reports, an error or a value, to show what the guard did with it. */
import Dgram from "node:dgram";
import * as DiagnosticsChannel from "node:diagnostics_channel";
import Dns from "node:dns";
import * as DnsNamespace from "node:dns";
import * as DnsPromises from "node:dns/promises";
import * as Http from "node:http";
import * as Http2 from "node:http2";
import * as Https from "node:https";
import * as Net from "node:net";
import * as Tls from "node:tls";
import * as Util from "node:util";
import * as WorkerThreads from "node:worker_threads";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { describe, expect, it } from "@effect/vitest";
/* oxlint-enable effecttsgo/node-builtin-import */

import { preloadOption, refusedChannel } from "../support/refuseNetwork.ts";

// The ways round the guard that the round 2 review tried (reviews/G4-review-2.md, "Ways tried"), each with the outcome
// it has. Every remote address is in a documentation range (192.0.2.0/24, RFC 5737; 2001:db8::/32, RFC 3849), and
// every name is under .invalid (RFC 6761), so a case the guard missed would fail without reaching a real host. A case
// that shows a way is not refused shows it without sending a packet: the socket's own net.BlockList stops it inside
// Node (net.js:1436 at v26.12.1), so Node's message stands for "the guard let it through".
const remote = "192.0.2.1";

const remoteName = "example.invalid";

// A client that keeps its own reference to fetch, as a helper module can at load. The guard replaces no fetch, so a
// kept reference is refused like the global.
const capturedFetch = globalThis.fetch;

const refused = (what: string, host: string) => `pnpm check reaches no network: refused ${what} ${host}`;

const blockedByNode = `IP(${remote}) is blocked by net.BlockList`;

// The error's message, and its cause's, as one line: fetch rejects with "fetch failed" and the reason as its cause.
const describeError = (error: unknown): string => {
  if (!Predicate.isError(error)) {
    return globalThis.String(error);
  }

  return Predicate.isError(error.cause) ? `${error.message}: ${describeError(error.cause)}` : error.message;
};

// What a callback-style call reports first, or that it reported nothing within five seconds.
const settle = (register: (report: (outcome: unknown) => void) => void) =>
  Effect.callback<string>((resume) => {
    register((outcome) => resume(Effect.succeed(describeError(outcome))));
  }).pipe(Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed("no outcome within 5 seconds") }));

const failureOf = (promise: () => Promise<unknown>) =>
  settle((report) => {
    promise().then(() => report("succeeded"), report);
  });

// A `lookup` option that answers every name with the remote address, as a caller could to pass a harmless name.
const lookupRemote: Net.LookupFunction = (_host, options, callback) =>
  options.all === true ? callback(null, [{ address: remote, family: 4 }]) : callback(null, remote, 4);

const socketFailure = (connect: () => Net.Socket) =>
  settle((report) => {
    connect().once("error", report);
  });

const clientFailure = (request: () => Http.ClientRequest) =>
  settle((report) => {
    request().once("error", report);
  });

const datagramFailure = (send: (socket: Dgram.Socket, report: (outcome: unknown) => void) => void) =>
  settle((report) => {
    const socket = Dgram.createSocket("udp4");

    const close = (outcome: unknown) => {
      socket.close();
      report(outcome);
    };

    socket.once("error", close);
    send(socket, close);
  });

// A script that connects to the remote address through a socket whose own block list holds it, and prints the message
// it fails with: the guard's when it is on, Node's otherwise. No packet leaves either way.
const blockedConnect = `const net = require("node:net"); const list = new net.BlockList(); list.addAddress("${remote}"); new net.Socket({ blockList: list }).on("error", (error) => console.log(error.message)).connect(9, "${remote}");`;

const fetchRemote = `fetch("http://${remote}/").then(() => console.log("sent"), (error) => console.log(error.cause?.message ?? error.message));`;

const outputOf = Effect.fnUntraced(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) => handle.stdout.pipe(Stream.decodeText(), Stream.mkString)),
  );
});

const node = (script: string, options: ChildProcess.CommandOptions) =>
  outputOf(ChildProcess.make(process.execPath, ["-e", script], { stdin: "ignore", ...options }));

const services = Layer.merge(NodeServices.layer, FetchHttpClient.layer);

describe("a file pnpm check runs", () => {
  it.layer(services, { excludeTestServices: true })((test) => {
    const refusedRows = [
      ["global fetch by IP", () => failureOf(() => fetch(`https://${remote}/`)), refused("a connection to", remote)],
      [
        "fetch kept by a module at load",
        () => failureOf(() => capturedFetch(`https://${remote}/`)),
        refused("a connection to", remote),
      ],
      [
        "global fetch by name",
        () => failureOf(() => fetch(`https://${remoteName}/`)),
        refused("a connection to", remoteName),
      ],
      [
        "node:http request by name",
        () => clientFailure(() => Http.request({ host: remoteName, port: 80 }).end()),
        refused("a connection to", remoteName),
      ],
      [
        "node:https request by IP",
        () => clientFailure(() => Https.request({ host: remote, port: 443 }).end()),
        refused("a connection to", remote),
      ],
      ["http.get(url)", () => clientFailure(() => Http.get(`http://${remote}/`)), refused("a connection to", remote)],
      [
        "http.request with a lookup option",
        () => clientFailure(() => Http.request({ host: "localhost", port: 9, lookup: lookupRemote }).end()),
        refused("a connection to", `localhost at ${remote}`),
      ],
      [
        "net.connect",
        () => socketFailure(() => Net.connect({ host: remote, port: 9 })),
        refused("a connection to", remote),
      ],
      [
        "net.createConnection(port, host)",
        () => socketFailure(() => Net.createConnection(9, remote)),
        refused("a connection to", remote),
      ],
      [
        "new net.Socket().connect(port, host)",
        () => socketFailure(() => new Net.Socket().connect(9, remote)),
        refused("a connection to", remote),
      ],
      [
        "net.connect to an IPv6 address",
        () => socketFailure(() => Net.connect(9, "2001:db8::1")),
        refused("a connection to", "2001:db8::1"),
      ],
      [
        "net.connect with a lookup that maps localhost to a remote address",
        () => socketFailure(() => Net.connect({ host: "localhost", port: 9, lookup: lookupRemote })),
        refused("a connection to", `localhost at ${remote}`),
      ],
      [
        "net.connect with a lookup and no host",
        () => socketFailure(() => Net.connect({ port: 9, lookup: lookupRemote })),
        refused("a connection to", `localhost at ${remote}`),
      ],
      [
        "a TCP net.BoundSocket connected with a path beside the host",
        () =>
          socketFailure(() =>
            new Net.Socket({ handle: new Net.BoundSocket() }).connect({ path: "/nowhere", host: remote, port: 9 }),
          ),
        `IP(${remote}) is blocked by net.BlockList`,
      ],
      ["tls.connect", () => socketFailure(() => Tls.connect(443, remote)), refused("a connection to", remote)],
      [
        "http2.connect",
        () =>
          settle((report) => {
            Http2.connect(`https://${remote}`).once("error", report);
          }),
        refused("a connection to", remote),
      ],
      [
        "callback dns.lookup",
        () =>
          settle((report) => {
            Dns.lookup(remoteName, report);
          }),
        refused("a lookup of", remoteName),
      ],
      [
        "callback dns.lookup through the ESM namespace",
        () =>
          settle((report) => {
            DnsNamespace.lookup(remoteName, report);
          }),
        refused("a lookup of", remoteName),
      ],
      [
        "dns.promises.lookup",
        () => failureOf(() => Dns.promises.lookup(remoteName)),
        refused("a lookup of", remoteName),
      ],
      [
        "node:dns/promises lookup",
        () => failureOf(() => DnsPromises.lookup(remoteName)),
        refused("a lookup of", remoteName),
      ],
      [
        "util.promisify(dns.lookup)",
        () => failureOf(() => Util.promisify(Dns.lookup)(remoteName)),
        refused("a lookup of", remoteName),
      ],
      [
        "callback dns.resolve4",
        () =>
          settle((report) => {
            DnsNamespace.resolve4(remoteName, report);
          }),
        refused("a DNS query for", remoteName),
      ],
      [
        "node:dns/promises resolve4",
        () => failureOf(() => DnsPromises.resolve4(remoteName)),
        refused("a DNS query for", remoteName),
      ],
      [
        "new dns.Resolver().resolve4",
        () =>
          settle((report) => {
            new Dns.Resolver().resolve4(remoteName, report);
          }),
        refused("a DNS query for", remoteName),
      ],
      [
        "new dns/promises Resolver().resolve4",
        () => failureOf(() => new DnsPromises.Resolver().resolve4(remoteName)),
        refused("a DNS query for", remoteName),
      ],
      [
        "callback dns.reverse",
        () =>
          settle((report) => {
            DnsNamespace.reverse(remote, report);
          }),
        refused("a DNS query for", remote),
      ],
      [
        "callback dns.lookupService",
        () =>
          settle((report) => {
            DnsNamespace.lookupService(remote, 80, report);
          }),
        refused("a service lookup of", remote),
      ],
      [
        "node:dns/promises lookupService",
        () => failureOf(() => DnsPromises.lookupService(remote, 80)),
        refused("a service lookup of", remote),
      ],
      [
        "dgram send by IP",
        () => datagramFailure((socket, report) => socket.send("x", 9, remote, report)),
        refused("a datagram to", remote),
      ],
      [
        "dgram send by name",
        () => datagramFailure((socket, report) => socket.send("x", 9, remoteName, report)),
        refused("a datagram to", remoteName),
      ],
      [
        "dgram connect",
        () =>
          datagramFailure((socket, report) =>
            socket.connect(9, remote, (error?: unknown) => report(error ?? "connected")),
          ),
        refused("a datagram to", remote),
      ],
      [
        "dgram connectSync",
        () =>
          datagramFailure((socket, report) => {
            try {
              socket.connectSync(9, remote);
              report("connected");
            } catch (error) {
              report(error);
            }
          }),
        refused("a datagram to", remote),
      ],
    ] as const;

    for (const [way, attempt, expected] of refusedRows) {
      test.effect(`is refused ${way}, with the host named`, () =>
        Effect.gen(function* () {
          const outcome = yield* attempt();

          expect(outcome).toContain(expected);
        }),
      );
    }

    test.effect("is refused a WebSocket, which names the host on the refusal channel only", () =>
      Effect.gen(function* () {
        const seen: globalThis.Array<unknown> = [];
        const record = (message: unknown) => seen.push(message);

        DiagnosticsChannel.subscribe(refusedChannel, record);

        const event = yield* settle((report) => {
          new WebSocket(`ws://${remote}/`).addEventListener("error", (error) =>
            report(Predicate.hasProperty(error, "message") ? `error event: "${globalThis.String(error.message)}"` : ""),
          );
        }).pipe(Effect.ensuring(Effect.sync(() => DiagnosticsChannel.unsubscribe(refusedChannel, record))));

        expect(event).toBe('error event: ""');
        expect(seen).toContainEqual({ what: "a connection to", host: remote });
      }),
    );

    const messageOf = <A, E extends { readonly cause?: unknown }, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.flip,
        Effect.map(({ cause }) => describeError(cause)),
      );

    test.effect("is refused a request through the HttpClient Alchemy's providers use, FetchHttpClient", () =>
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const message = yield* messageOf(client.get(`https://${remote}/client/v4/accounts`));

        expect(message).toContain(refused("a connection to", remote));
      }),
    );

    for (const [name, layer] of [
      ["NodeHttpClient.layerNodeHttp", NodeHttpClient.layerNodeHttp],
      ["NodeHttpClient.layerUndici, the undici package", NodeHttpClient.layerUndici],
    ] as const) {
      test.effect(`is refused a request through Effect's ${name}`, () =>
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          const message = yield* messageOf(client.get(`http://${remote}/`));

          expect(message).toContain(refused("a connection to", remote));
          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case picks the client it tries; the test is its entry point.
        }).pipe(Effect.provide(layer)),
      );
    }

    test.effect("is refused a TCP connection through Effect's NodeSocket, and keeps loopback", () =>
      Effect.gen(function* () {
        const opened = (host: string) =>
          Effect.flatMap(NodeSocket.makeNet({ host, port: 9 }), (socket) => socket.reader).pipe(
            Effect.scoped,
            Effect.flip,
            Effect.map(({ reason }) => describeError(reason.cause)),
          );

        const outside = yield* opened(remote);
        const loopback = yield* opened("127.0.0.1");

        expect(outside).toContain(refused("a connection to", remote));
        // Nothing listens on port 9, so the connection is refused by the kernel, not by the guard.
        expect(loopback).toContain("ECONNREFUSED 127.0.0.1:9");
      }),
    );

    test.effect("keeps local sockets, loopback UDP and a lookup of localhost", () =>
      Effect.gen(function* () {
        const pipe = yield* socketFailure(() => Net.connect("/nonexistent/pourover.sock"));

        const datagram = yield* datagramFailure((socket, report) =>
          socket.send("x", 9, "127.0.0.1", (error) => report(error ?? "sent")),
        );

        const lookup = yield* settle((report) => {
          Dns.lookup("localhost", (error) => report(error ?? "resolved"));
        });

        // A lookup of an address answers with it and asks no server, so it is kept; Node's dgram looks up the
        // address it binds to this way.
        const literal = yield* settle((report) => {
          Dns.lookup(remote, (error, address) => report(error ?? address));
        });

        // Node marks dns.lookup with the names of its callback's values, so its promised form answers an object.
        const promised = yield* settle((report) => {
          Util.promisify(Dns.lookup)("localhost").then(
            (answer) => report(Predicate.hasProperty(answer, "family") ? "an object" : "not an object"),
            report,
          );
        });

        expect(pipe).toContain("ENOENT /nonexistent/pourover.sock");
        expect(datagram).toBe("sent");
        expect(lookup).toBe("resolved");
        expect(literal).toBe(remote);
        expect(promised).toBe("an object");
      }),
    );

    // A socket's own `lookup` option can answer a loopback name with a remote address. TCP is refused by the address
    // it resolved (the rows above). UDP is refused when Node checks the socket's send list, so the message is Node's,
    // naming the address, and the host goes to the refusal channel.
    test.effect("is refused a UDP send through a lookup option that maps localhost to a remote address", () =>
      Effect.gen(function* () {
        const seen: globalThis.Array<unknown> = [];
        const record = (message: unknown) => seen.push(message);

        DiagnosticsChannel.subscribe(refusedChannel, record);

        const outcome = yield* settle((report) => {
          const socket = Dgram.createSocket({
            type: "udp4",
            lookup: (host, family, callback) =>
              host === "localhost" ? callback(null, remote, 4) : Dns.lookup(host, family, callback),
          });

          socket.send("x", 9, "localhost", (error) => {
            socket.close();
            report(error ?? "sent");
          });
        }).pipe(Effect.ensuring(Effect.sync(() => DiagnosticsChannel.unsubscribe(refusedChannel, record))));

        expect(outcome).toBe(blockedByNode);
        expect(seen).toContainEqual({ what: "a datagram to", host: remote });
      }),
    );

    test.effect("starts Node processes that are refused it too, directly and through a shell", () =>
      Effect.gen(function* () {
        const direct = yield* node(fetchRemote, { extendEnv: true });

        const shell = yield* outputOf(
          ChildProcess.make("sh", ["-c", `"${process.execPath}" -e '${fetchRemote}'`], {
            stdin: "ignore",
            extendEnv: true,
          }),
        );

        expect(direct).toContain(refused("a connection to", remote));
        expect(shell).toContain(refused("a connection to", remote));
      }),
    );

    test.effect("hands the refusal on from a checkout whose path holds a space", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "pourover checkout " });
        const support = path.join(folder, "support");

        yield* fs.symlink(path.join(import.meta.dirname, "..", "support"), support);

        const url = yield* path.toFileUrl(path.join(support, "networkPreload.ts"));
        const preload = preloadOption(url);
        const output = yield* node(fetchRemote, { extendEnv: true, env: { NODE_OPTIONS: preload } });

        expect(String.includes(" ")(folder)).toBe(true);
        expect(output).toContain(refused("a connection to", remote));
      }).pipe(Effect.scoped),
    );

    // The ways the guard does not cover, each shown without a packet leaving: Node's own block list stops the
    // connection, so its message, not the guard's, shows the way is open.
    test.effect("does not reach a Worker thread", () =>
      Effect.gen(function* () {
        const message = yield* settle((report) => {
          const worker = new WorkerThreads.Worker(
            String.replace(
              "console.log(error.message)",
              'require("node:worker_threads").parentPort.postMessage(error.message)',
            )(blockedConnect),
            { eval: true },
          );

          worker.once("message", (posted) => {
            void worker.terminate();
            report(posted);
          });
        });

        expect(message).toBe(blockedByNode);
      }),
    );

    test.effect("does not reach a Node process started without the parent's environment", () =>
      Effect.gen(function* () {
        const cleaned = yield* node(blockedConnect, { extendEnv: false, env: {} });
        const emptied = yield* node(blockedConnect, { extendEnv: true, env: { NODE_OPTIONS: "" } });

        expect(cleaned).toContain(blockedByNode);
        expect(emptied).toContain(blockedByNode);
      }),
    );

    test.effect("lets a request through a proxy on loopback, which can forward it anywhere", () =>
      Effect.gen(function* () {
        // A listener on loopback stands in for the proxy: it records the first line it receives, then hangs up.
        const first = Deferred.makeUnsafe<string>();

        const listener = yield* Effect.acquireRelease(
          Effect.callback<Net.Server>((resume) => {
            const server = Net.createServer((socket) =>
              socket.once("data", (data) => {
                Deferred.doneUnsafe(
                  first,
                  Effect.succeed(Array.getUnsafe(String.split("\r\n")(globalThis.String(data)), 0)),
                );
                socket.destroy();
              }),
            );

            server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
          }),
          (server) => Effect.sync(() => server.close()),
        );

        const address = listener.address();
        const port = Predicate.isObject(address) ? globalThis.String(address.port) : "0";

        yield* node(`fetch("https://${remoteName}/").catch(() => undefined)`, {
          extendEnv: true,
          env: { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: `http://127.0.0.1:${port}`, NO_PROXY: "" },
        });

        const line = yield* Deferred.await(first).pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed("nothing reached the proxy") }),
        );

        expect(line).toBe(`CONNECT ${remoteName}:443 HTTP/1.1`);
      }).pipe(Effect.scoped),
    );
  });
});
