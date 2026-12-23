import { createPlayerView, clock } from './src/player-view.js';

const api = window.moviesync;
const $ = (id) => document.getElementById(id);
let movies = [];
let selectedMovie = localStorage.getItem('movie') || '';
let state = { phase: 'idle' };
let connection = null;
let defaultServer = '';
let roomsLoading = false;
let roomRequest = 0;
let roomTimer;
const ready = () => Boolean(connection);
let busy = true;
const device = /^Mac/.test(navigator.platform) ? 'Mac' : 'computer';
document.body.classList.toggle('mac', device === 'Mac');
if (device !== 'Mac') document.querySelector('.titlebar').hidden = true; // Other systems draw their own title bar.
const basicProtection = 'Connected. This computer has no password keyring, so your secret is stored with basic protection only. Anyone who can read your files could recover it.';
const active = () => !['idle', 'error'].includes(state.phase);
function notice(message) { $('notice').textContent = message; $('notice').hidden = !message; }
function movieTitle(name) { return name.split('/').pop().replace(/\.[^.]+$/, '').replace(/[._]+/g, ' '); }
function controls() {
  $('hero-room-name').textContent = connection ? connection.room.replace(/-/g, ' ') : 'BETTER TOGETHER';
  $('hero-connection-status').hidden = !connection;
  $('featured-title').textContent = selectedMovie ? movieTitle(selectedMovie) : 'Your next movie night.';
  $('featured-description').textContent = selectedMovie
    ? 'Tonight’s pick. Have your partner choose the same movie, then settle in and watch together.'
    : 'Your favorite movies. Your favorite person. Pick something to watch and we’ll keep you in sync.';
  $('join').disabled = busy || active() || !ready() || !selectedMovie;
  $('open-setup').disabled = busy || active();
  for (const id of ['save-connection', 'copy-invite', 'forget-connection']) $(id).disabled = busy || active();
  $('room').disabled = busy || active() || roomsLoading || !$('room').options.length || !$('server').value.trim();
  $('save-connection').disabled ||= !$('invite').value.trim() && (roomsLoading || !$('room').value);
  $('watch-alone').disabled = busy || active() || !selectedMovie;
  $('join').hidden = $('watch-alone').hidden = active(); $('leave').hidden = !active();
  $('leave').disabled = busy || state.phase === 'stopping';
  $('leave').textContent = state.phase === 'opening' ? 'Cancel' : state.phase === 'stopping' ? 'Closing…' : state.solo ? 'Stop watching' : 'Leave movie night';
  $('refresh').disabled = busy || active();
  for (const radio of document.querySelectorAll('input[name=movie]')) radio.disabled = busy || active();
}
function renderMovies() {
  const fragment = document.createDocumentFragment();
  for (const movie of movies) {
    const label = document.createElement('label'); label.className = 'movie-option';
    const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'movie'; radio.value = movie.name;
    radio.checked = selectedMovie === movie.name;
    radio.addEventListener('change', () => { selectedMovie = movie.name; localStorage.setItem('movie', selectedMovie); controls(); });
    label.title = movie.name;
    const art = document.createElement('span'); art.className = 'movie-art'; art.setAttribute('aria-hidden', 'true');
    const kicker = document.createElement('span'); kicker.className = 'card-kicker';
    const mark = document.createElement('span'); mark.className = 'card-mark'; mark.textContent = 'M';
    const kind = document.createElement('span'); kind.textContent = 'YOUR COLLECTION'; kicker.append(mark, kind);
    const title = document.createElement('span'); title.className = 'card-title'; title.textContent = movieTitle(movie.name);
    art.append(kicker, title);
    const caption = document.createElement('span'); caption.className = 'card-caption';
    const format = document.createElement('span'); format.textContent = `${movie.name.split('.').pop().toUpperCase()} · On your ${device}`;
    const selection = document.createElement('span'); selection.className = 'selection-mark'; selection.setAttribute('aria-hidden', 'true');
    caption.append(format, selection);
    radio.setAttribute('aria-label', movie.name);
    label.append(radio, art, caption); fragment.append(label);
  }
  $('movie-list').replaceChildren(fragment); $('empty').hidden = movies.length !== 0;
  $('movie-count').textContent = movies.length ? `(${movies.length})` : '';
  controls();
}
async function refresh() {
  movies = await api.listMovies();
  if (!movies.some((movie) => movie.name === selectedMovie)) selectedMovie = movies.length === 1 ? movies[0].name : '';
  renderMovies();
}
const view = createPlayerView({
  onLeave: () => action(() => api.stop()),
  onFailure: () => action(async () => { await api.stop(); notice('The movie stopped because part of the file couldn’t be played.'); }),
});
function stateChanged(next) {
  state = next;
  const labels = { idle: 'Ready when you are', opening: 'Opening your movie…', connecting: 'Getting movie night ready…', waiting: 'Waiting for your partner',
    connected: 'You’re both here', solo: 'Watching alone', reconnecting: 'Reconnecting…', stopping: state.solo ? 'Closing your movie…' : 'Leaving movie night…', error: 'Let’s try that again' };
  const details = { idle: 'Your movie plays right here in MovieSync.', opening: state.solo ? 'Just a moment.' : 'We’ll start it paused, ready for you both.', connecting: 'Just a moment.',
    waiting: 'Ask your partner to open MovieSync and choose their copy.', connected: 'Press play on either side. You’ll stay in sync.',
    solo: 'Nothing is shared. Choose Watch together when your partner is ready.',
    reconnecting: 'We’ll bring you back together automatically.', stopping: 'Closing your movie.', error: 'Choose your movie and try again.' };
  $('status').dataset.phase = state.phase; $('status-label').textContent = labels[state.phase] || 'Ready';
  $('session-detail').textContent = details[state.phase] || '';
  $('playback').hidden = !state.playback || !active();
  $('playback').textContent = state.playback ? `${state.playback.playing ? 'Playing' : 'Paused'} · ${clock(state.playback.position)} / ${clock(state.playback.duration)}` : '';
  $('mismatch').hidden = !state.warning; $('mismatch').textContent = state.warning || '';
  if (state.error) notice(state.error);
  view.update({ visible: active() && state.opened, title: movieTitle(state.movie || ''), phase: state.phase, solo: state.solo === true,
    status: labels[state.phase] || '', warning: state.warning || '' });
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
    const names = await api.listRooms(server);
    if (request !== roomRequest) return;
    roomOptions(names, selected);
    $('room-status').textContent = names.length ? '' : 'No rooms available. Ask the server owner to create one.';
  } catch (error) {
    if (request !== roomRequest) return;
    $('room-status').textContent = error.message;
  } finally { if (request === roomRequest) { roomsLoading = false; controls(); } }
}
function updatePasswordHint() {
  const sameRoom = connection && $('server').value.trim() === connection.server && $('room').value === connection.room;
  $('secret').placeholder = sameRoom ? 'Saved. Leave empty to keep it.' : 'Enter this room’s password';
}
function openSetup() {
  $('setup').hidden = false;
  $('invite').value = ''; $('secret').value = '';
  $('server').value = connection?.server || defaultServer;
  roomOptions(connection ? [connection.room] : [], connection?.room);
  void refreshRooms();
  updatePasswordHint();
  $('copy-invite').hidden = $('close-setup').hidden = !connection;
  $('forget-connection').hidden = connection?.source !== 'saved';
  setupStatus(connection ? `Connected to ${connection.server}, room ${connection.room}.` : '');
  ($('setup').querySelector('input:not([value])') || $('invite')).focus();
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
  setupStatus('Checking the connection…');
  connection = await api.saveConnection({ invite: $('invite').value, server: $('server').value, room: $('room').value, secret: $('secret').value });
  $('secret').value = ''; $('invite').value = '';
  $('setup').hidden = true; notice('');
  if (connection.protection === 'basic') notice(basicProtection);
}));
$('copy-invite').addEventListener('click', () => setupAction(async () => {
  await api.copyInvite();
  setupStatus('Invite code copied. Send it to your partner privately: it contains your secret.', 'ok');
}));
$('forget-connection').addEventListener('click', () => setupAction(async () => {
  if (!confirm('Forget this connection? You’ll need the invite code or secret to connect again.')) return;
  connection = await api.forgetConnection();
  openSetup();
}));
$('refresh').addEventListener('click', () => action(refresh));
$('open-folder').addEventListener('click', () => action(() => api.openMovies()));
const watch = (solo) => action(async () => {
  notice(''); localStorage.setItem('movie', selectedMovie);
  await api.start(selectedMovie, { solo });
});
$('join').addEventListener('click', () => watch(false));
$('watch-alone').addEventListener('click', () => watch(true));
$('leave').addEventListener('click', () => action(() => api.stop()));
window.addEventListener('focus', () => { if (!active() && !busy) action(refresh); });
api.onPlayerCommand(view.command);
api.onState(stateChanged);
(async () => {
  try {
    const data = await api.init(); connection = data.connection; defaultServer = data.defaultServer || '';
    if (device !== 'Mac') {
      document.querySelector('.hero-note').textContent = 'Same movie on both computers. One shared moment.';
      document.querySelector('footer span').textContent = 'Your movies stay on your computer.';
    }
    $('version').textContent = `MovieSync ${data.version}`; stateChanged(data.state);
    if (!connection) openSetup();
    await refresh();
  } catch (error) { notice(error.message); }
  finally { busy = false; document.body.dataset.loaded = 'true'; controls(); }
})();
