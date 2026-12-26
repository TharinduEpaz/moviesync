import { app, BrowserWindow, ipcMain, protocol, net, shell, Menu, powerSaveBlocker, safeStorage, clipboard } from 'electron';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listMovies, moviesDirectory } from './library.js';
import { loadServer, validateConnection } from './config.js';
import { DesktopSession } from './session.js';
import { ConnectionStore, decodeInvite, encodeInvite, testConnection, listRooms } from './settings.js';
import { openVlc } from './mac-vlc.js';
import { PlayerBridge, openMovie } from './app-player.js';
import { audioFallback } from './audio.js';
import { serveFile } from './media.js';
import { findSubtitles, readSubtitles } from './subtitles.js';

const directory = dirname(fileURLToPath(import.meta.url));
const appUrl = 'moviesync://app/index.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'moviesync', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
let window;
let session;
// The one movie the page may load, under an address that changes every time.
let openMedia = null;
let store;
let savedProfile = null;
let defaultServer = '';
let shuttingDown = false;
let sleepBlocker;
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (profile) app.setPath('userData', profile);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(boot).catch(() => app.quit());
}
function connectionSummary() {
  const connection = session?.connection;
  if (!connection) return null;
  const url = new URL(connection.server); url.pathname = '/';
  const summary = { server: url.href.replace(/\/$/, ''), room: connection.room, source: 'saved' };
  // Tell people when the secret couldn't use the system keyring (some Linux desktops).
  if (store?.protection === 'basic') summary.protection = 'basic';
  return summary;
}
function broadcast(state) {
  if (['idle', 'error'].includes(state.phase)) {
    if (sleepBlocker !== undefined && powerSaveBlocker.isStarted(sleepBlocker)) powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = undefined;
  } else if (sleepBlocker === undefined) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  if (window && !window.isDestroyed()) window.webContents.send('session:update', state);
}
function handle(name, action) {
  ipcMain.handle(name, async (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== appUrl) {
      return { ok: false, error: 'Please reopen MovieSync and try again.' };
    }
    try { return { ok: true, value: await action(...args) }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
}
async function publishMovie(file) {
  const id = randomUUID();
  const subtitles = await findSubtitles(file);
  openMedia = { id, file, subtitles };
  return { url: `/media/${id}/movie`, subtitles: subtitles.map(({ label, language }, index) => ({ url: `/media/${id}/${index}`, label, language })) };
}
async function boot() {
  app.setName('MovieSync');
  if (!app.isPackaged) {
    try { process.loadEnvFile(join(directory, '..', '.env')); } catch { /* Development only. */ }
  }
  // A saved profile is only a candidate until the relay verifies it.
  store = new ConnectionStore({ file: join(app.getPath('userData'), 'connection.json'), safeStorage });
  try { savedProfile = await store.profile(); }
  catch { console.warn('MovieSync: saved connection settings could not be read.'); }
  if (!defaultServer) {
    try { defaultServer = await loadServer({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: join(directory, '..') }); }
    catch { /* People can enter a server address in setup. */ }
  }
  const mac = process.platform === 'darwin';
  const bridge = mac ? null : new PlayerBridge((message) => {
    if (!window || window.isDestroyed()) throw new Error('The window is closed.');
    window.webContents.send('player:command', message);
  });
  const audio = mac ? null : audioFallback(bridge, handle, () => session.audioFailed());
  session = new DesktopSession({ emit: broadcast, connection: null,
    open: mac ? (file, options) => openVlc(file, { ...options, resources: app.isPackaged ? process.resourcesPath : undefined })
      : (file, options) => openMovie(file, { ...options, bridge, audio, source: publishMovie }) });
  const resources = new Map([['/index.html', 'index.html'], ['/styles.css', 'styles.css'], ['/renderer.js', 'renderer.js'], ['/icon.svg', 'icon.svg'],
    ...['player-view.js', 'player.css', 'video-player.js'].map((name) => [`/src/${name}`, `../src/${name}`])]);
  protocol.handle('moviesync', async (request) => {
    const url = new URL(request.url);
    const [, area, id, track] = url.pathname.split('/');
    if (url.hostname === 'app' && area === 'media') {
      const media = openMedia?.id === id ? openMedia : null;
      try {
        if (media && track === 'movie') return await serveFile(media.file, request);
        const subtitles = media?.subtitles[Number(track)];
        if (subtitles) return new Response(await readSubtitles(subtitles.file), { headers: { 'Content-Type': 'text/vtt; charset=utf-8' } });
      } catch { /* The file was moved or can't be read. */ }
      return new Response('Not found', { status: 404 });
    }
    const resource = url.hostname === 'app' ? resources.get(url.pathname) : null;
    if (!resource) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(join(directory, resource)).href);
  });
  // The secret never crosses into the renderer: it can be replaced or copied
  // inside an invite code (by the main process), but not read back.
  handle('app:init', () => ({ state: session.state, version: app.getVersion(), connection: connectionSummary(), savedProfile, defaultServer }));
  handle('settings:rooms', (server) => listRooms(server));
  handle('settings:save', async (input) => {
    if (session.active) throw new Error('Leave movie night before changing the connection.');
    let next;
    if (typeof input?.invite === 'string' && input.invite.trim()) next = decodeInvite(input.invite);
    else {
      const secret = typeof input?.secret === 'string' ? input.secret : '';
      if (!secret) {
        const target = validateConnection({ server: input?.server, room: input?.room, secret: 'connection-discovery' });
        const matches = (profile) => profile?.server === target.server && profile.room === target.room;
        if (matches(savedProfile)) {
          const saved = session.connection || await store.load().catch(() => null);
          if (!matches(saved)) throw new Error('Couldn’t unlock the saved password. Enter it again or disconnect.');
          await testConnection(saved).catch((error) => {
            if (error.code === 'AUTH_REJECTED') throw new Error('The saved password was rejected. Enter the current room password.');
            throw error;
          });
          session.connection = saved;
          return connectionSummary();
        }
        throw new Error('Enter this room’s password, or paste an invite code.');
      }
      next = validateConnection({ server: input?.server, room: input?.room, secret });
    }
    await testConnection(next);
    session.connection = await store.save(next);
    savedProfile = { server: next.server, room: next.room };
    return connectionSummary();
  });
  handle('settings:copy-invite', () => {
    if (!session.connection) throw new Error('Set up the connection first.');
    clipboard.writeText(encodeInvite(session.connection));
  });
  handle('settings:forget', async () => {
    if (session.active) throw new Error('Leave movie night before changing the connection.');
    await store.clear();
    session.connection = null;
    savedProfile = null;
    return connectionSummary();
  });
  handle('movies:list', async () => {
    try { return await listMovies(); }
    catch { throw new Error('Could not open your Movies folder. Please check MovieSync’s file access and try again.'); }
  });
  handle('movies:open', async () => {
    try {
      await mkdir(moviesDirectory(), { recursive: true });
      const error = await shell.openPath(moviesDirectory());
      if (error) throw new Error(error);
    } catch { throw new Error('Could not open your Movies folder. Please try again.'); }
  });
  handle('session:start', (input) => {
    const solo = input?.solo === true;
    if (!solo && !session.connection) throw new Error('Set up the connection first.');
    if (typeof input?.movie !== 'string' || !input.movie || input.movie.length > 4096) throw new Error('Choose a movie first.');
    return session.start({ movie: input.movie, solo });
  });
  if (bridge) handle('player:reply', (reply) => bridge.reply(reply));
  handle('session:rejoin', () => session.rejoin());
  handle('session:stop', (keepPlaying) => session.stop({ keepPlaying: keepPlaying === true }));
  Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'darwin' ? [
    { label: 'MovieSync', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] },
  ] : [
    // Windows and Linux have no app menu, so About and Quit live under File and Help.
    { label: 'File', submenu: [{ role: 'quit', label: 'Exit' }] },
    { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    { label: 'Help', submenu: [{ role: 'about' }] },
  ]));
  createWindow();
  app.on('activate', () => { if (window && !window.isDestroyed()) window.show(); else createWindow(); });
}
function createWindow() {
  window = new BrowserWindow({
    width: 960, height: 820, minWidth: 500, minHeight: 600, show: false,
    title: 'MovieSync', backgroundColor: '#141414',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : { autoHideMenuBar: true }),
    webPreferences: { preload: join(directory, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      // Chromium pauses or slows hidden pages, which would pause your partner too.
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
      enableBlinkFeatures: 'AudioVideoTracks' }, // Lists a movie's audio languages.
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, target) => { if (target !== appUrl) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'fullscreen'));
  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => { if (!shuttingDown) { event.preventDefault(); app.quit(); } });
  window.loadURL(appUrl);
}
app.on('before-quit', (event) => {
  if (shuttingDown || !session) return;
  event.preventDefault(); shuttingDown = true;
  session.stop({ keepPlaying: true }).finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
