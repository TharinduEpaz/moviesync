import { runAgent } from '../src/agent.js';
import { resolveMovieFile } from '../src/movies.js';
import { playAlone } from '../src/solo.js';
import { validateConnection } from './config.js';
import { UNSUPPORTED, UNSUPPORTED_SOUND } from './app-player.js';

const readableError = (message) => ({
  'Invalid room secret': 'The server rejected your secret. Check your connection settings.',
  'Invalid room password': 'The server rejected this room’s password. Check your connection settings.',
  'Room already has two viewers': `You’re already watching on two ${process.platform === 'darwin' ? 'Macs' : 'computers'}. Close the other session and try again.`,
  [UNSUPPORTED]: 'MovieSync can’t play this movie’s format. Try an MP4 copy (H.264 video, AAC sound).',
  [UNSUPPORTED_SOUND]: 'MovieSync can’t play this movie’s sound, which is probably Dolby or DTS. Try a copy with AAC sound.',
  'Server is full': 'Movie night is busy. Please try again shortly.',
}[message] || 'Could not open your movie. Please try again or choose another file.');

export class DesktopSession {
  constructor({ emit, connection = null, open, agent = runAgent, resolveFile = resolveMovieFile }) {
    Object.assign(this, { emit, open, agent, resolveFile });
    this.connection = connection ? validateConnection(connection) : null;
    this.state = { phase: 'idle', peers: 0, warning: '', error: '', playback: null };
    this.active = null;
  }
  update(patch) { Object.assign(this.state, patch); this.emit({ ...this.state }); }
  start(input) {
    if (this.active) throw new Error('Leave the current session before starting another.');
    const solo = input?.solo === true; // Watching alone needs no server or room.
    if (!solo && !this.connection) throw new Error('Set up the connection first.');
    const config = this.connection;
    if (typeof input?.movie !== 'string' || !input.movie) throw new Error('Choose a movie first.');
    const record = { controller: new AbortController(), close: null, task: null, solo };
    this.active = record;
    this.update({ phase: 'opening', peers: 0, warning: '', error: '', playback: null, movie: input.movie, activity: '', opened: false, solo });
    record.task = this.watch(record, config, input.movie);
    return { ...this.state };
  }
  async watch(record, config, movie) {
    const { signal } = record.controller;
    try {
      const file = await this.resolveFile(movie);
      signal.throwIfAborted();
      const { player, close, media } = await this.open(file, { signal });
      record.close = close;
      if (signal.aborted) return;
      this.update({ opened: true });
      if (record.solo) {
        await playAlone({ player, signal, onStart: () => this.update({ phase: 'solo' }), onPlayback: (playback) => this.update({ playback }) });
        return;
      }
      await this.agent({ url: config.server, room: config.room, secret: config.secret, player, media, signal,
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
      await record.close?.();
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
