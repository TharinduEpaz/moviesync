import { stat } from 'node:fs/promises';
import { hasAudioTrack } from './media.js';

export const UNSUPPORTED = 'Unsupported movie format';
export const UNSUPPORTED_SOUND = 'Unsupported movie sound';

// Sends commands to the player in the app's window and waits for its answers.
// Playback is driven from the main process so the room's password and the
// relay connection never reach the page.
export class PlayerBridge {
  constructor(send) { this.send = send; this.pending = new Map(); this.nextId = 1; }
  call(command, input, { timeout = 2500, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const id = this.nextId++;
      const finish = (error, value) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        error ? reject(error) : resolve(value);
      };
      const abort = () => finish(signal.reason);
      const timer = setTimeout(() => finish(new Error('The player stopped responding.')), timeout);
      signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(id, finish);
      try { this.send({ id, command, input }); } catch (error) { finish(error); }
    });
  }
  reply({ id, error, value } = {}) { this.pending.get(id)?.(error ? new Error(String(error)) : null, value); }
}

// What the sync engine controls: the player in the app's window.
export class AppPlayer {
  // A desktop <video> element reports its new state at once, so the sync engine
  // doesn't need to wait before trusting what it sees.
  settleMs = 0;
  constructor(bridge) { this.bridge = bridge; }
  status() { return this.bridge.call('status'); }
  play() { return this.bridge.call('play'); }
  pause() { return this.bridge.call('pause'); }
  seek(seconds) { return this.bridge.call('seek', seconds); }
  rate(value) { return this.bridge.call('rate', value); }
}

// Opens a movie, paused, in the app's window.
export async function openMovie(file, { bridge, source, signal, audio }) {
  const { size } = await stat(file);
  let stopAudio;
  const close = async () => {
    stopAudio?.();
    await bridge.call('close').catch(() => {});
  };
  try {
    const opened = await bridge.call('open', { ...await source(file), size }, { timeout: 45_000, signal });
    if (!opened.supported) throw new Error(UNSUPPORTED);
    // Without this check, sound the app can't decode would just be missing.
    if (!opened.audio && await hasAudioTrack(file)) {
      if (!audio) throw new Error(UNSUPPORTED_SOUND);
      stopAudio = await audio(file, signal);
    }
    signal.throwIfAborted();
    return { player: new AppPlayer(bridge), close, media: { duration: opened.duration, size } };
  } catch (error) { await close(); throw error; }
}
