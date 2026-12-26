import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectionStore, decodeInvite, encodeInvite, testConnection } from '../desktop/settings.js';
import { createRelay } from '../src/server.js';

const connection = { server: 'wss://relay.example.com', room: 'movie-night', secret: 'private-test-secret' };
// Stands in for Electron's safeStorage, which uses the operating system's keystore.
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
  decryptString: (bytes) => Buffer.from(bytes.toString().slice(7), 'hex').toString(),
};

test('invite codes round-trip a validated connection and reject anything else', () => {
  const code = encodeInvite(connection);
  assert.match(code, /^moviesync1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeInvite(`  ${code}\n`), { ...connection, server: 'wss://relay.example.com/ws' });
  assert.throws(() => decodeInvite('hello'), /invite code/);
  assert.throws(() => decodeInvite('moviesync1.!!!'), /incomplete/);
  const unsafe = `moviesync1.${Buffer.from(JSON.stringify({ ...connection, server: 'ws://relay.example.com' })).toString('base64url')}`;
  assert.throws(() => decodeInvite(unsafe), /wss:\/\//);
});

test('saved settings keep the secret encrypted and can be cleared', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'moviesync-settings-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = new ConnectionStore({ file: join(folder, 'connection.json'), safeStorage });
  assert.equal(await store.load(), null);
  await store.save(connection);
  assert.equal((await readFile(store.file, 'utf8')).includes(connection.secret), false);
  assert.deepEqual(await store.load(), { ...connection, server: 'wss://relay.example.com/ws' });
  await assert.rejects(store.save({ ...connection, secret: 'short' }), /16–512/);
  await store.clear();
  assert.equal(await store.load(), null);
  const insecure = new ConnectionStore({ file: store.file, platform: 'win32', safeStorage: { ...safeStorage, isEncryptionAvailable: () => false } });
  await assert.rejects(insecure.save(connection), /securely/);
});

test('Linux without a keyring falls back to basic protection and remembers it', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'moviesync-settings-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let basic = false;
  const linuxStorage = { ...safeStorage, isEncryptionAvailable: () => basic, setUsePlainTextEncryption: (value) => { basic = value; } };
  const store = new ConnectionStore({ file: join(folder, 'connection.json'), safeStorage: linuxStorage, platform: 'linux' });
  await store.save(connection);
  assert.equal(store.protection, 'basic');
  assert.equal((await readFile(store.file, 'utf8')).includes(connection.secret), false);
  basic = false;
  const reopened = new ConnectionStore({ file: store.file, safeStorage: linuxStorage, platform: 'linux' });
  assert.equal((await reopened.load()).secret, connection.secret);
  assert.equal(reopened.protection, 'basic');
  assert.equal(basic, true, 'Loading switches to basic protection before decrypting');
  const keyring = new ConnectionStore({ file: join(folder, 'keyring.json'), safeStorage, platform: 'linux' });
  await keyring.save(connection);
  assert.equal(keyring.protection, 'system');
});

test('connection check accepts the right secret without creating a room', async (t) => {
  const relay = createRelay({ secret: connection.secret });
  relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
  t.after(() => relay.close());
  const server = `ws://127.0.0.1:${relay.server.address().port}/ws`;
  await testConnection({ server, secret: connection.secret });
  assert.equal(relay.rooms.size, 0);
  await assert.rejects(testConnection({ server, secret: 'another-secret-value' }), /rejected this secret/);
  await assert.rejects(testConnection({ server: 'ws://127.0.0.1:9/ws', secret: connection.secret }), /Couldn’t reach/);
});


test('public room details can be read without decrypting the saved password', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'moviesync-address-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'connection.json');
  await new ConnectionStore({ file, safeStorage }).save(connection);
  const blockedStorage = new Proxy({}, { get() { throw new Error('Keychain must not be accessed at startup'); } });
  const store = new ConnectionStore({ file, safeStorage: blockedStorage });
  assert.deepEqual(await store.profile(), { server: 'wss://relay.example.com/ws', room: connection.room });
  await store.clear();
  assert.equal(await store.profile(), null);
});
