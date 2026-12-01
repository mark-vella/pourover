import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-reflect-get, anti-slop/no-reflect-apply, anti-slop/no-object-parameters -- the guard wraps Node's own functions, whatever arguments their callers pass, and hands those arguments on unchanged; it parses only the address it refuses. */
import Dgram from "node:dgram";
import * as DiagnosticsChannel from "node:diagnostics_channel";
import Dns from "node:dns";
import * as DnsNamespace from "node:dns";
import * as DnsPromisesNamespace from "node:dns/promises";
import * as Module from "node:module";
import * as Net from "node:net";
import * as Util from "node:util";

// Line numbers below are Node v26.12.1's lib/ sources, the version .node-version pins.

const loopback = new Net.BlockList();

loopback.addSubnet("127.0.0.0", 8, "ipv4");

loopback.addAddress("::1", "ipv6");

loopback.addSubnet("::ffff:127.0.0.0", 104, "ipv6");

const isLoopbackAddress = (address: unknown) => {
  const family = Predicate.isString(address) ? Net.isIP(address) : 0;

  return Predicate.isString(address) && family !== 0 && loopback.check(address, family === 4 ? "ipv4" : "ipv6");
};

const isLoopback = (host: unknown) => host === "localhost" || isLoopbackAddress(host);

// A lookup of an address answers with that address and asks no server (lookup, dns.js), so only a name is refused;
// a socket bound for a remote address is refused when it connects.
const isLookupAllowed = (host: unknown) => isLoopback(host) || (Predicate.isString(host) && Net.isIP(host) !== 0);

/**
 * The diagnostics channel each refusal is published on, as `{ what, host }`. undici's WebSocket drops the socket's error
 * and fires an `error` event with an empty message whatever failed (`#onSocketClose` in Node's bundled undici), so this
 * is where a WebSocket's refusal can be seen.
 */
export const refusedChannel = "@pourover/infra/refuseNetwork/refused";

const refused = DiagnosticsChannel.channel(refusedChannel);

const refusal = (what: string, address: unknown) => {
  const host = Predicate.isString(address) ? address : "a name";

  refused.publish({ what, host });

  return new Error(
    `pnpm check reaches no network: refused ${what} ${host} (apps/infra/test/support/refuseNetwork.ts). A test that needs a host other than loopback belongs under test/local or beside the deployed suites.`,
  );
};

// The host Socket#connect connects to, read as Node reads its arguments (normalizeArgs, net.js:297-329, and
// Socket.prototype.connect, :1580-1647): the [options, listener] pair net.connect hands it, an options object, a pipe
// path, or (port, host). A truthy `path` is a local socket, and a missing or empty host is localhost
// (lookupAndConnect, :1725).
const hostOf = (args: ReadonlyArray<unknown>): string | undefined => {
  const [first, second] = args;
  const target: unknown = Array.isArray(first) ? first[0] : first;

  if (Predicate.isObject(target)) {
    const host: unknown = Reflect.get(target, "host");

    if (Predicate.isTruthy(Reflect.get(target, "path"))) {
      return undefined;
    }

    return Predicate.isString(host) && host !== "" ? host : "localhost";
  }

  // A string that is not a number is a pipe path (isPipeName, net.js:220-222).
  if (Predicate.isString(target) && !(Number(target) >= 0)) {
    return undefined;
  }

  return Predicate.isString(second) && second !== "" ? second : "localhost";
};

const watched = Symbol("@pourover/infra/refuseNetwork/watched");

// A socket emits `lookup` with each address it resolved, through its own `lookup` option too, and connects only while
// it is still connecting afterwards (lookupAndConnect and lookupAndConnectMultiple, net.js:1844-1849 and :1881-1910).
// Destroying it there refuses the address before any packet leaves.
const refuseResolvedRemote = (socket: Net.Socket) => {
  if (Reflect.get(socket, watched) === true) {
    return;
  }

  Reflect.set(socket, watched, true);
  socket.prependListener("lookup", (error: unknown, address: unknown, _family: unknown, host: unknown) => {
    if (Predicate.isNullish(error) && Predicate.isString(address) && !isLoopbackAddress(address)) {
      socket.destroy(refusal("a connection to", `${Predicate.isString(host) ? host : "a name"} at ${address}`));
    }
  });
};

const backstop = Symbol("@pourover/infra/refuseNetwork/backstop");

// Node checks a socket's blockList against the address it is about to connect to, after any lookup, and fails the
// socket with ERR_IP_BLOCKED, naming the address (internalConnect and internalConnectMultiple, net.js:1436 and :1529).
// This one blocks every address but loopback, besides whatever the socket's own list blocks. It catches what the host
// check cannot read: a net.BoundSocket adopted as a TCP handle ignores `path` and connects to `host` (net.js:1628-1647).
const blockRemote = (socket: Net.Socket) => {
  const own: unknown = Reflect.get(socket, "blockList");

  if (Predicate.hasProperty(own, backstop)) {
    return;
  }

  Reflect.set(socket, "blockList", {
    [backstop]: true,
    check: (address: string, family?: Net.IPVersion) => {
      if (isLoopbackAddress(address)) {
        return own instanceof Net.BlockList && own.check(address, family);
      }

      refused.publish({ what: "a connection to", host: address });

      return true;
    },
  });
};

// The callback that ends a Node-style argument list, if there is one.
const callbackOf = (args: ReadonlyArray<unknown>) =>
  Option.getOrUndefined(Option.filter(Array.last(args), Predicate.isFunction));

// A callback-style function refused for a first argument `allowed` rejects through its callback, on the next tick,
// as a failed lookup is reported, or by a throw when it has none.
const refuseCallback = (what: string, allowed: (first: unknown) => boolean) => (original: Function) =>
  function (this: unknown, ...args: ReadonlyArray<unknown>) {
    const [first] = args;

    if (allowed(first)) {
      return Reflect.apply(original, this, args);
    }

    const error = refusal(what, first);
    const callback = callbackOf(args);

    if (callback === undefined) {
      throw error;
    }

    process.nextTick(callback, error);

    return undefined;
  };

const refusePromise = (what: string, allowed: (first: unknown) => boolean) => (original: Function) =>
  function (this: unknown, ...args: ReadonlyArray<unknown>) {
    const [first] = args;

    return allowed(first) ? Reflect.apply(original, this, args) : Promise.reject(refusal(what, first));
  };

const never = () => false;

// The resolve family and reverse ask a DNS server, never the hosts file, so they are refused for every name.
const resolvers = [
  "resolve",
  "resolve4",
  "resolve6",
  "resolveAny",
  "resolveCaa",
  "resolveCname",
  "resolveMx",
  "resolveNaptr",
  "resolveNs",
  "resolvePtr",
  "resolveSoa",
  "resolveSrv",
  "resolveTlsa",
  "resolveTxt",
  "reverse",
] as const;

// A missing or empty UDP address is 127.0.0.1 or ::1 (lookup4 and lookup6, internal/dgram.js), and a name goes
// through the replaced dns.lookup.
const isLoopbackDatagram = (address: unknown) => !Predicate.isString(address) || address === "" || isLoopback(address);

// Node checks a UDP socket's sendBlockList against each address it connects or sends to, after the socket's lookup,
// its own `lookup` option included (doConnect, connectSync and doSend, dgram.js:543, :580 and :848). The list lives on
// the socket's private state, which Node keys by a symbol it does not export, so it is found by its description.
const blockRemoteDatagram = (socket: Dgram.Socket) => {
  const key = Array.findFirst(Object.getOwnPropertySymbols(socket), (symbol) => symbol.description === "state symbol");

  const state: unknown = Option.isSome(key) ? Reflect.get(socket, key.value) : undefined;

  if (!Predicate.isObject(state)) {
    throw new Error("refuseNetwork: a UDP socket has no state to guard");
  }

  const own: unknown = Reflect.get(state, "sendBlockList");

  if (Predicate.hasProperty(own, backstop)) {
    return;
  }

  Reflect.set(state, "sendBlockList", {
    [backstop]: true,
    check: (address: string, family?: Net.IPVersion) => {
      if (isLoopbackAddress(address)) {
        return own instanceof Net.BlockList && own.check(address, family);
      }

      refused.publish({ what: "a datagram to", host: address });

      return true;
    },
  });
};

// A UDP socket reports a refused send or connect as Node reports a failed one: to its callback, or as an `error`
// event (doConnect and doSend, dgram.js:576-602 and :833-845).
const refuseDatagram = (socket: Dgram.Socket, address: unknown, args: ReadonlyArray<unknown>) => {
  const error = refusal("a datagram to", address);
  const callback = callbackOf(args);

  process.nextTick(() =>
    callback === undefined ? socket.emit("error", error) : Reflect.apply(callback, socket, [error]),
  );
};

const installed = Symbol.for("@pourover/infra/refuseNetwork/installed");

/**
 * Makes this process refuse TCP connections, UDP sends and DNS queries for a host other than loopback, for the rest of
 * its life. TCP is refused at `net.Socket#connect`, which Node's `net`, `http`, `https`, `tls`,
 * `http2` and its bundled undici (so `fetch` and `WebSocket`) all call: by the host asked for, then by each address a
 * lookup resolves it to. Worker threads, native addons and Node's internal bindings do not pass through it.
 */
export const refuseNetwork = () => {
  // A process can load this twice, as the preload and then as a Vitest setup file; the first stays.
  if (Reflect.get(globalThis, installed) === true) {
    return;
  }

  // Throws when the replacement does not take, so a target that cannot be written fails the whole set at setup.
  const replace = (target: object, name: string, make: (original: Function) => Function) => {
    const original: unknown = Reflect.get(target, name);

    if (!Predicate.isFunction(original)) {
      throw new Error(`refuseNetwork: ${name} is not a function to replace`);
    }

    const replacement = make(original);

    // Node marks some functions with symbols that change how util.promisify answers: dns.lookup and lookupService
    // carry the names of their callback's values (Node's lib/dns.js), so the promised form answers an object. Keep each
    // mark but util.promisify.custom, which would hand promisify Node's own function and so pass the guard by.
    for (const key of Array.filter(
      Reflect.ownKeys(original),
      (ownKey) => Predicate.isSymbol(ownKey) && ownKey !== Util.promisify.custom,
    )) {
      const descriptor = Reflect.getOwnPropertyDescriptor(original, key);

      if (descriptor !== undefined) {
        Reflect.defineProperty(replacement, key, descriptor);
      }
    }

    if (!Reflect.set(target, name, replacement) || Reflect.get(target, name) !== replacement) {
      throw new Error(`refuseNetwork: could not replace ${name}`);
    }
  };

  replace(
    Net.Socket.prototype,
    "connect",
    (original) =>
      function (this: Net.Socket, ...args: ReadonlyArray<unknown>) {
        const host = hostOf(args);

        // Fails the socket as a refused connection does, through its `error` event, so each client reports it as its
        // own transport failure.
        if (host !== undefined && !isLoopback(host)) {
          return this.destroy(refusal("a connection to", host));
        }

        refuseResolvedRemote(this);
        blockRemote(this);

        return Reflect.apply(original, this, args);
      },
  );

  // `Dns` is the CommonJS object, which Node's own modules call (net.js:1819, internal/dgram.js); each ESM namespace
  // holds copies, which syncBuiltinESMExports refreshes below.
  for (const [target, refuse] of [
    [Dns, refuseCallback],
    [Dns.promises, refusePromise],
  ] as const) {
    replace(target, "lookup", refuse("a lookup of", isLookupAllowed));
    replace(target, "lookupService", refuse("a service lookup of", isLoopbackAddress));

    for (const name of resolvers) {
      replace(target, name, refuse("a DNS query for", never));
    }
  }

  for (const [target, refuse] of [
    [Dns.Resolver.prototype, refuseCallback],
    [Dns.promises.Resolver.prototype, refusePromise],
  ] as const) {
    for (const name of resolvers) {
      replace(target, name, refuse("a DNS query for", never));
    }
  }

  Module.syncBuiltinESMExports();

  for (const [namespace, source] of [
    [DnsNamespace, Dns],
    [DnsPromisesNamespace, Dns.promises],
  ] as const) {
    for (const name of ["lookup", "lookupService", ...resolvers]) {
      if (Reflect.get(namespace, name) !== Reflect.get(source, name)) {
        throw new Error(`refuseNetwork: the ESM export ${name} kept Node's own function`);
      }
    }
  }

  replace(
    Dgram.Socket.prototype,
    "connect",
    (original) =>
      function (this: Dgram.Socket, ...args: ReadonlyArray<unknown>) {
        const [, address] = args;

        if (isLoopbackDatagram(address)) {
          blockRemoteDatagram(this);

          return Reflect.apply(original, this, args);
        }

        refuseDatagram(this, address, args);

        return undefined;
      },
  );

  // connectSync takes only an IP address and throws on failure, so a refusal throws too (dgram.js:514-556).
  replace(
    Dgram.Socket.prototype,
    "connectSync",
    (original) =>
      function (this: Dgram.Socket, ...args: ReadonlyArray<unknown>) {
        const [, address] = args;

        if (!isLoopbackDatagram(address)) {
          throw refusal("a datagram to", address);
        }

        blockRemoteDatagram(this);

        return Reflect.apply(original, this, args);
      },
  );

  replace(
    Dgram.Socket.prototype,
    "send",
    (original) =>
      function (this: Dgram.Socket, ...args: ReadonlyArray<unknown>) {
        // The address is fifth, after (buffer, offset, length, port), or third, after (buffer, port), as
        // Socket.prototype.send reads it (dgram.js:741-748). A connected socket names none; its peer passed connect.
        const [, , short, port, long] = args;
        const isLong = Predicate.isTruthy(long) || (Predicate.isTruthy(port) && !Predicate.isFunction(port));
        const address = isLong ? long : short;

        if (isLoopbackDatagram(address)) {
          blockRemoteDatagram(this);

          return Reflect.apply(original, this, args);
        }

        refuseDatagram(this, address, args);

        return undefined;
      },
  );

  Reflect.set(globalThis, installed, true);
};

/**
 * The `NODE_OPTIONS` entry that loads `file` before a Node process's own code. A file URL, so a path that holds a space
 * stays one option.
 */
export const preloadOption = (file: URL) => `--import=${file.href}`;
