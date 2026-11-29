import assert from "node:assert/strict";
import { test } from "node:test";
import { clientIp, withClientIp } from "./client-ip.ts";

const PROXY = "172.30.0.2";

function seen(socketIp: string | undefined, hops: number, forwardedFor?: string) {
  const request = new Request("http://api.test/v1/health", {
    headers: {
      ...(forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor }),
      "x-internal-client-ip": "8.8.8.8",
    },
  });
  return clientIp(withClientIp(request, socketIp, hops).headers);
}

test("with 0 trusted hops the socket address wins and X-Forwarded-For and the internal header are ignored", () => {
  assert.equal(seen(PROXY, 0, "203.0.113.7"), PROXY);
  assert.equal(seen("::ffff:203.0.113.99", 0), "203.0.113.99");
  assert.equal(seen(undefined, 0, "203.0.113.7"), "unknown");
});

test("with 1 trusted hop the client is the last X-Forwarded-For entry, so a spoofed first entry is ignored", () => {
  assert.equal(seen(PROXY, 1, "203.0.113.7"), "203.0.113.7");
  assert.equal(seen(PROXY, 1, "198.51.100.66, 203.0.113.7"), "203.0.113.7");
});

test("with 2 trusted hops the client is the second entry from the right", () => {
  assert.equal(seen(PROXY, 2, "198.51.100.66, 203.0.113.7, 10.40.1.2"), "203.0.113.7");
  assert.equal(seen(PROXY, 2, "spoofed, 203.0.113.7, 10.40.1.2"), "203.0.113.7");
});

test("fewer entries than trusted hops or an entry that is not an address leave the socket address", () => {
  assert.equal(seen(PROXY, 2, "203.0.113.7"), PROXY);
  assert.equal(seen(PROXY, 1, "not-an-ip"), PROXY);
  assert.equal(seen(PROXY, 1), PROXY);
});
