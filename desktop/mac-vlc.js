import { spawn } from 'node:child_process';
import { access, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import net from 'node:net';

export class VlcPlayer {
  constructor({ port, password }) {
    this.url = `http://127.0.0.1:${port}/requests/status.json`;
    this.authorization = `Basic ${Buffer.from(`:${password}`).toString('base64')}`;
  }
  async request(command, val) {
    const url = new URL(this.url);
    if (command) url.searchParams.set('command', command);
    if (val !== undefined) url.searchParams.set('val', String(val));
    const response = await fetch(url, {
      headers: { Authorization: this.authorization }, signal: AbortSignal.timeout(2500), redirect: 'error',
    });
    if (!response.ok) throw new Error(`VLC HTTP returned ${response.status}`);
    return response.json();
  }
  async status() {
    const data = await this.request();
    const duration = Number(data.length);
    this.duration = duration;
    const fraction = Number(data.position);
    return {
      playing: data.state === 'playing',
      position: duration > 0 && Number.isFinite(fraction) ? fraction * duration : Number(data.time || 0),
      duration, rate: Number(data.rate || 1), stopped: data.state === 'stopped',
      itemId: data.currentplid,
    };
  }
  play() { return this.request('pl_forceresume'); }
  pause() { return this.request('pl_forcepause'); }
  async seek(seconds) {
    if (!(this.duration > 0)) await this.status();
    if (!(this.duration > 0)) throw new Error('Cannot seek without a loaded movie.');
    // VLC 3's time parser reads "12.345" as 345 seconds. Its percentage
    // parser supports decimals, so use that to preserve fractional seconds.
    return this.request('seek', `${Math.min(100, Math.max(0, seconds) / this.duration * 100).toFixed(7)}%`);
  }
  rate(value) { return this.request('rate', value); }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function openVlc(file, { resources = '/Applications', signal, onExit }) {
  const binary = join(resources, 'VLC.app', 'Contents', 'MacOS', 'VLC');
  signal?.throwIfAborted();
  const info = await stat(file);
  if (!info.isFile()) throw new Error('The movie path must point to a file.');
  await access(binary).catch(() => {
    throw new Error('VLC unavailable');
  });
  const port = await freePort();
  const password = randomBytes(24).toString('hex');
  signal?.throwIfAborted();
  const player = new VlcPlayer({ port, password });
  const child = spawn(binary, [
    '--ignore-config', '--no-metadata-network-access',
    '--extraintf=http', '--http-host=127.0.0.1', `--http-port=${port}`,
    `--http-password=${password}`, '--play-and-exit', '--no-loop', '--no-repeat', '--start-paused', '--no-video-title-show', file,
  ], { stdio: 'ignore', detached: true });
  let launchError;
  child.once('error', () => { launchError = new Error('VLC unavailable'); });
  // After startup only the viewer's explicit Stop action should end VLC.
  const detach = () => {
    child.removeListener('exit', onExit);
    child.unref();
  };
  const close = () => {
    detach();
    if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
  };
  signal?.addEventListener('abort', close, { once: true });
  try {
    const deadline = Date.now() + 15000;
    let pausedSince = 0;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) break;
      try {
        const status = await player.status();
        // VLC can briefly report paused before its decoder starts playback.
        if (!status.duration || status.stopped || status.playing) {
          pausedSince = 0;
          if (status.playing) await player.pause();
        } else {
          pausedSince ||= Date.now();
          if (Date.now() - pausedSince >= 1000) {
            await player.seek(0);
            if (child.exitCode !== null || child.signalCode !== null || signal.aborted) break;
            child.once('exit', onExit);
            return { player, close, detach, media: { duration: status.duration, size: info.size } };
          }
        }
      } catch { pausedSince = 0; } // HTTP is unavailable while VLC starts.
      await delay(150, undefined, { signal });
    }
    throw new Error('VLC startup failed');
  } catch (error) { close(); throw error; }
  finally { signal?.removeEventListener('abort', close); }
}
