import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from '../src/server.js';
import { editRooms, initializeRooms, passwordRecord } from '../src/rooms.js';
import { decodeInvite, encodeInvite } from '../src/connection.js';
import { runAgent, testConnection } from '../mobile/web/agent.js';
import { runAgent as runDesktopAgent } from '../src/agent.js';
import { VideoPlayer } from '../src/video-player.js';
import { nameSubtitle } from '../src/subtitles.js';
import { MobileSession } from '../mobile/web/session.js';
import { ConnectionStore } from '../mobile/web/store.js';
import { listRooms } from '../mobile/web/rooms.js';

const secret = 'mobile-test-secret-1234';
const connection = { server: 'wss://relay.example.com', room: 'movie-night', secret };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 5000, label = check.toString().slice(0, 90)) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (check()) return; await wait(20); }
  throw new Error(`Timed out: ${label}`);
}
async function relay(t, options = { secret }) {
  const instance = createRelay(options);
  instance.server.listen(0, '127.0.0.1');
  await once(instance.server, 'listening');
  t.after(() => instance.close());
  return { ...instance, url: `ws://127.0.0.1:${instance.server.address().port}/ws` };
}

// Stands in for a <video> element: time advances while it plays.
class FakeVideo extends EventTarget {
  constructor(duration = 600) {
    super();
    Object.assign(this, { mediaDuration: duration, duration: NaN, paused: true, ended: false, playbackRate: 1, currentSrc: '', time: 0, since: Date.now() });
  }
  get currentTime() { return this.paused ? this.time : this.time + (Date.now() - this.since) / 1000 * this.playbackRate; }
  set currentTime(value) {
    this.time = value; this.since = Date.now();
    queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
  }
  set src(value) { this.currentSrc = value; }
  removeAttribute(name) { if (name === 'src') { this.currentSrc = ''; this.duration = NaN; } }
  load() {
    if (!this.currentSrc) return;
    if (this.currentSrc === 'blob:broken') queueMicrotask(() => this.dispatchEvent(new Event('error')));
    else queueMicrotask(() => { this.duration = this.mediaDuration; this.dispatchEvent(new Event('loadedmetadata')); });
  }
  play() { if (this.paused) { this.time = this.currentTime; this.since = Date.now(); this.paused = false; } return Promise.resolve(); }
  pause() { if (!this.paused) { this.time = this.currentTime; this.paused = true; } }
}

test('invite codes stay compatible with the desktop app, including non-ASCII secrets', () => {
  // A code made the way earlier desktop versions made them, with Node's Buffer.
  const validated = { ...connection, server: 'wss://relay.example.com/ws' };
  assert.equal(encodeInvite(connection), `moviesync1.${Buffer.from(JSON.stringify(validated)).toString('base64url')}`);
  const legacy = `moviesync1.${Buffer.from(JSON.stringify(connection)).toString('base64url')}`;
  assert.deepEqual(decodeInvite(legacy), { ...connection, server: 'wss://relay.example.com/ws' });
  const unicode = { ...connection, secret: 'pässwörd-🎬-long-enough' };
  const code = encodeInvite(unicode);
  assert.equal(code, `moviesync1.${Buffer.from(JSON.stringify({ ...unicode, server: 'wss://relay.example.com/ws' })).toString('base64url')}`);
  assert.deepEqual(decodeInvite(code), { ...unicode, server: 'wss://relay.example.com/ws' });
  assert.throws(() => decodeInvite('moviesync1.!!!'), /incomplete/);
});

test('the phone remembers only the server address, never a room password', async () => {
  const preferences = new Map();
  const store = new ConnectionStore({
    preferences: {
      get: async ({ key }) => ({ value: preferences.get(key) ?? null }),
      set: async ({ key, value }) => { preferences.set(key, value); },
      remove: async ({ key }) => { preferences.delete(key); },
    },
  });
  assert.equal(await store.loadServer(), '');
  assert.equal(await store.saveServer('wss://relay.example.com'), 'wss://relay.example.com/ws');
  assert.deepEqual([...preferences.entries()], [['server', 'wss://relay.example.com/ws']]);
  assert.equal(await store.loadServer(), 'wss://relay.example.com/ws');
  await assert.rejects(store.saveServer('ws://relay.example.com'), /wss:\/\//);
  preferences.set('server', 'not a url'); // A damaged value starts setup empty instead of failing.
  assert.equal(await store.loadServer(), '');
  await store.clear();
  assert.equal(preferences.size, 0);
});

test('the video player opens paused at the start and follows sync commands', async () => {
  const video = new FakeVideo(5400);
  const player = new VideoPlayer(video);
  assert.deepEqual(await player.open('blob:movie', { size: 99 }), { duration: 5400, size: 99 });
  assert.equal((await player.status()).playing, false);
  assert.equal(video.currentTime, 0);
  await player.seek(120.25);
  await player.rate(1.03);
  await player.play();
  const status = await player.status();
  assert.equal(status.playing, true);
  assert.ok(status.position >= 120.25 && status.position < 121);
  assert.equal(status.rate, 1.03);
  assert.equal(status.duration, 5400);
  const item = status.itemId;
  await player.pause();
  player.close();
  assert.equal((await player.status()).stopped, true);
  await assert.rejects(player.open('blob:broken', { size: 1 }), /can’t play/);
  assert.notEqual((await player.status()).itemId, item);
});

test('two phones join a room and stay in sync through the relay', async (t) => {
  const { url } = await relay(t);
  const controllers = [new AbortController(), new AbortController()];
  t.after(() => controllers.forEach((c) => c.abort()));
  const phones = await Promise.all([0, 1].map(async () => {
    const player = new VideoPlayer(new FakeVideo(600));
    const media = await player.open('blob:movie', { size: 1000 });
    return { player, media, events: [] };
  }));
  const tasks = phones.map((phone, index) => runAgent({ url, room: 'phones', secret, player: phone.player, media: phone.media,
    signal: controllers[index].signal, onEvent: (event) => phone.events.push(event) }));
  await until(() => phones.every((phone) => phone.events.some((e) => e.type === 'peers' && e.count === 2)));
  // Let each phone apply the room's starting state, and the one-second guard
  // after a sync (which stops a sync echoing back as a local change) pass.
  const seen = phones.map((phone) => phone.events.length);
  await until(() => phones.every((phone, index) => phone.events.slice(seen[index]).some((e) => e.type === 'playback')));
  await wait(1300);
  // One viewer presses play and jumps ahead; the other follows.
  await phones[0].player.seek(42);
  await phones[0].player.play();
  await until(() => !phones[1].player.video.paused && Math.abs(phones[1].player.video.currentTime - phones[0].player.video.currentTime) < 0.5);
  await wait(1300);
  await phones[1].player.pause();
  await until(() => phones[0].player.video.paused);
  controllers.forEach((c) => c.abort());
  await Promise.all(tasks);
});

test('a phone and a computer can share a room', async (t) => {
  const { url } = await relay(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const phone = new VideoPlayer(new FakeVideo(600));
  const computer = new VideoPlayer(new FakeVideo(600));
  const media = await phone.open('blob:movie', { size: 1000 });
  await computer.open('blob:movie', { size: 1000 });
  const peers = [];
  const tasks = [
    runAgent({ url, room: 'mixed', secret, player: phone, media, signal: controller.signal, onEvent: (e) => e.type === 'peers' && peers.push(e.count) }),
    runDesktopAgent({ url, room: 'mixed', secret, player: computer, media, signal: controller.signal, log: () => {} }),
  ];
  await until(() => peers.includes(2));
  await wait(1500);
  await computer.seek(300);
  await computer.play();
  await until(() => !phone.video.paused && Math.abs(phone.video.currentTime - computer.video.currentTime) < 0.5);
  controller.abort();
  await Promise.all(tasks);
});

async function roomsRelay(t) {
  const folder = await mkdtemp(join(tmpdir(), 'moviesync-mobile-rooms-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const roomsFile = join(folder, 'rooms.json');
  await initializeRooms(roomsFile, { name: 'movie-night', password: secret });
  await editRooms(roomsFile, async (rooms) => rooms.push(await passwordRecord('friends-night', 'another-room-password')));
  return relay(t, { roomsFile });
}

test('room passwords: the check and joining accept only that room’s password', async (t) => {
  const { url } = await roomsRelay(t);
  await testConnection({ server: url, room: 'movie-night', secret });
  await testConnection({ server: url, room: 'friends-night', secret: 'another-room-password' });
  await assert.rejects(testConnection({ server: url, room: 'friends-night', secret }), /rejected this secret/);
  await assert.rejects(testConnection({ server: url, room: 'no-such-room', secret }), /rejected this secret/);
  await assert.rejects(testConnection({ server: 'ws://127.0.0.1:9/ws', room: 'movie-night', secret }, { timeout: 3000 }), /Couldn’t reach|didn’t answer/);
  const player = new VideoPlayer(new FakeVideo());
  const media = await player.open('blob:movie', { size: 10 });
  await assert.rejects(runAgent({ url, room: 'friends-night', secret, player, media, signal: new AbortController().signal }), /Invalid room password/);
});

test('servers with one shared secret still work, through the older check', async (t) => {
  const { url } = await relay(t);
  await testConnection({ server: url, secret });
  await assert.rejects(testConnection({ server: url, secret: 'wrong-secret-1234567' }), /rejected this secret/);
});

test('the room list comes from the server and is checked', async (t) => {
  const { url } = await roomsRelay(t);
  assert.deepEqual(await listRooms(url), ['friends-night', 'movie-night']);
  const reply = (data, status = 200) => async () => ({ status, data });
  assert.deepEqual(await listRooms('wss://relay.example.com', { get: reply({ rooms: ['b', 'a', 'a'] }) }), ['a', 'b']);
  await assert.rejects(listRooms('wss://relay.example.com', { get: reply({ rooms: ['../bad'] }) }), /Couldn’t load rooms/);
  await assert.rejects(listRooms('wss://relay.example.com', { get: reply({}, 503) }), /Couldn’t load rooms/);
  let requested;
  await listRooms('wss://relay.example.com/ws', { get: async (address) => { requested = address; return { status: 200, data: { rooms: [] } }; } });
  assert.equal(requested, 'https://relay.example.com/rooms');
  await assert.rejects(listRooms('ws://relay.example.com'), /wss:\/\//);
});

test('the phone session reports the same phases as the desktop and cleans up', async () => {
  const states = [];
  const awake = [];
  const video = new FakeVideo();
  let finish;
  const session = new MobileSession({
    player: new VideoPlayer(video),
    emit: (state) => states.push(state.phase),
    keepAwake: { on: async () => awake.push('on'), off: async () => awake.push('off') },
    agent: async ({ onEvent, signal }) => {
      onEvent({ type: 'connecting' }); onEvent({ type: 'joined' }); onEvent({ type: 'peers', count: 2 });
      onEvent({ type: 'playback', playing: false, position: 0, duration: 600 });
      await new Promise((resolve) => { finish = resolve; signal.addEventListener('abort', resolve); });
    },
  });
  assert.throws(() => session.start({ name: 'a.mp4', url: 'blob:a', size: 1 }), /connection first/);
  session.connection = { ...connection, server: 'wss://relay.example.com/ws' };
  assert.throws(() => session.start(null), /Choose a movie/);
  session.start({ name: 'a.mp4', url: 'blob:a', size: 1 });
  assert.throws(() => session.start({ name: 'a.mp4', url: 'blob:a', size: 1 }), /Leave the current session/);
  await until(() => session.state.phase === 'connected');
  await session.stop();
  assert.deepEqual([...new Set(states)], ['opening', 'connecting', 'waiting', 'connected', 'stopping', 'idle']);
  assert.deepEqual(awake, ['on', 'off']);
  assert.equal(video.currentSrc, '');
  assert.equal(finish !== undefined, true);

  const failing = new MobileSession({ player: new VideoPlayer(new FakeVideo()), emit: () => {}, agent: async () => { throw new Error(`Bad ${secret}`); } });
  failing.connection = session.connection;
  failing.start({ name: 'b.mp4', url: 'blob:broken', size: 1 });
  await until(() => failing.state.phase === 'error');
  assert.match(failing.state.error, /can’t play that movie/);
  failing.start({ name: 'b.mp4', url: 'blob:b', size: 1 });
  await until(() => failing.state.phase === 'error' && !failing.active);
  assert.equal(failing.state.error.includes(secret), false);
});

test('a phone can watch alone, without a server, and keep its subtitles', async () => {
  const video = new FakeVideo();
  const player = new VideoPlayer(video);
  const opened = [];
  const open = player.open.bind(player);
  player.open = (url, options) => { opened.push(options.subtitles); return open(url, options); };
  const awake = [];
  const session = new MobileSession({ player, emit: () => {}, agent: async () => assert.fail('Nothing is shared'),
    keepAwake: { on: async () => awake.push('on'), off: async () => awake.push('off') } });
  const subtitles = [{ label: 'English' }];
  session.start({ name: 'a.mp4', url: 'blob:a', size: 1, subtitles }, { solo: true });
  assert.equal(session.state.opened, false);
  await until(() => session.state.playback?.playing);
  assert.equal(session.state.phase, 'solo'); assert.equal(session.state.opened, true); assert.equal(session.state.solo, true);
  assert.deepEqual(opened, [subtitles]);
  await session.stop();
  assert.equal(session.state.phase, 'idle'); assert.equal(video.currentSrc, ''); assert.deepEqual(awake, ['on', 'off']);
});

test('picked subtitle files are named after their language when they match the movie', () => {
  assert.deepEqual(nameSubtitle('Film.en.srt', 'film.mp4'), { label: 'English', language: 'en' });
  assert.deepEqual(nameSubtitle('Film.srt', 'Film.mp4'), { label: 'Subtitles', language: '' });
  assert.equal(nameSubtitle('Other.srt', 'Film.mp4'), null);
  assert.equal(nameSubtitle('Filmed.srt', 'Film.mp4'), null);
});
