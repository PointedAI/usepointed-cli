// Only the CLI test child imports this shim. Exercise the real streaming code
// against an isolated loopback fixture without a test bypass in the CLI.
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import http from "node:http";
import https from "node:https";
import timers from "node:timers/promises";

const fixture = new URL(process.env.POINTED_API_URL);
assert.equal(fixture.hostname, "127.0.0.1");
const originalDelay = timers.setTimeout;
timers.setTimeout = (ms, ...args) => originalDelay(ms === 5_000 ? 0 : ms, ...args);
https.get = (url, options, onResponse) => {
  assert.equal(url.origin, "https://media.example.test");
  assert.equal(options.headers, undefined);
  assert.equal(options.agent, false);
  assert.equal(typeof options.lookup, "function");
  assert.ok(options.signal instanceof AbortSignal);
  return http.get({ hostname: fixture.hostname, port: fixture.port, path: url.pathname + url.search,
    signal: options.signal, agent: false }, onResponse);
};
syncBuiltinESMExports();
