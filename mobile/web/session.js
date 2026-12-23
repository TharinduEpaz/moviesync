import { runAgent } from './agent.js';
import { playAlone } from '../../src/solo.js';

const readableError = (message) => ({
  'Invalid room secret': 'The server rejected your secret. Check your connection settings.',
  'Invalid room password': 'The server rejected this room’s password. Check your connection settings.',
  'Try again shortly': 'Movie night is busy. Please try again shortly.',
  'Room already has two viewers': 'Two people are already watching in this room. Close the other session and try again.',
  'Server is full': 'Movie night is busy. Please try again shortly.',
  'This device can’t play that movie file.': 'This phone can’t play that movie file. Try an MP4 or MOV copy of the same release on both devices.',
  'The movie took too long to open.': 'The movie took too long to open. Please try again.',
}[message] || 'Could not open your movie. Please try again or choose another file.');

// The phone's counterpart of desktop/session.js. Phases and events match, so
// the screens read the same on every device.
export class MobileSession {
  constructor({ emit, player, agent = runAgent, keepAwake = { on: async () => {}, off: async () => {} } }) {
    Object.assign(this, { emit, player, agent, keepAwake });
    this.connection = null;
    this.state = { phase: 'idle', peers: 0, warning: '', error: '', playback: null };
    this.active = null;
  }
  update(patch) { Object.assign(this.state, patch); this.emit({ ...this.state }); }
  // movie: { name, url, size, subtitles } for a file the person picked.
  // Watching alone (solo) needs no server or room.
  start(movie, { solo = false } = {}) {
    if (this.active) throw new Error('Leave the current session before starting another.');
    if (!solo && !this.connection) throw new Error('Set up the connection first.');
    if (!movie?.url || !(movie.size > 0)) throw new Error('Choose a movie first.');
    const record = { controller: new AbortController(), task: null, solo };
    this.active = record;
    this.update({ phase: 'opening', peers: 0, warning: '', error: '', playback: null, movie: movie.name, activity: '', opened: false, solo });
    record.task = this.watch(record, this.connection, movie);
    return { ...this.state };
  }
  async watch(record, config, movie) {
    const { signal } = record.controller;
    try {
      const media = await this.player.open(movie.url, { size: movie.size, signal, subtitles: movie.subtitles });
      signal.throwIfAborted();
      this.update({ opened: true });
      await this.keepAwake.on().catch(() => {});
      if (record.solo) {
        await playAlone({ player: this.player, signal, onStart: () => this.update({ phase: 'solo' }), onPlayback: (playback) => this.update({ playback }) });
        return;
      }
      await this.agent({ url: config.server, room: config.room, secret: config.secret, player: this.player, media, signal,
        log: (message) => {
          if (message.startsWith('Shared ') || message.startsWith('Synced:')) this.update({ activity: message });
        },
        onEvent: (event) => {
          if (signal.aborted) return;
          switch (event.type) {
            case 'connecting': this.update({ phase: 'connecting', peers: 0 }); break;
            case 'joined': this.update({ phase: 'waiting' }); break;
            case 'peers': this.update({ phase: event.count === 2 ? 'connected' : 'waiting', peers: event.count }); break;
            case 'warning': this.update({ warning: 'Your copies look different. Please choose the same movie version.' }); break;
            case 'disconnected': this.update({ phase: 'reconnecting', peers: 0 }); break;
            case 'playback': this.update({ playback: event }); break;
          }
        },
      });
    } catch (error) {
      if (!signal.aborted) this.update({ phase: 'error', error: readableError(error.message) });
    } finally {
      this.player.close();
      await this.keepAwake.off().catch(() => {});
      if (this.active === record) {
        this.active = null;
        if (this.state.phase !== 'error') this.update({ phase: 'idle', peers: 0, playback: null });
      }
    }
  }
  async stop() {
    const active = this.active;
    if (!active) { this.update({ phase: 'idle', error: '', peers: 0, playback: null }); return; }
    this.update({ phase: 'stopping' });
    active.controller.abort();
    await active.task;
  }
}
