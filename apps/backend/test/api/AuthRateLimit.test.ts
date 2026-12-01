import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { describe, expect, it } from "@effect/vitest";

import { clientKeys } from "../../src/api/AuthRateLimit.ts";

const keysOf = (header: string | undefined) => clientKeys(Option.fromUndefinedOr(header));

describe("clientKeys", () => {
  it.each([
    ["an IPv4 address", "203.0.113.7", "203.0.113.7", undefined],
    ["an IPv6 address, by its /64 and its /48", "2001:db8:1:2::1", "2001:db8:1:2::/64", "2001:db8:1::/48"],
    ["another address of the same /64", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64", "2001:db8:1::/48"],
    ["another /64 of the same /48", "2001:db8:1:3::1", "2001:db8:1:3::/64", "2001:db8:1::/48"],
    ["an address of the next /48", "2001:db8:2:2::1", "2001:db8:2:2::/64", "2001:db8:2::/48"],
    [
      "an uncompressed address with leading zeros",
      "2001:0db8:0001:0002:0000:0000:0000:0001",
      "2001:db8:1:2::/64",
      "2001:db8:1::/48",
    ],
    ["an upper-case address", "2001:DB8:1:2::ABCD", "2001:db8:1:2::/64", "2001:db8:1::/48"],
    ["zeros compressed inside the prefix", "2001:db8::1:2:3:4", "2001:db8::/64", "2001:db8::/48"],
    ["zeros compressed across the prefix", "2001:470::2:3:4", "2001:470::/64", "2001:470::/48"],
    ["a zone id, which is dropped", "fe80::1%eth0", "fe80::/64", "fe80::/48"],
    ["another zone id on the same address", "fe80::1%2", "fe80::/64", "fe80::/48"],
    ["an IPv4-mapped IPv6 address, as its IPv4 address", "::ffff:203.0.113.7", "203.0.113.7", undefined],
    ["an IPv4-mapped IPv6 address in hex", "::ffff:cb00:7107", "203.0.113.7", undefined],
    ["a 6to4 address, by the IPv4 address it carries", "2002:cb00:7107::1", "6to4:203.0.113.7", undefined],
    ["another /64 of the same 6to4 site", "2002:cb00:7107:1::1", "6to4:203.0.113.7", undefined],
    [
      "a Teredo address, by its client's IPv4 address",
      "2001:0:4136:e378:8000:63bf:34ff:8ef8",
      "teredo:203.0.113.7",
      undefined,
    ],
    [
      "the same Teredo client through another server",
      "2001:0:c633:6401:8000:63bf:34ff:8ef8",
      "teredo:203.0.113.7",
      undefined,
    ],
    ["the loopback address", "::1", "::/64", "::/48"],
  ])("keys %s", (_case, header, client, network) => {
    expect(keysOf(header)).toStrictEqual(Result.succeed({ client, network: Option.fromUndefinedOr(network) }));
  });

  it.each([
    ["no header", undefined, "absent"],
    ["an empty header", "", "absent"],
    ["a name, not an address", "unknown", "unparseable"],
    ["an IPv4 octet past 255", "203.0.113.256", "unparseable"],
    ["an IPv4 octet with a leading zero", "203.0.113.07", "unparseable"],
    ["two compression markers", "2001::1::2", "unparseable"],
    ["a bracketed address", "[2001:db8::1]", "unparseable"],
    ["an address with a port", "203.0.113.7:443", "unparseable"],
    ["a list of addresses", "203.0.113.7, 198.51.100.1", "unparseable"],
  ])("refuses a key for %s", (_case, header, reason) => {
    expect(keysOf(header)).toStrictEqual(Result.fail(reason));
  });
});
