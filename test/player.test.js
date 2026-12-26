import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRange, serveFile, hasAudioTrack } from '../desktop/media.js';
import { findSubtitles } from '../desktop/subtitles.js';
import { toVtt } from '../src/subtitles.js';
import { PlayerBridge, openMovie } from '../desktop/app-player.js';
import { SyncEngine } from '../src/sync.js';

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'moviesync-player-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const box = (type, body = Buffer.alloc(0)) => {
  const header = Buffer.alloc(8); header.writeUInt32BE(8 + body.length); header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
};

test('movies are served in byte ranges so seeking works', async (t) => {
  assert.equal(parseRange(null, 100), null);
  assert.deepEqual(parseRange('bytes=10-', 100), { start: 10, end: 99 });
  assert.deepEqual(parseRange('bytes=10-500', 100), { start: 10, end: 99 });
  assert.deepEqual(parseRange('bytes=-5', 100), { start: 95, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), false);
  const file = join(await folder(t), 'film.mp4');
  const content = Buffer.alloc(2_500_000, 'abcdefg'); await writeFile(file, content);
  const get = (range) => serveFile(file, new Request('http://localhost/', { headers: range ? { range } : {} }));
  const whole = await get();
  assert.equal(whole.status, 200); assert.ok(content.equals(Buffer.from(await whole.arrayBuffer())));
  const part = await get('bytes=1000-1200000');
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 1000-1200000/2500000');
  assert.ok(content.subarray(1000, 1_200_001).equals(Buffer.from(await part.arrayBuffer())));
  assert.equal((await get('bytes=9999999-')).status, 416);
  await (await get()).body.cancel();
});

test('subtitles beside the movie are found, named and converted', async (t) => {
  const root = await folder(t);
  for (const name of ['Film.srt', 'film.en.SRT', 'Film.fr.vtt', 'Film 2.srt', 'Filmed.srt', 'Film.txt', 'Other.srt']) await writeFile(join(root, name), '');
  const found = await findSubtitles(join(root, 'Film.mkv'));
  assert.deepEqual(found.map(({ label, language }) => [label, language]), [['English', 'en'], ['French', 'fr'], ['Subtitles', '']]);
  const srt = '\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\n{\\an8}<font color="red">Hello, you</font>\r\n';
  assert.equal(toVtt(Buffer.from(srt)), 'WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.000\nHello, you\n');
  assert.match(toVtt(Buffer.from('caf\xe9', 'latin1')), /café/);
  assert.equal(toVtt(Buffer.from('WEBVTT\n\nx')), 'WEBVTT\n\nx');
});

test('audio the app cannot decode is told apart from a silent movie', async (t) => {
  const root = await folder(t);
  const check = async (name, data) => { await writeFile(join(root, name), data); return hasAudioTrack(join(root, name)); };
  assert.equal(await check('a.mkv', '....V_MPEG4/ISO/AVC....A_AC3....'), true);
  assert.equal(await check('b.mkv', '....V_MPEG4/ISO/AVC....'), false);
  const mp4 = (handler) => Buffer.concat([box('ftyp'), box('mdat', Buffer.from('soun')), box('moov', Buffer.from(handler))]);
  assert.equal(await check('c.mp4', mp4('vide soun')), true);
  assert.equal(await check('d.mp4', mp4('vide')), false);
});

test('only movies the app can fully play are opened, with a clear reason otherwise', async (t) => {
  const file = join(await folder(t), 'film.mkv');
  await writeFile(file, 'V_MPEG4/ISO/AVC A_AC3');
  const { signal } = new AbortController();
  let commands;
  const run = (opened, audio) => {
    commands = [];
    const bridge = new PlayerBridge(({ id, command }) => { commands.push(command); queueMicrotask(() => bridge.reply({ id, value: command === 'open' ? opened : undefined })); });
    return openMovie(file, { signal, bridge, audio, source: async () => ({ url: '/x', subtitles: [] }) });
  };
  const fallback = async (path, cancellation) => {
    assert.equal(path, file);
    assert.equal(cancellation, signal);
    commands.push('audio');
    return () => commands.push('stop audio');
  };
  const movie = await run({ supported: true, duration: 60, audio: true }, fallback);
  assert.deepEqual(movie.media, { duration: 60, size: 21 }); assert.deepEqual(commands, ['open']);
  await movie.close(); assert.deepEqual(commands, ['open', 'close']);
  await assert.rejects(run({ supported: false }), /Unsupported movie format/); assert.deepEqual(commands, ['open', 'close']);
  await assert.rejects(run({ supported: true, duration: 60, audio: false }), /Unsupported movie sound/); assert.deepEqual(commands, ['open', 'close']);
  const dolby = await run({ supported: true, duration: 60, audio: false }, fallback);
  assert.deepEqual(dolby.media, movie.media);
  await dolby.close();
  assert.deepEqual(commands, ['open', 'audio', 'stop audio', 'close']);
  await writeFile(file, 'V_MPEG4/ISO/AVC'); // A movie that really is silent.
  assert.equal((await run({ supported: true, duration: 60, audio: false }, fallback)).media.duration, 60);
  assert.deepEqual(commands, ['open']);
});

test('the player bridge reports errors, timeouts and cancellation', async () => {
  const bridge = new PlayerBridge(({ id, command }) => { if (command === 'bad') queueMicrotask(() => bridge.reply({ id, error: 'broken' })); });
  await assert.rejects(bridge.call('bad'), /broken/);
  await assert.rejects(bridge.call('silent', null, { timeout: 10 }), /stopped responding/);
  const controller = new AbortController();
  const call = bridge.call('silent', null, { signal: controller.signal }); controller.abort();
  await assert.rejects(call, { name: 'AbortError' });
  assert.equal(bridge.pending.size, 0);
});

test('quick successive skips in the app player are all shared', async () => {
  let now = 100_000;
  const actual = { playing: false, position: 20, rate: 1, duration: 600, itemId: 1 };
  const controls = [];
  const player = { settleMs: 0, status: async () => ({ ...actual }), pause: async () => {}, play: async () => {}, rate: async () => {},
    seek: async (value) => { actual.position = value; } };
  const engine = new SyncEngine({ player, send: (message) => controls.push(message), now: () => now, log: () => {} });
  const receive = (position, revision) => engine.receive({ playing: false, position, updatedAt: now, revision });
  receive(20, 0); await engine.tick();
  now += 300; actual.position = 30; await engine.tick();
  now += 300; actual.position = 40; await engine.tick(); // Still waiting for the relay.
  receive(30, 1); now += 300; await engine.tick();
  receive(40, 2); now += 300; await engine.tick();
  now += 300; actual.position = 50; await engine.tick();
  assert.deepEqual(controls.map((control) => control.position), [30, 40, 50]);
  assert.equal(actual.position, 50);
});
