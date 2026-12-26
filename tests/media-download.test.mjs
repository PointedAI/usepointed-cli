import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';
import https from 'node:https';
import dns from 'node:dns';
import { downloadMediaFile, mediaBudget } from '../dist/lib/media-download.js';

const originalGet = https.get, originalLookup = dns.lookup;
const url = 'https://media.example.test/camera.mp4';
let directory, output, responses, calls;

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'pointed-cli-media-')));
  output = join(directory, 'download.mp4');
  responses = [];
  calls = [];
  https.get = (url, options, callback) => {
    calls.push({ url, options });
    const response = responses.shift();
    assert.ok(response, 'Unexpected media request');
    callback(response);
    return response;
  };
  syncBuiltinESMExports();
});
afterEach(() => {
  https.get = originalGet;
  dns.lookup = originalLookup;
  syncBuiltinESMExports();
  rmSync(directory, { recursive: true, force: true });
});

function reply(body, headers = {}, statusCode = 200) {
  responses.push(Object.assign(body, { headers, statusCode }));
}

test('streamed bytes count toward both limits, including partial files', async () => {
  const budget = { ...mediaBudget(), fileBytes: 5, remaining: 8 };
  reply(Readable.from([Buffer.from('hello')]));
  await downloadMediaFile(output, url, budget);
  assert.equal(readFileSync(output, 'utf8'), 'hello');
  const second = join(directory, 'part.mp4');
  reply(Readable.from([Buffer.from('aa'), Buffer.from('bb')]));
  await assert.rejects(downloadMediaFile(second, url, budget), /size limit/);
  assert.equal(existsSync(second), false);
  await assert.rejects(downloadMediaFile(second, url, budget), /byte limit/);
  assert.equal(calls.length, 2);
});

test('cancelling a stalled stream removes its partial file', async t => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const hanging = new PassThrough();
  reply(hanging);
  hanging.once('resume', () => controller.abort());
  await assert.rejects(downloadMediaFile(output, url, mediaBudget()), /abort/i);
  assert.equal(existsSync(output), false);
});

test('each redirect must pass validation and the socket lookup returns public destinations only', async () => {
  reply(Readable.from([]), { location: '/next' }, 302);
  reply(Readable.from([]), { location: 'https://127.0.0.1/blocked' }, 307);
  await assert.rejects(downloadMediaFile(output, url, mediaBudget()), /Untrusted/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url.pathname, '/next');
  const addresses = [
    { address: '127.0.0.1', family: 4 }, { address: '10.1.2.3', family: 4 },
    { address: '::ffff:127.0.0.1', family: 6 }, { address: 'fc00::1', family: 6 },
  ];
  dns.lookup = (_, options, callback) => {
    assert.equal(options.all, true);
    callback(null, addresses);
  };
  syncBuiltinESMExports();
  const lookup = calls[1].options.lookup;
  const resolve = all => new Promise((ok, fail) => lookup('media.example.test', { all },
    (error, answers) => error ? fail(error) : ok(answers)));
  await assert.rejects(resolve(true), /Non-public/);
  const allowed = { address: '1.1.1.1', family: 4 };
  addresses.push(allowed);
  assert.deepEqual(await resolve(true), [allowed]);
  assert.equal(await resolve(false), allowed.address);
});

test('media destinations reject credentials, plaintext, private names and alternate ports before a request', async () => {
  for (const unsafe of ['http://media.example.test/', 'https://media.local/', 'https://user:pass@example.test/', 'https://example.test:9000/']) {
    await assert.rejects(downloadMediaFile(output, unsafe, mediaBudget()), /Untrusted/);
  }
  assert.equal(calls.length, 0);
});
