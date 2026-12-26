import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { createRelay } from '../src/server.js';
import { initializeRooms, editRooms, passwordRecord } from '../src/rooms.js';
import { decodeInvite } from '../desktop/settings.js';

const profile = await mkdtemp(join(tmpdir(), 'moviesync-ui-'));
const secret = 'desktop-ui-smoke-secret';
const roomsFile = join(profile, 'rooms.json');
await initializeRooms(roomsFile, { name: 'movie-night', password: secret });
await editRooms(roomsFile, async (rooms) => rooms.push(await passwordRecord('friends-night', 'another-room-password')));
const relay = createRelay({ roomsFile });
relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
const server = `ws://127.0.0.1:${relay.server.address().port}`;
let application;
// No built-in configuration, so the app starts as a fresh install would.
const env = { ...process.env, MOVIESYNC_CLIENT_CONFIG: join(profile, 'none.json'), ROOM_SECRET: '' };
async function launch() {
  const options = { args: [resolve('.'), `--user-data-dir=${profile}`], env };
  if (process.env.MOVIESYNC_APP_BINARY) { options.executablePath = process.env.MOVIESYNC_APP_BINARY; options.args = [`--user-data-dir=${profile}`]; }
  application = await electron.launch(options);
  const page = await application.firstWindow();
  await page.waitForFunction(() => document.body.dataset.loaded === 'true');
  return page;
}
try {
  let page = await launch();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  assert.equal(await page.title(), 'MovieSync');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
  assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), profile);
  const data = await page.evaluate(() => window.moviesync.init());
  assert.deepEqual(Object.keys(data).sort(), ['connection', 'defaultServer', 'savedProfile', 'state', 'version']);
  assert.equal(data.connection, null);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.moviesync).sort()),
    ['copyInvite', 'forgetConnection', 'init', 'listMovies', 'listRooms', 'onPlayerCommand', 'onState', 'openMovies', 'rejoin', 'saveConnection', 'start', 'stop']);
  assert.equal(await page.locator('#setup').isVisible(), true, 'A fresh install opens connection setup');
  assert.equal(await page.locator('#join').isDisabled(), true);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/setup.png' });
  console.log('PASS: fresh install opens connection setup');

  await page.locator('#server').fill(server);
  await page.waitForFunction(() => !document.querySelector('#room').disabled && document.querySelector('#room').options.length === 3);
  assert.deepEqual(await page.locator('#room option').evaluateAll((options) => options.map((o) => o.value)), ['', 'friends-night', 'movie-night']);
  await page.locator('#room').selectOption('movie-night');
  console.log('PASS: room dropdown loads names from the selected server');
  await page.locator('#secret').fill('wrong-secret-value-123');
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'error');
  assert.match(await page.locator('#setup-status').innerText(), /rejected this secret/);
  await page.locator('#secret').fill(secret);
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup').hidden);
  assert.equal(relay.rooms.size, 0, 'Checking the connection must not create a room');
  console.log('PASS: wrong secret is rejected, right secret connects without joining a room');

  const saved = await readFile(join(profile, 'connection.json'), 'utf8');
  assert.equal(saved.includes(secret), false, 'The secret is stored encrypted');
  const { protection, ...summary } = await page.evaluate(() => window.moviesync.init().then((value) => value.connection));
  assert.deepEqual(summary, { server, room: 'movie-night', source: 'saved' });
  // Only Linux without a keyring (as on CI) falls back to basic protection, and says so.
  if (process.platform === 'linux' && protection === 'basic') assert.match(await page.locator('#notice').innerText(), /basic protection/);
  else assert.equal(protection, undefined);
  assert.equal((await page.content()).includes(secret), false, 'The secret never reaches the page');
  await page.locator('#open-setup').click();
  await page.waitForFunction(() => !document.querySelector('#room').disabled);
  assert.equal(await page.locator('#room').inputValue(), 'movie-night');
  assert.equal(await page.locator('#secret').inputValue(), '');
  await page.locator('#copy-invite').click();
  await page.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'ok');
  const invite = await application.evaluate(({ clipboard }) => clipboard.readText());
  await application.evaluate(({ clipboard }) => clipboard.clear());
  assert.deepEqual(decodeInvite(invite), { server: `${server}/ws`, room: 'movie-night', secret });
  console.log('PASS: secret stored encrypted, never shown, and shared through an invite code');
  await page.locator('#room').selectOption('friends-night');
  assert.match(await page.locator('#secret').getAttribute('placeholder'), /this room/);
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'error');
  assert.match(await page.locator('#setup-status').innerText(), /this room’s password/);
  await page.locator('#room').selectOption('movie-night');
  console.log('PASS: switching rooms requires that room’s password');

  await page.locator('#refresh').click();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.deepEqual(errors, []);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/desktop.png', fullPage: true });
  await page.evaluate(() => { location.href = 'https://example.com'; });
  await page.waitForTimeout(200); assert.equal(page.url(), 'moviesync://app/index.html');
  console.log('PASS: refresh, isolated renderer, blocked remote navigation');

  await application.close();
  page = await launch();
  assert.equal(await page.locator('#setup').isVisible(), false);
  assert.equal(await page.locator('#hero-room-name').textContent(), 'movie night');
  assert.equal(await page.locator('#hero-connection-status').isVisible(), true);
  assert.equal(relay.rooms.size, 0);
  assert.equal(await readFile(join(profile, 'connection.json'), 'utf8'), saved);
  assert.equal(JSON.stringify(await page.evaluate(() => window.moviesync.init())).includes(secret), false);
  console.log('PASS: restart verifies the saved room without taking a viewer slot');

  await application.close();
  const port = relay.server.address().port;
  await new Promise(resolve => relay.server.close(resolve));
  page = await launch();
  assert.equal(await page.locator('#hero-connection-status').isVisible(), false);
  assert.equal(await page.locator('#room').inputValue(), 'movie-night');
  assert.equal(await readFile(join(profile, 'connection.json'), 'utf8'), saved);
  relay.server.listen(port, '127.0.0.1'); await once(relay.server, 'listening');
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup').hidden);
  console.log('PASS: offline startup retains credentials for a retry without retyping');

  await application.close();
  const newPassword = 'changed-room-password';
  await editRooms(roomsFile, async rooms => {
    rooms[rooms.findIndex(room => room.name === 'movie-night')] = await passwordRecord('movie-night', newPassword);
  });
  page = await launch();
  assert.equal(await page.locator('#hero-connection-status').isVisible(), false);
  assert.match(await page.locator('#setup-status').innerText(), /saved password was rejected/);
  await page.locator('#secret').fill(newPassword);
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup').hidden);
  await application.close();
  page = await launch();
  assert.equal(await page.locator('#hero-connection-status').isVisible(), true);
  console.log('PASS: a changed password requires an update and is remembered after restart');
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#disconnect').click();
  await page.waitForFunction(() => document.querySelector('#forget-connection').hidden && !document.querySelector('#setup').hidden);
  await assert.rejects(readFile(join(profile, 'connection.json')), { code: 'ENOENT' });
  await application.close();
  page = await launch();
  assert.equal(await page.locator('#setup').isVisible(), true);
  assert.equal(await page.locator('#hero-connection-status').isVisible(), false);
  assert.equal((await page.evaluate(() => window.moviesync.init())).savedProfile, null);
  console.log('PASS: disconnect clears credentials across restarts');
} finally { await application?.close(); await relay.close(); await rm(profile, { recursive: true, force: true }); }
