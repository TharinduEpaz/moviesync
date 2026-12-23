// Runs the mobile app's screens in two browser tabs, standing in for two
// phones, and checks setup, invite codes and synced playback end to end
// through a local relay. Needs the mobile packages (cd mobile && npm ci),
// ffmpeg, and Google Chrome (or set MOVIESYNC_BROWSER_CHANNEL=chromium after
// running npx playwright install chromium).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createRelay } from '../src/server.js';
import { editRooms, initializeRooms, passwordRecord } from '../src/rooms.js';

const run = promisify(execFile);
const www = resolve('mobile', 'www');
const folder = await mkdtemp(join(tmpdir(), 'moviesync-mobile-'));
const movie = join(folder, 'MovieSync test.webm');
const secret = 'mobile-smoke-private-secret';
let relay; let site; let browser;
try {
  await run(process.execPath, [resolve('mobile', 'build.js')]);
  // WebM plays in every Chromium build, including ones without H.264.
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '90', '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libopus', '-shortest', '-y', movie]);

  const roomsFile = join(folder, 'rooms.json');
  await initializeRooms(roomsFile, { name: 'movie-night', password: secret });
  await editRooms(roomsFile, async (rooms) => rooms.push(await passwordRecord('friends-night', 'another-room-password')));
  relay = createRelay({ roomsFile }); relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
  const server = `ws://127.0.0.1:${relay.server.address().port}/ws`;
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  site = createServer(async (request, response) => {
    const path = normalize(join(www, decodeURIComponent(new URL(request.url, 'http://x').pathname === '/' ? 'index.html' : new URL(request.url, 'http://x').pathname)));
    if (!path.startsWith(www + sep)) { response.writeHead(404); return response.end(); }
    try { const body = await readFile(path); response.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }); response.end(body); }
    catch { response.writeHead(404); response.end(); }
  });
  site.listen(0, '127.0.0.1'); await once(site, 'listening');
  const address = `http://127.0.0.1:${site.address().port}/`;

  const channel = process.env.MOVIESYNC_BROWSER_CHANNEL ?? 'chrome';
  browser = await chromium.launch({ channel: channel === 'chromium' ? undefined : channel, args: ['--autoplay-policy=no-user-gesture-required'] });
  const phone = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    // On a phone the room list comes through the native HTTP client. A browser
    // tab would be blocked by cross-origin rules, so hand it the relay's answer.
    await page.route('**/rooms', async (route) => {
      const response = await fetch(route.request().url());
      await route.fulfill({ status: response.status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: await response.text() });
    });
    page.on('pageerror', (error) => { throw error; });
    await page.goto(address);
    await page.waitForFunction(() => document.body.dataset.loaded === 'true');
    return page;
  };
  const phase = (page, value, timeout = 20_000) => page.waitForFunction((v) => document.querySelector('#status').dataset.phase === v, value, { timeout });
  const video = (page) => page.evaluate(() => { const v = document.querySelector('#video'); return { paused: v.paused, time: v.currentTime }; });

  const chooseRoom = async (page, room) => {
    await page.waitForFunction((name) => !document.querySelector('#room').disabled && [...document.querySelector('#room').options].some((o) => o.value === name), room);
    await page.locator('#room').selectOption(room);
  };
  const a = await phone();
  assert.equal(await a.locator('#setup').isVisible(), true);

  // Before any server is set up.
  assert.equal(await a.locator('#watch-alone').isDisabled(), true);
  assert.equal(await a.locator('#choose-subtitles').isVisible(), false);
  await a.locator('#file').setInputFiles(movie);
  const srt = (name, text) => ({ name, mimeType: '', buffer: Buffer.from(`1\r\n00:00:00,000 --> 00:01:20,000\r\n${text}\r\n`) });
  await a.locator('#subtitle-files').setInputFiles({ name: 'notes.txt', mimeType: '', buffer: Buffer.from('hello') });
  await a.waitForFunction(() => /isn’t a subtitle file/.test(document.querySelector('#notice').textContent));
  await a.locator('#subtitle-files').setInputFiles(srt('MovieSync test.en.srt', 'Hello from the subtitles'));
  await a.waitForFunction(() => document.querySelector('#subtitles-label').textContent === 'Subtitles added (1)');
  assert.equal(await a.locator('#join').isDisabled(), true, 'Watching together needs a connection');
  await a.locator('#watch-alone').tap();
  await phase(a, 'solo');
  await a.waitForFunction(() => document.querySelector('#video').currentTime > 0.5);
  assert.equal(await a.locator('#player-status').isVisible(), false);
  const cue = (page) => page.evaluate(() => [...document.querySelector('#video').textTracks].find((t) => t.mode === 'showing')?.activeCues?.[0]?.text);
  await a.waitForFunction(() => [...document.querySelector('#video').textTracks].some((t) => t.activeCues?.length));
  assert.equal(await cue(a), 'Hello from the subtitles');
  console.log('PASS: a movie and its subtitles play alone, without a connection');

  const idle = (page, value) => page.waitForFunction((v) => document.querySelector('#player').classList.contains('idle') === v, value, { timeout: 6000 });
  const at = (page, x, y = 0.25) => page.touchscreen.tap(page.viewportSize().width * x, page.viewportSize().height * y);
  const showControls = async (page) => { if (await page.evaluate(() => document.querySelector('#player').classList.contains('idle'))) await at(page, 0.5); await idle(page, false); };
  await mkdir('artifacts', { recursive: true });
  await a.screenshot({ path: 'artifacts/phone-portrait.png' });
  await idle(a, true); // They fade out by themselves.
  await at(a, 0.5); await idle(a, false);
  assert.equal((await video(a)).paused, false, 'A tap only shows the controls');
  await at(a, 0.5); await idle(a, true);
  await at(a, 0.5); await idle(a, false);
  await a.locator('#play').tap(); assert.equal((await video(a)).paused, true);
  const before = (await video(a)).time;
  await at(a, 0.85); await delay(80); await at(a, 0.85); await delay(80); await at(a, 0.85);
  await delay(500);
  assert.ok(Math.abs((await video(a)).time - before - 20) < 0.5, 'Two taps skip once, a third skips again');
  await a.locator('#back').tap(); await delay(400);
  assert.ok(Math.abs((await video(a)).time - before - 10) < 0.5);
  const line = await a.locator('#seek').boundingBox();
  await a.touchscreen.tap(line.x + line.width / 2, line.y + line.height / 2);
  await a.waitForFunction(() => Math.abs(document.querySelector('#video').currentTime - 45) < 3);
  assert.equal(await a.locator('#preview').isVisible(), false);
  console.log('PASS: taps show and hide the controls, skip, and move along the timeline');

  await a.locator('#tracks').tap();
  assert.equal(await a.locator('#audio-hint').isVisible(), await a.evaluate(() => !document.querySelector('#video').audioTracks));
  assert.deepEqual(await a.locator('#subtitle-options button').allInnerTexts(), ['Off', 'English']);
  await a.locator('#player-subtitles').setInputFiles({ name: 'notes.txt', mimeType: '', buffer: Buffer.from('hello') });
  await a.waitForFunction(() => /isn’t a subtitle file/.test(document.querySelector('#subtitle-hint').textContent));
  await a.locator('#player-subtitles').setInputFiles(srt('My own.srt', 'Second file'));
  await a.waitForFunction(() => document.querySelectorAll('#subtitle-options button').length === 3);
  await a.waitForFunction(() => [...document.querySelector('#video').textTracks].some((t) => t.mode === 'showing' && t.activeCues?.[0]?.text === 'Second file'));
  assert.equal(await a.evaluate(() => { const m = document.querySelector('#tracks-menu'); return m.scrollHeight <= m.clientHeight; }), true, 'The whole menu shows');
  await a.screenshot({ path: 'artifacts/phone-menu.png' });
  await a.setViewportSize({ width: 844, height: 390 });
  const menu = await a.locator('#tracks-menu').boundingBox();
  assert.ok(menu.height > 150 && menu.y >= 0 && menu.y + menu.height <= 390, 'The menu fits a phone on its side');
  await a.screenshot({ path: 'artifacts/phone-menu-landscape.png' });
  await a.locator('#subtitle-options button', { hasText: 'Off' }).tap();
  assert.equal(await cue(a), undefined);
  await at(a, 0.1, 0.4); assert.equal(await a.locator('#tracks-menu').isVisible(), false);
  await a.screenshot({ path: 'artifacts/phone-landscape.png' });
  await a.setViewportSize({ width: 390, height: 844 });
  console.log('PASS: subtitles can be added, switched and turned off while watching');

  await a.keyboard.press(' '); assert.equal((await video(a)).paused, false);
  await a.keyboard.press('k'); assert.equal((await video(a)).paused, true);
  const start = (await video(a)).time;
  await a.keyboard.press('ArrowRight'); await a.keyboard.press('l'); await a.keyboard.press('ArrowLeft'); await delay(400);
  assert.ok(Math.abs((await video(a)).time - start - 10) < 0.5);
  await a.keyboard.press('c'); assert.equal(await a.evaluate(() => document.querySelector('#video').textTracks[0].mode), 'showing');
  await a.keyboard.press('m'); await a.locator('#mute').waitFor({ state: 'visible' });
  await a.locator('#mute').tap(); assert.equal(await a.evaluate(() => document.querySelector('#video').muted), false);
  console.log('PASS: keyboard shortcuts work');

  await a.locator('#player-leave').tap();
  await phase(a, 'idle');
  assert.equal(await a.locator('#player').isVisible(), false);
  await a.waitForFunction(() => !document.querySelector('#watch-alone').disabled);
  await a.screenshot({ path: 'artifacts/phone-home.png' });

  await a.locator('#server').fill(server);
  await a.waitForFunction(() => document.querySelector('#room').options.length === 3);
  assert.deepEqual(await a.locator('#room option').evaluateAll((options) => options.map((o) => o.value)), ['', 'friends-night', 'movie-night']);
  await chooseRoom(a, 'movie-night');
  console.log('PASS: the room list loads from the server');
  await a.locator('#secret').fill('wrong-secret-for-the-check');
  await a.locator('#save-connection').click();
  await a.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'error');
  assert.match(await a.locator('#setup-status').textContent(), /rejected this secret/);
  await a.locator('#secret').fill(secret);
  await a.locator('#save-connection').click();
  await a.waitForFunction(() => document.querySelector('#setup').hidden);
  assert.equal(await a.locator('#hero-room-name').textContent(), 'movie night');
  assert.equal(await a.locator('#hero-connection-status').isVisible(), true);
  console.log('PASS: setup checks the room password before connecting');

  await a.locator('#open-setup').click();
  await chooseRoom(a, 'friends-night');
  await a.locator('#save-connection').click();
  await a.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'error');
  assert.match(await a.locator('#setup-status').textContent(), /this room’s password/);
  await a.locator('#close-setup').click();
  console.log('PASS: switching rooms needs that room’s password');

  await a.reload(); await a.waitForFunction(() => document.body.dataset.loaded === 'true');
  assert.equal(await a.locator('#setup').isVisible(), true, 'Every launch starts disconnected');
  assert.equal(await a.locator('#server').inputValue(), `${server}`, 'The server address is remembered');
  await a.waitForFunction(() => !document.querySelector('#room').disabled);
  assert.equal(await a.locator('#room').inputValue(), '', 'No room is chosen automatically');
  assert.equal(await a.locator('#join').isDisabled(), true);
  assert.equal(await a.evaluate(() => JSON.stringify(localStorage).includes('mobile-smoke-private-secret')), false, 'The password is never stored');
  await chooseRoom(a, 'movie-night');
  await a.locator('#secret').fill(secret);
  await a.locator('#save-connection').click();
  await a.waitForFunction(() => document.querySelector('#setup').hidden);
  await a.locator('#open-setup').click();
  await a.locator('#copy-invite').click();
  await a.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'ok');
  const invite = await a.evaluate(() => navigator.clipboard.readText());
  assert.match(invite, /^moviesync1\./);
  await a.locator('#close-setup').click();
  const b = await phone();
  await b.locator('#invite').fill(invite);
  await b.locator('#save-connection').click();
  await b.waitForFunction(() => document.querySelector('#setup').hidden);
  console.log('PASS: relaunching remembers only the server, and an invite code sets up the second phone');

  for (const page of [a, b]) {
    assert.equal(await page.locator('#join').isDisabled(), true);
    await page.locator('#file').setInputFiles(movie);
    assert.equal(await page.locator('#featured-title').textContent(), 'MovieSync test');
    await page.locator('#join').click();
  }
  await phase(a, 'connected'); await phase(b, 'connected');
  assert.equal(await a.locator('#video').isVisible(), true);
  assert.equal(await a.locator('#mismatch').isVisible(), false);
  console.log('PASS: both phones open the movie and join the room');

  await delay(2000);
  await a.locator('#play').tap();
  await b.waitForFunction(() => !document.querySelector('#video').paused, undefined, { timeout: 10_000 });
  // Quick skips all count, even while earlier ones are still being shared.
  await delay(1500);
  for (let i = 0; i < 3; i++) { await a.locator('#forward').tap(); await delay(350); }
  await b.waitForFunction(() => document.querySelector('#video').currentTime > 30, undefined, { timeout: 10_000 });
  await delay(1500);
  assert.ok((await video(a)).time > 30, 'Quick skips are not undone');
  await a.evaluate(() => { document.querySelector('#video').currentTime = 15; });
  await b.waitForFunction(() => { const v = document.querySelector('#video'); return !v.paused && v.currentTime > 14 && v.currentTime < 25; }, undefined, { timeout: 10_000 });
  await delay(2000);
  const [left, right] = [await video(a), await video(b)];
  assert.ok(Math.abs(left.time - right.time) < 1, `Phones drifted apart: ${left.time} vs ${right.time}`);
  await showControls(b); await b.locator('#play').tap();
  await a.waitForFunction(() => document.querySelector('#video').paused, undefined, { timeout: 10_000 });
  await a.waitForFunction(() => /^Paused · 0:[12]\d \/ 1:30$/.test(document.querySelector('#playback').textContent));
  console.log('PASS: play, seek and pause on either phone stay in sync');

  await a.locator('#player-leave').tap();
  await phase(a, 'idle'); await phase(b, 'waiting');
  assert.equal(await a.locator('#video').isVisible(), false);
  assert.equal(await a.locator('#join').isEnabled(), true);
  console.log('PASS: Leave stops the movie, and the partner waits');
} finally {
  await browser?.close(); await relay?.close();
  if (site) await new Promise((done) => site.close(done));
  await rm(folder, { recursive: true, force: true });
}
