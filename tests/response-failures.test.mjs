import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));

function bundle(id) {
  return {
    exportVersion: 1, exportedAt: '2026-10-04',
    response: { _id: id, createdAt: 0, status: 'completed', currentRound: 1, aiSummary: null, sentimentScore: null, completedAt: 1 },
    contact: { name: 'Customer', email: 'customer@example.com', title: null },
    campaign: { _id: 'campaign-1', title: 'Campaign', description: null, initialQuestion: 'Question', maxRounds: 1, status: 'completed' },
    rounds: [{ roundNumber: 1, questionText: 'Question', transcript: 'Saved transcript', transcriptionStatus: 'completed', videoStatus: 'ready' }],
    insights: { available: false },
    manifest: { totalRounds: 1, roundsWithTranscript: 1, roundsWithVideo: 1, processingWarnings: [] },
  };
}

async function fixture(t, { ids = ['response-1'], failures = {}, videos = [], participantVideo, additionalParticipantVideos, audio, videoFailure, onExport } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pointed-response-test-')));
  fs.chmodSync(home, 0o700);
  const output = path.join(home, 'exports');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bundles = ids.map(bundle), requests = [];
  const media = 'https://media.example.test/video';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push(url.pathname);
    if (url.pathname === '/video') {
      assert.equal(req.headers.authorization, undefined);
      if (videoFailure === 'oversized') { res.writeHead(200, { 'Content-Length': 2 ** 31 + 1 }); res.flushHeaders(); return; }
      if (videoFailure === 'redirect') { res.writeHead(302, { Location: 'http://127.0.0.1/hidden?token=private' }); res.end(); return; }
      if (videoFailure === 'network') { res.destroy(); return; }
      res.writeHead(videoFailure === 'http' ? 503 : 200, { 'content-type': 'video/mp4' });
      if (videoFailure === 'interrupted') {
        res.write('partial media');
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.end('video bytes');
      return;
    }
    const id = url.pathname.match(/\/responses\/([^/]+)\/export$/)?.[1];
    const attempt = requests.filter(path => path === url.pathname).length;
    const overrides = id ? onExport?.(attempt) : undefined;
    const failure = overrides?.failure ?? failures[id];
    res.writeHead(failure === 'http' ? 503 : failure === 'denied' ? 403 : 200, { 'content-type': 'application/json' });
    if (failure === 'http' || failure === 'denied') res.end(JSON.stringify({ error: `Unavailable ${id}` }));
    else if (failure === 'missing') res.end(JSON.stringify({ data: null }));
    else if (id) res.end(JSON.stringify({ data: {
      bundle: bundles.find(entry => entry.response._id === id),
      downloads: { videos: videos.map(video => ({ url: media, reason: null, ...video })),
        ...(audio ? { audio: { url: media + '?token=audio-secret', reason: null, ...audio } } : {}),
        ...(participantVideo ? { participantVideo: { url: media + '?token=private', reason: null, ...participantVideo } } : {}),
        additionalParticipantVideos: (overrides?.parts ?? additionalParticipantVideos)?.map(part => ({
          url: media + '?token=private', reason: null, ...part,
        })) },
    } }));
    else res.end(JSON.stringify({ data: { campaign: bundles[0].campaign, totalResponses: bundles.length, responses: bundles } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {
    output, requests,
    run: (singleId) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', new URL('./media-fixture.mjs', import.meta.url).href, cli, 'responses', 'download', '--campaign-id', 'campaign-1',
        ...(singleId !== undefined ? ['--response-id', singleId] : []), '--output-dir', output], {
        env: { ...process.env, HOME: home, POINTED_API_URL: base, POINTED_API_KEY: 'fixture-key', POINTED_OUTPUT_FORMAT: 'json' },
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', data => stdout += data);
      child.stderr.on('data', data => stderr += data);
      child.on('error', reject);
      child.on('close', code => resolve({ code, stdout, stderr }));
    }),
  };
}

function onlyDirectory(parent) {
  const directories = fs.readdirSync(parent).filter(name => fs.statSync(path.join(parent, name)).isDirectory());
  assert.equal(directories.length, 1);
  return path.join(parent, directories[0]);
}

function manifest(directory) {
  return JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
}

test('campaign response failures return nonzero and record all failed response IDs durably', async t => {
  const f = await fixture(t, { ids: ['response-1', 'response-2'], failures: { 'response-1': 'http', 'response-2': 'missing' } });
  const result = await f.run();
  assert.equal(result.code, 1, result.stderr);
  assert.doesNotMatch(result.stdout, /Exported/);
  assert.match(result.stderr, /Exported 0 of 2/);
  const campaignDir = onlyDirectory(f.output);
  const saved = manifest(campaignDir);
  assert.equal(saved.totalResponses, 2);
  assert.equal(saved.exportedResponses, 0);
  assert.equal(saved.failedResponses, 2);
  assert.deepEqual(saved.responses.map(response => [response.responseId, response.status]), [
    ['response-1', 'failed'], ['response-2', 'failed'],
  ]);
  assert.match(saved.responses[0].warnings[0], /Unavailable response-1/);
  assert.match(saved.responses[1].warnings[0], /Failed to load downloadable assets/);
});

test('partial campaign failures preserve successful exports and keep processing later responses', async t => {
  const f = await fixture(t, { ids: ['response-1', 'response-2', 'response-3'], failures: { 'response-2': 'http' } });
  const result = await f.run();
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /Exported 2 of 3/);
  const campaignDir = onlyDirectory(f.output), saved = manifest(campaignDir);
  assert.equal(saved.exportedResponses, 2);
  assert.equal(saved.failedResponses, 1);
  assert.deepEqual(saved.responses.map(response => response.status), ['exported', 'failed', 'exported']);
  for (const response of saved.responses.filter(response => response.status === 'exported')) {
    const directory = path.join(campaignDir, response.directory);
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'response.json'), 'utf8')).response._id, response.responseId);
    assert.match(fs.readFileSync(path.join(directory, 'round-1-transcript.txt'), 'utf8'), /Saved transcript/);
    assert.deepEqual(manifest(directory).processingWarnings, []);
  }
});

test('single response HTTP or missing-payload failures return nonzero', async t => {
  for (const failure of ['http', 'missing']) {
    const f = await fixture(t, { failures: { 'response-1': failure } });
    const result = await f.run('response-1');
    assert.equal(result.code, 1, result.stderr);
    assert.doesNotMatch(result.stdout, /Exported/);
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('ready video HTTP and network failures are saved in the final manifest and fail the command', async t => {
  for (const videoFailure of ['http', 'network']) {
    const f = await fixture(t, { videos: [{ roundNumber: 1, fileName: 'round-1.mp4', status: 'ready' }], videoFailure });
    const result = await f.run('response-1');
    assert.equal(result.code, 1, result.stderr);
    assert.doesNotMatch(result.stdout, /Exported/);
    assert.match(result.stderr, /Response export is incomplete/);
    const directory = onlyDirectory(f.output), saved = manifest(directory);
    assert.equal(saved.videoDownloads[0].status, 'failed');
    assert.match(saved.videoDownloads[0].reason, videoFailure === 'http' ? /status 503/ : /socket hang up|ECONNRESET|connection reset/i);
    assert.match(saved.processingWarnings[0], /Round 1:/);
    assert.ok(fs.existsSync(path.join(directory, 'response.json')));
    assert.ok(fs.existsSync(path.join(directory, 'round-1-transcript.txt')));
    assert.equal(fs.existsSync(path.join(directory, 'round-1.mp4')), false);
  }
});

test('campaign ready-video failures mark partial responses and preserve their local files', async t => {
  const f = await fixture(t, { videos: [{ roundNumber: 1, fileName: 'round-1.mp4', status: 'ready' }], videoFailure: 'http' });
  const result = await f.run();
  assert.equal(result.code, 1, result.stderr);
  const campaignDir = onlyDirectory(f.output), saved = manifest(campaignDir);
  assert.equal(saved.exportedResponses, 0);
  assert.equal(saved.failedResponses, 1);
  assert.equal(saved.responses[0].status, 'partial');
  assert.match(saved.responses[0].warnings[0], /status 503/);
  const directory = path.join(campaignDir, saved.responses[0].directory);
  assert.equal(manifest(directory).videoDownloads[0].status, 'failed');
  assert.ok(fs.existsSync(path.join(directory, 'response.json')));
});

test('local video write failures preserve bundle files and final manifest diagnostics', async t => {
  for (const fileName of ['response.json', 'manifest.json', '../outside.mp4']) {
    const f = await fixture(t, { videos: [{ roundNumber: 1, fileName, status: 'ready' }] });
    const result = await f.run('response-1');
    assert.equal(result.code, 1, result.stderr);
    const directory = onlyDirectory(f.output), saved = manifest(directory);
    assert.equal(saved.videoDownloads[0].status, 'failed');
    assert.equal(saved.videoDownloads[0].fileName, fileName);
    assert.equal(saved.processingWarnings.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'response.json'), 'utf8')).response._id, 'response-1');
    assert.equal(fs.existsSync(path.join(f.output, 'outside.mp4')), false);
  }
});

test('preparing and unavailable media remain nonfatal with durable warnings and downloaded results', async t => {
  for (const single of [true, false]) {
    const f = await fixture(t, { videos: [
      { roundNumber: 1, fileName: 'round-1.mp4', status: 'preparing', reason: 'Media is processing' },
      { roundNumber: 2, fileName: 'round-2.mp4', status: 'unavailable', reason: 'No recording' },
      { roundNumber: 4, fileName: 'round-4.mp4', status: 'ready' },
    ] });
    const result = await f.run(single ? 'response-1' : undefined);
    assert.equal(result.code, 0, result.stderr);
    const root = onlyDirectory(f.output), directory = single ? root : onlyDirectory(root);
    const saved = manifest(directory);
    assert.equal(saved.processingWarnings.length, 2);
    assert.deepEqual(saved.videoDownloads.map(video => video.status), ['preparing', 'unavailable', 'downloaded']);
    assert.equal(fs.readFileSync(path.join(directory, 'round-4.mp4'), 'utf8'), 'video bytes');
    assert.equal(f.requests.filter(request => request === '/video').length, 1);
    if (!single) {
      assert.equal(manifest(root).exportedResponses, 1);
      assert.equal(manifest(root).failedResponses, 0);
    }
  }
});

test('API-derived malicious response IDs cannot redirect campaign detail requests', async t => {
  const maliciousId = '../invite-1/email/send?ignored=';
  const f = await fixture(t, { ids: [maliciousId] });
  const result = await f.run();
  assert.equal(result.code, 1, result.stderr);
  assert.deepEqual(f.requests, ['/api/cli/v1/campaigns/campaign-1/export']);
  const saved = manifest(onlyDirectory(f.output));
  assert.equal(saved.responses[0].responseId, maliciousId);
  assert.equal(saved.responses[0].status, 'failed');
});

test('participant recordings are private whole-interview files with independent, URL-free outcomes', async t => {
  for (const [status, reason] of [['ready', null], ['preparing', 'Processing recording'], ['unavailable', 'Camera not saved']]) {
    const fileName = 'response-customer-1970-01-01-participant.mp4';
    const f = await fixture(t, {
      videos: [{ roundNumber: 1, fileName: 'round.mp4', status: 'preparing', reason: 'Processing round' }],
      participantVideo: { fileName, status, reason },
    });
    const result = await f.run('response-1');
    assert.equal(result.code, status === 'preparing' ? 1 : 0, result.stderr);
    if (status === 'preparing') assert.match(result.stderr, /still preparing/);
    const directory = onlyDirectory(f.output);
    const saved = manifest(directory);
    assert.equal(saved.videoDownloads[0].roundNumber, 1);
    assert.deepEqual(saved.videoDownloads[1], { kind: 'participant_video', fileName, status: status === 'ready' ? 'downloaded' : status, reason });
    assert.doesNotMatch(JSON.stringify(saved), /token=|localhost|127\.0\.0\.1/);
    const file = path.join(directory, fileName);
    assert.equal(fs.existsSync(file), status === 'ready');
    assert.equal(f.requests.filter(p => p === '/video').length, status === 'ready' ? 1 : 0);
    if (status === 'ready') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(file, 'utf8'), 'video bytes');
    } else {
      assert.ok(saved.processingWarnings.includes(`Participant video: ${reason}`));
    }
  }
});

test('a failed camera download preserves transcripts, cleans partial media, and fails the campaign manifest', async t => {
  for (const [fileName, videoFailure] of [['../outside.mp4'], ['manifest.json'], ['participant.mp4', 'interrupted']]) {
    const f = await fixture(t, { participantVideo: { fileName, status: 'ready' }, videoFailure });
    const result = await f.run();
    assert.equal(result.code, 1, result.stderr);
    const campaign = onlyDirectory(f.output), directory = onlyDirectory(campaign);
    assert.equal(manifest(campaign).responses[0].status, 'partial');
    const saved = manifest(directory);
    assert.equal(saved.videoDownloads[0].kind, 'participant_video');
    assert.equal(saved.videoDownloads[0].status, 'failed');
    assert.equal(fs.existsSync(path.join(campaign, 'outside.mp4')), false);
    assert.equal(fs.existsSync(path.join(directory, 'participant.mp4')), false);
    assert.ok(fs.existsSync(path.join(directory, 'round-1-transcript.txt')));
  }
});

test('preparation failures and missing ready URLs produce partial campaign exports', async t => {
  const f = await fixture(t, { videos: [
    { roundNumber: 1, fileName: 'first.mp4', status: 'failed', reason: 'Provider preparation failed', url: null },
    { roundNumber: 2, fileName: 'second.mp4', status: 'ready', url: null },
  ] });
  const result = await f.run();
  assert.equal(result.code, 1);
  const root = onlyDirectory(f.output);
  assert.equal(manifest(root).responses[0].status, 'partial');
  assert.deepEqual(manifest(onlyDirectory(root)).videoDownloads.map(v => v.status), ['failed', 'failed']);
});

test('downloads a private interview audio file without saving its access URL', async t => {
  const f = await fixture(t, { audio: { fileName: 'interview.mp3', status: 'ready' } });
  const result = await f.run('response-1');
  assert.equal(result.code, 0, result.stderr);
  const dir = onlyDirectory(f.output);
  assert.equal(fs.readFileSync(path.join(dir, 'interview.mp3'), 'utf8'), 'video bytes');
  assert.equal(fs.statSync(path.join(dir, 'interview.mp3')).mode & 0o777, 0o600);
  assert.deepEqual(manifest(dir).audioDownloads, [{ kind: 'interview_audio', fileName: 'interview.mp3', status: 'downloaded', reason: null }]);
  for (const name of ['response.json', 'manifest.json']) assert.doesNotMatch(fs.readFileSync(path.join(dir, name), 'utf8'), /audio-secret/);
});

const camera = { fileName: 'camera-1.mp4', status: 'ready' };
const part = { fileName: 'camera-2.mp4', status: 'preparing' };

test('polls a later participant video part through a transient error and saves both parts', async t => {
  for (const single of [true, false]) {
    const f = await fixture(t, {
      participantVideo: camera,
      onExport: attempt => attempt === 2 ? { failure: 'http' }
        : { parts: [{ ...part, status: attempt >= 3 ? 'ready' : 'preparing' }] },
    });
    const result = await f.run(single ? 'response-1' : undefined);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(f.requests.filter(p => p.endsWith('/response-1/export')).length, 3);
    assert.equal(f.requests.filter(p => p === '/video').length, 2);
    const root = onlyDirectory(f.output), dir = single ? root : onlyDirectory(root);
    assert.deepEqual(manifest(dir).videoDownloads.map(item => item.status), ['downloaded', 'downloaded']);
    for (const name of [camera.fileName, part.fileName]) {
      assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), 'video bytes');
      assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600);
    }
    assert.doesNotMatch(result.stderr + JSON.stringify(manifest(dir)), /token=private/);
  }
});

test('participant preparation times out with a partial campaign, leaving completed files intact', async t => {
  const f = await fixture(t, { participantVideo: camera, additionalParticipantVideos: [part] });
  const result = await f.run();
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /still preparing/);
  assert.equal(f.requests.filter(p => p.endsWith('/response-1/export')).length, 13);
  const root = onlyDirectory(f.output), dir = onlyDirectory(root);
  assert.equal(manifest(root).responses[0].status, 'partial');
  assert.equal(manifest(root).exportedResponses, 0);
  assert.deepEqual(manifest(dir).videoDownloads.map(item => item.status), ['downloaded', 'preparing']);
  assert.equal(fs.existsSync(path.join(dir, camera.fileName)), true);
  assert.equal(fs.existsSync(path.join(dir, part.fileName)), false);
});

test('a failed permission recheck stops the export before downloading an older camera URL', async t => {
  const f = await fixture(t, { participantVideo: camera, additionalParticipantVideos: [part],
    onExport: attempt => attempt === 2 ? { failure: 'denied' } : undefined });
  const result = await f.run('response-1');
  assert.equal(result.code, 1);
  assert.equal(f.requests.length, 2);
  assert.ok(!f.requests.includes('/video'));
  assert.ok(!fs.existsSync(f.output));
});

test('oversized and redirected media leave no file or signed URL in the manifest', async t => {
  for (const videoFailure of ['oversized', 'redirect']) {
    const f = await fixture(t, { participantVideo: camera, videoFailure });
    const result = await f.run('response-1');
    assert.equal(result.code, 1);
    const dir = onlyDirectory(f.output), saved = manifest(dir);
    assert.equal(saved.videoDownloads[0].status, 'failed');
    assert.match(saved.videoDownloads[0].reason, videoFailure === 'oversized' ? /size limit/ : /Untrusted/);
    assert.doesNotMatch(result.stderr + JSON.stringify(saved), /token=|127\.0\.0\.1/);
    assert.ok(!fs.existsSync(path.join(dir, camera.fileName)));
    assert.equal(f.requests.length, 2);
  }
});
