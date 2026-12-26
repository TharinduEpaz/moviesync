import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConnection, loadServer } from '../desktop/config.js';
import { listMovies, moviesDirectory } from '../desktop/library.js';

// Windows only lets administrators or Developer Mode create symlinks.
async function trySymlink(t, target, path) {
  try { await symlink(target, path); return true; }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.diagnostic('Skipped symlink checks: enable Windows Developer Mode to run them.');
    return false;
  }
}
import { DesktopSession } from '../desktop/session.js';

const config = { server: 'wss://relay.example.com', room: 'movie-night', secret: 'private-test-secret' };
test('build configuration rejects unsafe addresses and invalid room credentials', () => {
  assert.equal(validateConnection(config).server, 'wss://relay.example.com/ws');
  for (const server of ['http://relay.example.com', 'ws://relay.example.com', 'wss://user:password@relay.example.com', 'wss://relay.example.com/other', 'wss://relay.example.com?secret=x']) assert.throws(() => validateConnection({ ...config, server }));
  assert.equal(validateConnection({ ...config, server: 'ws://localhost:3000' }).server, 'ws://localhost:3000/ws');
  assert.throws(() => validateConnection({ ...config, room: '../bad' }));
});
test('configuration supplies only the server and never assumes a default room', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'moviesync-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'client-config.json'), JSON.stringify(config));
  const server = await loadServer({ packaged: true, resourcesPath: root, env: { MOVIESYNC_CLIENT_CONFIG: '/missing', MOVIESYNC_SERVER: 'ws://attacker', ROOM_SECRET: 'attacker-secret' } });
  assert.equal(server, 'wss://relay.example.com/ws');
  await writeFile(join(root, 'client-config.json'), JSON.stringify({ server: config.server }));
  assert.equal(await loadServer({ packaged: true, resourcesPath: root }), server);
  await writeFile(join(root, 'client-config.json'), 'null');
  assert.equal(await loadServer({ packaged: true, resourcesPath: root }), '');
  await rm(join(root, 'client-config.json'));
  assert.equal(await loadServer({ packaged: true, resourcesPath: root, env: { ROOM_SECRET: config.secret } }), '');
  assert.equal(await loadServer({ packaged: false, root, env: { ROOM_SECRET: config.secret } }), '');
});
test('library lists nested movies and excludes outside symlinks and non-video files', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'moviesync-library-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = moviesDirectory(home);
  await mkdir(join(root, 'Weekend'), { recursive: true });
  await writeFile(join(root, 'Weekend', 'Film.MKV'), 'movie');
  await writeFile(join(root, 'notes.txt'), 'notes');
  await writeFile(join(root, '.hidden.mp4'), 'hidden');
  await writeFile(join(home, 'outside.mp4'), 'outside');
  await trySymlink(t, join(home, 'outside.mp4'), join(root, 'escape.mp4'));
  assert.deepEqual(await listMovies({ home }), [{ name: 'Weekend/Film.MKV' }]);
});
test('session uses the fixed connection, maps status, and cleans up on leave', async () => {
  const updates = [];
  let closed = false;
  let connected;
  const started = new Promise((resolve) => { connected = resolve; });
  const session = new DesktopSession({ connection: config, emit: (state) => updates.push(state), resolveFile: async (file) => file,
    open: async () => ({ player: {}, close: async () => { closed = true; }, media: {} }),
    agent: async ({ signal, onEvent, url, secret }) => {
      assert.equal(url, 'wss://relay.example.com/ws'); assert.equal(secret, config.secret);
      onEvent({ type: 'connecting' }); onEvent({ type: 'joined' }); onEvent({ type: 'peers', count: 2 });
      onEvent({ type: 'warning', message: 'Untrusted technical details' }); connected();
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    },
  });
  session.start({ movie: 'film.mkv', server: 'ws://attacker', secret: 'attacker', room: 'attacker' });
  await started; assert.equal(session.state.phase, 'connected'); assert.match(session.state.warning, /same movie version/);
  assert.throws(() => session.start({ movie: 'film.mkv' }), /Leave/);
  await session.stop(); assert.equal(session.state.phase, 'idle'); assert.equal(closed, true);
  assert.equal(JSON.stringify(updates).includes(config.secret), false);
  assert.equal(JSON.stringify(updates).includes('relay.example.com'), false);
});
test('cancel while opening cleans up, and errors never reveal connection details', async () => {
  let finishOpening;
  let closed = false;
  const close = async () => { closed = true; };
  const session = new DesktopSession({ connection: config, emit() {}, resolveFile: async (file) => file,
    open: () => new Promise((resolve) => { finishOpening = resolve; }), agent: async () => assert.fail('A cancelled movie must not join'),
  });
  session.start({ movie: 'film.mkv' }); await new Promise((resolve) => setImmediate(resolve));
  const stopping = session.stop(); finishOpening({ close, player: {}, media: {} });
  await stopping; assert.equal(closed, true); assert.equal(session.state.phase, 'idle');
  session.open = async () => ({ close, player: {}, media: {} });
  session.agent = async () => { throw new Error(`Failed ${config.server} ${config.secret}`); };
  session.start({ movie: 'film.mkv' }); await session.active.task;
  assert.equal(session.state.phase, 'error'); assert.equal(session.state.error.includes(config.secret), false);
  assert.equal(session.state.error.includes('wss:'), false);
});
test('watching alone plays without a connection and never joins a room', async () => {
  let closed = false; let played = 0; let failures = 1;
  const player = { play: async () => { played++; }, status: async () => {
    if (failures-- > 0) throw new Error('Busy');
    return { playing: true, position: 5, duration: 60, rate: 1 };
  } };
  let shown; const playing = new Promise((resolve) => { shown = resolve; });
  const session = new DesktopSession({ emit: (state) => { if (state.playback) shown(); }, resolveFile: async (file) => file,
    open: async () => ({ player, close: async () => { closed = true; }, media: {} }), agent: async () => assert.fail('Watching alone must not join a room') });
  session.start({ movie: 'film.mkv', solo: true });
  await playing;
  assert.equal(session.state.phase, 'solo'); assert.equal(played, 1);
  assert.deepEqual(session.state.playback, { playing: true, position: 5, duration: 60 });
  await session.stop(); assert.equal(session.state.phase, 'idle'); assert.equal(closed, true);
});
test('unconfigured previews cannot start a session', () => {
  const session = new DesktopSession({ emit() {} });
  assert.throws(() => session.start({ movie: 'film.mkv', ...config }), /Set up the connection/);
});

test('VLC stays local after rejection, can rejoin paused and detaches on quit', async () => {
  let launches = 0, attempts = 0, detached = 0, closed = 0;
  const local = Promise.withResolvers(), rejoined = Promise.withResolvers();
  const player = { status: async () => ({ playing: false, position: 12, duration: 60 }) };
  const session = new DesktopSession({ connection: config, resolveFile: async file => file,
    emit(state) { if (state.phase === 'local' && state.playback) local.resolve(state); },
    open: async () => {
      launches++;
      return { player, media: {}, close() { closed++; }, detach() { detached++; } };
    },
    agent: async options => {
      if (++attempts === 1) throw new Error(config.secret);
      rejoined.resolve(options.player);
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
    },
  });
  session.start({ movie: 'film.mkv' });
  const state = await local.promise;
  assert.equal(state.playback.playing, false);
  assert.equal(JSON.stringify(state).includes(config.secret), false);
  session.rejoin();
  assert.equal(await rejoined.promise, player);
  await session.stop({ keepPlaying: true });
  assert.deepEqual({ launches, attempts, detached, closed }, { launches: 1, attempts: 2, detached: 1, closed: 0 });
  assert.equal(session.state.phase, 'idle');
});

test('only explicit Stop closes VLC during local fallback, and VLC exit releases the session', async () => {
  for (const manualStop of [true, false]) {
    let closed = 0, detached = 0, exit;
    const ready = Promise.withResolvers();
    const session = new DesktopSession({ connection: config, resolveFile: async file => file,
      emit(state) { if (state.phase === 'local') ready.resolve(); },
      open: async (file, options) => {
        exit = options.onExit;
        return { player: { status: async () => null }, media: {}, close() { closed++; }, detach() { detached++; } };
      },
      agent: async () => { throw new Error('Server is full'); },
    });
    session.start({ movie: 'film.mkv' });
    const task = session.active.task;
    await ready.promise;
    if (manualStop) await session.stop();
    else exit();
    await task;
    assert.equal(closed, Number(manualStop));
    assert.equal(detached, Number(!manualStop));
    assert.equal(session.state.phase, 'idle');
  }
});
