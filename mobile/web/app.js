import { Capacitor, CapacitorHttp, SystemBars } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Clipboard } from '@capacitor/clipboard';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { decodeInvite, encodeInvite, validateConnection } from '../../src/connection.js';
import { testConnection } from './agent.js';
import { fetchJson, listRooms } from './rooms.js';
import { createPlayerView, clock } from '../../src/player-view.js';
import { MAX_SUBTITLE_BYTES, nameSubtitle, toVtt } from '../../src/subtitles.js';
import { MobileSession } from './session.js';
import { ConnectionStore } from './store.js';

const $ = (id) => document.getElementById(id);
const platform = Capacitor.getPlatform();
const store = new ConnectionStore({ preferences: Preferences });
const view = createPlayerView({
  touch: true,
  onLeave: () => action(() => session.stop()),
  onFailure: () => action(async () => { await session.stop(); notice('The movie stopped because part of the file couldn’t be played.'); }),
});
// What the session controls: the on-screen player. It reports its new state at
// once, so the sync engine can share quick skips without waiting in between.
const player = Object.assign(Object.create(view.player), { open: view.load, close: view.close, settleMs: 0 });
const session = new MobileSession({
  player,
  emit: stateChanged,
  keepAwake: { on: () => KeepAwake.keepAwake(), off: () => KeepAwake.allowSleep() },
});
// On a phone, ask for the room list natively: the relay doesn't send the
// cross-origin headers a web view's fetch() would need.
const getJson = Capacitor.isNativePlatform()
  ? async (url, timeout) => {
    const { status, data } = await CapacitorHttp.get({ url, connectTimeout: timeout, readTimeout: timeout, disableRedirects: true, responseType: 'json' });
    return { status, data: typeof data === 'string' ? JSON.parse(data) : data };
  }
  : fetchJson;
let state = { ...session.state };
let connection = null; // { server, room, secret } after Connect, kept in memory only.
let defaultServer = '';
let movie = null; // { name, url, size, file, subtitles }
let busy = true;
let watching = false; // The player is on screen.
let roomsLoading = false;
let roomRequest = 0;
let roomTimer;
const active = () => !['idle', 'error'].includes(state.phase);

function notice(message) { $('notice').textContent = message; $('notice').hidden = !message; }
function movieTitle(name) { return name.split('/').pop().replace(/\.[^.]+$/, '').replace(/[._]+/g, ' '); }
function controls() {
  $('hero-room-name').textContent = connection ? connection.room.replace(/-/g, ' ') : 'BETTER TOGETHER';
  $('hero-connection-status').hidden = !connection;
  $('featured-title').textContent = movie ? movieTitle(movie.name) : 'Your next movie night.';
  $('featured-description').textContent = movie
    ? 'Tonight’s pick. Watch it alone, or have your partner choose the same movie and watch together.'
    : 'Your favorite movies. Your favorite person. Pick something to watch and we’ll keep you in sync.';
  $('join').disabled = busy || active() || !connection || !movie;
  $('watch-alone').disabled = busy || active() || !movie;
  $('join').hidden = $('watch-alone').hidden = active(); $('leave').hidden = !active();
  $('leave').disabled = busy || state.phase === 'stopping';
  $('leave').textContent = state.phase === 'opening' ? 'Cancel' : state.phase === 'stopping' ? 'Closing…' : state.solo ? 'Stop watching' : 'Leave movie night';
  const chooseLocked = busy || active();
  $('file').disabled = chooseLocked;
  $('choose').setAttribute('aria-disabled', String(chooseLocked));
  $('choose').hidden = active();
  $('choose-label').textContent = movie ? 'Change movie' : 'Choose movie';
  $('choose-subtitles').hidden = active() || !movie;
  $('choose-subtitles').setAttribute('aria-disabled', String(chooseLocked)); $('subtitle-files').disabled = chooseLocked;
  $('subtitles-label').textContent = movie?.subtitles.length ? `Subtitles added (${movie.subtitles.length})` : 'Add subtitles';
  $('open-setup').disabled = busy || active();
  for (const id of ['save-connection', 'copy-invite', 'forget-connection']) $(id).disabled = busy || active();
  $('room').disabled = busy || active() || roomsLoading || !$('room').options.length || !$('server').value.trim();
  $('save-connection').disabled ||= !$('invite').value.trim() && (roomsLoading || !$('room').value);
}
// Phones go full screen while the player is open. Coming back from another app
// can bring the system bars back.
function systemBars() {
  if (Capacitor.isNativePlatform()) (watching ? SystemBars.hide() : SystemBars.show()).catch(() => {});
}
function stateChanged(next) {
  state = next;
  const labels = { idle: 'Ready when you are', opening: 'Opening your movie…', connecting: 'Getting movie night ready…', waiting: 'Waiting for your partner',
    connected: 'You’re both here', solo: 'Watching alone', reconnecting: 'Reconnecting…', stopping: state.solo ? 'Closing your movie…' : 'Leaving movie night…', error: 'Let’s try that again' };
  const details = { idle: 'Your movie plays right here in MovieSync.', opening: state.solo ? 'Just a moment.' : 'We’ll start it paused, ready for you both.', connecting: 'Just a moment.',
    waiting: 'Ask your partner to open MovieSync and choose their copy.', connected: 'Press play on either device. You’ll stay in sync.',
    solo: 'Nothing is shared. Choose Watch together when your partner is ready.',
    reconnecting: 'We’ll bring you back together automatically.', stopping: 'Closing your movie.', error: 'Choose your movie and try again.' };
  $('status').dataset.phase = state.phase; $('status-label').textContent = labels[state.phase] || 'Ready';
  $('session-detail').textContent = details[state.phase] || '';
  $('playback').hidden = !state.playback || !active();
  $('playback').textContent = state.playback ? `${state.playback.playing ? 'Playing' : 'Paused'} · ${clock(state.playback.position)} / ${clock(state.playback.duration)}` : '';
  $('mismatch').hidden = !state.warning; $('mismatch').textContent = state.warning || '';
  if (state.error) notice(state.error);
  const visible = active() && state.opened === true;
  view.update({ visible, title: movie ? movieTitle(movie.name) : '', phase: state.phase, solo: state.solo === true,
    status: labels[state.phase] || '', warning: state.warning || '' });
  if (visible !== watching) { watching = visible; systemBars(); }
  controls();
}
async function action(work) {
  if (busy) return;
  busy = true; controls();
  try { await work(); } catch (error) { notice(error.message); }
  finally { busy = false; controls(); }
}
function setupStatus(message, tone = '') { $('setup-status').textContent = message; $('setup-status').dataset.tone = tone; }
function roomOptions(names, selected = '', placeholder = 'Choose a room') {
  const options = [new Option(placeholder, '')];
  for (const name of names) options.push(new Option(name.replace(/-/g, ' '), name));
  $('room').replaceChildren(...options);
  $('room').value = names.includes(selected) ? selected : '';
}
async function refreshRooms() {
  clearTimeout(roomTimer);
  const request = ++roomRequest;
  const server = $('server').value.trim();
  const selected = $('room').value;
  $('room-status').textContent = '';
  if (!server) { roomsLoading = false; roomOptions([], '', 'Enter a server address first'); controls(); return; }
  roomsLoading = true; controls();
  $('room-status').textContent = 'Loading rooms…';
  try {
    const names = await listRooms(server, { get: getJson });
    if (request !== roomRequest) return;
    roomOptions(names, selected);
    $('room-status').textContent = names.length ? '' : 'No rooms available. Ask the server owner to create one.';
  } catch (error) {
    if (request !== roomRequest) return;
    $('room-status').textContent = error.message;
  } finally { if (request === roomRequest) { roomsLoading = false; controls(); } }
}
function sameRoom() {
  if (!connection || $('room').value !== connection.room) return false;
  try { return validateConnection({ server: $('server').value, room: connection.room, secret: connection.secret }).server === connection.server; }
  catch { return false; }
}
function updatePasswordHint() {
  $('secret').placeholder = sameRoom() ? 'Saved. Leave empty to keep it.' : 'Enter this room’s password';
}
function openSetup() {
  $('setup').hidden = false;
  $('invite').value = ''; $('secret').value = '';
  $('server').value = connection?.server || defaultServer;
  roomOptions(connection ? [connection.room] : [], connection?.room);
  void refreshRooms();
  updatePasswordHint();
  $('copy-invite').hidden = $('close-setup').hidden = !connection;
  $('forget-connection').hidden = !connection && !defaultServer;
  setupStatus(connection ? `Connected to ${connection.server}, room ${connection.room}.` : '');
  $('setup').scrollIntoView({ block: 'nearest' });
}
async function setupAction(work) {
  if (busy) return;
  busy = true; controls();
  try { await work(); } catch (error) { setupStatus(error.message, 'error'); }
  finally { busy = false; controls(); }
}

$('open-setup').addEventListener('click', () => { if ($('setup').hidden) openSetup(); else $('setup').hidden = true; });
$('server').addEventListener('input', () => {
  ++roomRequest; clearTimeout(roomTimer); roomsLoading = false;
  roomOptions([], '', $('server').value.trim() ? 'Choose a room' : 'Enter a server address first');
  $('room-status').textContent = ''; updatePasswordHint(); controls();
  roomTimer = setTimeout(refreshRooms, 400);
});
$('server').addEventListener('change', refreshRooms);
$('room').addEventListener('change', () => { $('secret').value = ''; updatePasswordHint(); controls(); });
$('invite').addEventListener('input', controls);
$('close-setup').addEventListener('click', () => { $('setup').hidden = true; });
$('save-connection').addEventListener('click', () => setupAction(async () => {
  let next;
  if ($('invite').value.trim()) next = decodeInvite($('invite').value);
  else {
    // An empty password keeps the current one, but only for the same room.
    const secret = $('secret').value || (sameRoom() ? connection.secret : '');
    if (!secret) throw new Error('Enter this room’s password, or paste an invite code.');
    next = validateConnection({ server: $('server').value, room: $('room').value, secret });
  }
  setupStatus('Checking the connection…');
  await testConnection(next);
  defaultServer = await store.saveServer(next.server);
  connection = next;
  session.connection = connection;
  $('secret').value = ''; $('invite').value = '';
  $('setup').hidden = true; notice('');
}));
$('copy-invite').addEventListener('click', () => setupAction(async () => {
  await Clipboard.write({ string: encodeInvite(connection) });
  setupStatus('Invite code copied. Send it to your partner privately: it contains your secret.', 'ok');
}));
$('forget-connection').addEventListener('click', () => setupAction(async () => {
  if (!confirm('Forget this connection? You’ll need the server address and room password to connect again.')) return;
  await store.clear();
  connection = null; session.connection = null; defaultServer = '';
  openSetup();
}));
$('file').addEventListener('change', () => {
  const file = $('file').files?.[0];
  $('file').value = '';
  if (!file) return;
  if (movie) for (const { url } of [movie, ...movie.subtitles]) URL.revokeObjectURL(url);
  // The picked file plays straight from the phone's storage; nothing is uploaded.
  movie = { name: file.name, size: file.size, url: URL.createObjectURL(file), file, subtitles: [] };
  notice('');
  controls();
});
// Reads a subtitle file the person picked. The last one added is shown.
async function readSubtitle(file) {
  const invalid = () => new Error('That isn’t a subtitle file MovieSync can use. Choose an .srt or .vtt file.');
  if (file.size > MAX_SUBTITLE_BYTES) throw invalid();
  const text = toVtt(new Uint8Array(await file.arrayBuffer()));
  if (!text.includes('-->')) throw invalid();
  const named = nameSubtitle(file.name, movie.name) ?? { label: movieTitle(file.name), language: '' };
  const subtitle = { ...named, url: URL.createObjectURL(new Blob([text], { type: 'text/vtt' })), selected: true };
  for (const other of movie.subtitles) other.selected = false;
  movie.subtitles.push(subtitle);
  return subtitle;
}
function pickedFiles(input) { const files = [...input.files]; input.value = ''; return files; }
// Not limited by type: phones often don't recognise .srt files and would grey them out.
$('subtitle-files').addEventListener('change', (event) => {
  const files = pickedFiles(event.target);
  void action(async () => { notice(''); for (const file of files) await readSubtitle(file); });
});
$('player-subtitles').addEventListener('change', async (event) => {
  const [file] = pickedFiles(event.target);
  if (!file) return;
  try {
    const subtitle = await readSubtitle(file);
    if (watching) view.addSubtitle(subtitle);
  } catch (error) { view.subtitleHint(error.message); }
});
const watch = (solo) => action(async () => { notice(''); session.start(movie, { solo }); });
$('join').addEventListener('click', () => watch(false));
$('watch-alone').addEventListener('click', () => watch(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden && watching) systemBars(); });
$('leave').addEventListener('click', () => action(() => session.stop()));

(async () => {
  try {
    $('version').textContent = `MovieSync ${globalThis.MOVIESYNC_VERSION ?? ''}`.trim();
    $('format-hint').textContent = platform === 'ios'
      ? 'Same movie on both devices. iPhone and iPad play MP4, MOV and M4V files. In the picker, choose Browse or Choose File to use your original copy.'
      : 'Same movie on both devices. MP4 works everywhere; most MKV and WebM files play on Android too.';
    // Like the desktop app, every launch starts disconnected with the server remembered.
    try { defaultServer = await store.loadServer(); } catch { defaultServer = ''; }
    stateChanged({ ...session.state });
    openSetup();
  } catch (error) { notice(error.message); }
  finally { busy = false; document.body.dataset.loaded = 'true'; controls(); }
})();
