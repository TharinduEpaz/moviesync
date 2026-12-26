import { app, utilityProcess } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { UNSUPPORTED_SOUND } from './app-player.js';

export function audioFallback(bridge, handle, onFailure) {
  let active;
  handle('audio:sync', ({ id, position, speed, running, volume, jumped }) => {
    if (id !== active?.id || !active || !Number.isFinite(position) || position < 0 || position > 604800 ||
        !Number.isFinite(volume) || volume < 0 || volume > 1 || !Number.isFinite(speed) || speed < 0.25 || speed > 4) return;
    active.child.postMessage({ type: 'sync', position, speed, running: !!running, volume, jumped: !!jumped });
  });
  return async (file, signal) => {
    signal.throwIfAborted();
    const id = randomUUID();
    const child = utilityProcess.fork(join(import.meta.dirname, 'libvlc.cjs'), [], { serviceName: 'MovieSync Audio' });
    let ready = false, closed = false, exited = false;
    const close = () => {
      if (closed) return;
      closed = true;
      if (active?.id === id) active = null;
      if (exited) return;
      child.postMessage({ type: 'close' });
      const timer = setTimeout(() => child.kill(), 1500);
      child.once('exit', () => clearTimeout(timer));
    };
    try {
      await new Promise((resolve, reject) => {
        const fail = () => reject(new Error(UNSUPPORTED_SOUND));
        const timeout = setTimeout(() => { cleanup(); fail(); }, 15000);
        const abort = () => { cleanup(); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        const cleanup = () => { clearTimeout(timeout); signal.removeEventListener('abort', abort); };
        child.once('exit', () => {
          exited = true;
          cleanup();
          if (!closed && ready && !signal.aborted) onFailure();
          else fail();
        });
        child.once('message', (message) => {
          cleanup();
          if (message.type !== 'ready') return fail();
          ready = true;
          resolve();
        });
        child.once('spawn', () => !closed && child.postMessage({ type: 'open', file, resources: app.isPackaged ? process.resourcesPath : null }));
      });
      signal.throwIfAborted();
      active = { id, child };
      await bridge.call('audio', id, { signal });
      return close;
    } catch (error) { close(); throw error; }
  };
}
