// Checks the platform player with a simulated partner.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { initializeRooms } from '../src/rooms.js';
import { createRelay } from '../src/server.js';
import { moviesDirectory } from '../src/movies.js';
import { runAgent } from '../src/agent.js';

const DURATION = 120;
const profile = await mkdtemp(join(tmpdir(), 'moviesync-desktop-player-'));
const id = randomUUID();
const folder = moviesDirectory(homedir());
const movieName = `MovieSync test ${id}.mkv`;
const codecs = ['ac3', 'eac3', 'dca'];
const audioMovies = codecs.map(codec => `MovieSync ${codec} ${id}.mkv`);
const files = [movieName, `MovieSync test ${id}.en.srt`, ...audioMovies].map((name) => join(folder, name));
const secret = 'desktop-smoke-private-secret';
const controller = new AbortController();
let application; let relay; let peerTask;

// The partner: a clock with play, pause and seek.
const partner = {
  playing: false, base: 0, since: Date.now(), speed: 1,
  get position() { return Math.min(DURATION, this.base + (this.playing ? (Date.now() - this.since) / 1000 * this.speed : 0)); },
  set(change) { this.base = this.position; this.since = Date.now(); Object.assign(this, change); },
  settleMs: 0,
  async status() { return { playing: this.playing, position: this.position, duration: DURATION, rate: this.speed, itemId: 1 }; },
  async play() { this.set({ playing: true }); }, async pause() { this.set({ playing: false }); },
  async seek(value) { this.set({}); this.base = value; }, async rate(value) { this.set({ speed: value }); },
};
async function until(check, label, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await delay(50); }
  throw new Error(`Timed out: ${label}`);
}
try {
  await mkdir(folder, { recursive: true });
  const ffmpeg = (...args) => promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24',
    '-f', 'lavfi', '-i', 'sine=f=440', '-f', 'lavfi', '-i', 'sine=f=660', '-map', '0', '-map', '1', ...args]);
  await ffmpeg('-map', '2', '-t', String(DURATION), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', '-y', files[0]);
  await writeFile(files[1], `1\n00:00:00,000 --> 00:02:00,000\nHello from the subtitles\n`);
  for (const [i, codec] of codecs.entries()) {
    if (process.platform === 'darwin') {
      await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', files[0], '-i', files[1],
        '-map', '0:v', '-map', '0:a:0', '-map', '1:s', '-t', '20', '-c:v', 'copy', '-c:a', 'ac3', '-c:s', 'srt', '-y', files[2]]);
      break;
    }
    await ffmpeg('-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-ac', '2',
      '-ar', '48000', '-c:a', codec, '-strict', '-2', '-y', files[i + 2]);
  }
  const roomsFile = join(profile, 'rooms.json');
  await initializeRooms(roomsFile, { name: 'movie-night', password: secret });
  relay = createRelay({ roomsFile }); relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
  const server = `ws://127.0.0.1:${relay.server.address().port}/ws`;
  const options = { args: [resolve('.'), `--user-data-dir=${profile}`], env: { ...process.env, MOVIESYNC_CLIENT_CONFIG: join(profile, 'none.json') } };
  if (process.env.MOVIESYNC_APP_BINARY) { options.executablePath = process.env.MOVIESYNC_APP_BINARY; options.args = [`--user-data-dir=${profile}`]; }
  application = await electron.launch(options);
  const page = await application.firstWindow();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.waitForFunction(() => document.body.dataset.loaded === 'true');
  if (process.platform === 'darwin') {
    const phase = (name) => page.waitForFunction(value => document.querySelector('#status').dataset.phase === value, name, { timeout: 20000 });
    const playback = (pattern) => until(async () => pattern.test(await page.locator('#playback').textContent()), String(pattern));
    await page.locator(`label[title="${movieName}"]`).click();
    await page.locator('#watch-alone').click();
    await phase('solo');
    await playback(/^Playing/);
    assert.equal(await page.locator('video').count(), 0);
    await page.locator('#leave').click();
    await phase('idle');
    console.log('PASS: VLC solo playback without an embedded video element');
    await page.locator('#server').fill(server);
    await page.waitForFunction(() => !document.querySelector('#room').disabled);
    await page.locator('#room').selectOption('movie-night');
    await page.locator('#secret').fill(secret);
    await page.locator('#save-connection').click();
    await page.waitForFunction(() => document.querySelector('#setup').hidden);
    await page.locator(`label[title="${audioMovies[0]}"]`).click();
    await page.locator('#join').click();
    await phase('waiting');
    const { stat } = await import('node:fs/promises');
    peerTask = runAgent({ url: server, room: 'movie-night', secret, player: partner, signal: controller.signal, log: () => {},
      media: { duration: 20, size: (await stat(files[2])).size } });
    peerTask.catch(() => {});
    await phase('connected');
    await playback(/^Paused/);
    await delay(1500);
    await partner.play();
    await playback(/^Playing/);
    await delay(1000);
    // Match only the generated test filename. Never print VLC's arguments.
    const testVlc = async () => (await promisify(execFile)('pgrep', ['-f', 'VLC.app/Contents/MacOS/VLC .*' + id])).stdout.trim();
    const original = await testVlc();
    assert.match(original, /^\d+$/);
    const [viewer] = relay.rooms.get('movie-night').clients;
    viewer.close(4008, 'Too many messages');
    await phase('local');
    await playback(/^Playing/);
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#rejoin').click();
    await phase('connected');
    await playback(/^Playing/);
    assert.equal(await testVlc(), original);
    console.log('PASS: server rejection keeps VLC playing and Rejoin restores sync');
    await delay(1500);
    await partner.seek(10);
    await playback(/^Playing · 0:1/);
    await partner.pause();
    await playback(/^Paused · 0:1/);
    assert.equal(await page.locator('video').count(), 0);
    await page.locator('#leave').click();
    await phase('idle');
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('#hero-connection-status').isVisible(), true);
    assert.equal((await page.evaluate(() => window.moviesync.init())).savedProfile.room, 'movie-night');
    await until(async () => await testVlc().catch(() => '') === '', 'explicit stop closes test VLC');
    console.log('PASS: VLC Dolby room playback, partner play, seek, pause and stop with the room saved');

    await page.locator('#join').click();
    await phase('connected');
    await playback(/^Paused/);
    await delay(1200);
    await partner.play();
    await playback(/^Playing/);
    const sharedPid = await testVlc();
    await page.locator('#detach').click();
    await phase('idle');
    await until(() => relay.rooms.get('movie-night').clients.size === 1, 'viewer slot released');
    await delay(750);
    assert.equal(await testVlc(), sharedPid);
    console.log('PASS: leaving frees the viewer slot and keeps VLC open');
    await until(async () => await testVlc().catch(() => '') === '', 'end of shared movie', 30000);

    await page.locator('#watch-alone').click();
    await phase('solo');
    await playback(/^Playing/);
    const soloPid = await testVlc();
    assert.match(soloPid, /^\d+$/);
    await application.close();
    application = null;
    await delay(1200);
    assert.equal(await testVlc(), soloPid);
    console.log('PASS: VLC survives quitting MovieSync');
    // The short generated movie exits on its own at the end of the playlist.
    await until(async () => await testVlc().catch(() => '') === '', 'end of test movie', 30000);
  } else {
    const video = (expression) => page.evaluate(`(() => { const v = document.querySelector('#video'); return ${expression}; })()`);
    // Before any server is set up.
    await page.locator(`label[title="${movieName}"]`).click();
    assert.equal(await page.locator('#join').isDisabled(), true);
    await page.locator('#watch-alone').click();
    await page.locator('#player').waitFor({ state: 'visible', timeout: 20_000 });
    await until(async () => await video('v.currentTime') > 0.5, 'movie starts by itself');
    assert.equal(await page.locator('#player-status').isVisible(), false);
    await page.locator('#forward').click(); await page.locator('#play').click(); await delay(800);
    assert.equal(await video('v.paused'), true); assert.ok(await video('v.currentTime') > 10);
    await page.locator('#player-leave').click();
    await page.locator('#player').waitFor({ state: 'hidden' });
    await page.locator('#watch-alone:enabled').waitFor();
    await mkdir('artifacts', { recursive: true }); await page.screenshot({ path: 'artifacts/library.png' });
    console.log('PASS: a movie can be watched alone without a connection');

    await page.locator('#server').fill(server); await page.waitForFunction(() => !document.querySelector('#room').disabled);
    await page.locator('#room').selectOption('movie-night'); await page.locator('#secret').fill(secret); await page.locator('#save-connection').click();
    await page.waitForFunction(() => document.querySelector('#setup').hidden);
    await page.locator(`label[title="${movieName}"]`).click();
    await page.locator('#join').click();
    await page.locator('#player').waitFor({ state: 'visible', timeout: 20_000 });
    assert.equal(await video('v.paused'), true); assert.equal(await video('v.videoWidth'), 1280);
    await page.waitForFunction(() => document.querySelector('#player-status').dataset.phase === 'waiting');
    console.log('PASS: the movie opens paused inside the app');

    const { stat } = await import('node:fs/promises');
    peerTask = runAgent({ url: server, room: 'movie-night', secret, player: partner, signal: controller.signal, log: () => {},
      media: { duration: await video('v.duration'), size: (await stat(files[0])).size } });
    peerTask.catch(() => {});
    await page.waitForFunction(() => document.querySelector('#player-status').dataset.phase === 'connected');
    assert.equal(await page.locator('#player-warning').isVisible(), false);
    // The room's state wins until the first sync, so wait for it like a viewer would.
    await page.waitForFunction(() => document.querySelector('#playback').textContent !== '');
    await page.locator('#play').click();
    await until(() => partner.playing, 'partner starts');
    for (let i = 0; i < 4; i++) { await page.locator('#forward').click(); await delay(350); }
    await until(() => partner.position > 40, 'partner follows quick skips');
    await delay(1500);
    assert.ok(await video('v.currentTime') > 40, 'Quick skips are not undone');
    console.log('PASS: play and quick skips reach the partner');

    await partner.seek(80);
    await until(async () => await video('v.currentTime') > 79, 'app follows seek');
    await delay(1500);
    const drift = Math.abs(await video('v.currentTime') - partner.position);
    assert.ok(drift < 0.6, `Players are ${drift.toFixed(2)}s apart`);
    await partner.pause();
    await until(() => video('v.paused'), 'app follows pause');
    console.log(`PASS: the partner's seek and pause are followed (${drift.toFixed(2)}s apart while playing)`);

    await page.locator('#tracks').click();
    assert.deepEqual(await page.locator('#audio-options button').allInnerTexts(), ['English', 'Japanese']);
    await page.locator('#audio-options button').nth(1).click();
    assert.deepEqual(await video('[...v.audioTracks].map((t) => t.enabled)'), [false, true]);
    await page.locator('#subtitle-options button', { hasText: 'English' }).click();
    await page.waitForFunction(() => document.querySelector('#video').textTracks[0].activeCues?.length === 1);
    await mkdir('artifacts', { recursive: true });
    await page.screenshot({ path: 'artifacts/player-menu.png' });
    await page.locator('#tracks').click();
    console.log('PASS: audio languages and subtitles can be chosen');

    const box = await page.locator('#seek').boundingBox();
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
    await until(() => page.evaluate(() => { const v = document.querySelector('#preview-video'); return !v.seeking && Math.abs(v.currentTime - 30) < 2; }), 'timeline preview');
    await delay(200); await page.screenshot({ path: 'artifacts/player.png' });
    await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 5 }); await page.mouse.up();
    await until(() => Math.abs(partner.position - 60) < 2, 'partner follows the timeline');
    console.log('PASS: the timeline previews and seeks');

    await page.keyboard.press('f');
    await page.waitForFunction(() => document.fullscreenElement?.id === 'player');
    await page.mouse.move(400, 300);
    await page.keyboard.press(' ');
    await until(() => partner.playing, 'space plays');
    await page.waitForFunction(() => document.querySelector('#player').classList.contains('idle'), undefined, { timeout: 6000 });
    await page.keyboard.press('f'); await page.waitForFunction(() => !document.fullscreenElement);
    console.log('PASS: full screen, keyboard and hiding controls');

    await page.locator('#player-leave').click();
    await page.locator('#player').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#status').dataset.phase === 'idle');
    assert.equal(await video('v.currentSrc && v.hasAttribute("src")'), false);
    assert.deepEqual(errors, []);
    console.log('PASS: leaving closes the movie and returns to the library');

    // Reuse the same in-app video and controls while LibVLC supplies the audio.
    await partner.pause();
    await partner.seek(0);
    await until(() => {
      const state = relay.rooms.get('movie-night')?.state;
      return state && !state.playing && state.position < 1;
    }, 'partner resets playback');
    for (const [i, name] of audioMovies.entries()) {
      await page.locator(`label[title="${name}"]`).click();
      await page.locator(i === 0 ? '#join' : '#watch-alone').click();
      await page.waitForFunction(() => ['solo', 'connected', 'error'].includes(document.querySelector('#status').dataset.phase));
      assert.equal(await page.locator('#notice').innerText(), '');
      if (i === 0) {
        await page.waitForFunction(() => document.querySelector('#playback').textContent !== '');
        assert.equal(await video('v.paused'), true);
        await partner.play();
      }
      await until(() => video('v.currentTime > 0.5'), 'audio fallback playback');
      assert.equal(await video('v.audioTracks.length'), 0, 'Exercise LibVLC, not a native audio track');
      await page.locator('#forward').click();
      await page.locator('#play').click();
      await until(() => video('v.paused && v.currentTime > 10'), 'fallback seek and pause');
      if (i === 0) await until(() => !partner.playing && partner.position > 10, 'fallback sync to partner');
      await page.locator('#play').click();
      await until(() => video('v.currentTime > 12'), 'fallback resume');
      await page.locator('#player-leave').click();
      await page.waitForFunction(() => document.querySelector('#status').dataset.phase === 'idle');
      console.log('PASS: %s playback, seek, pause, resume and cleanup', codecs[i]);
    }
  }
} finally {
  controller.abort(); await peerTask?.catch(() => {});
  await application?.close(); await relay?.close();
  for (const file of files) await rm(file, { force: true, maxRetries: 5, retryDelay: 200 });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
