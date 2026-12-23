import { WebSocket } from 'ws';
import { setTimeout as delay } from 'node:timers/promises';
import { SyncEngine } from './sync.js';

export async function runAgent({ url, room, secret, player, media, signal, log = console.log, onEvent = () => {} }) {
  let retries = 0;
  while (!signal.aborted) {
    onEvent({ type: 'connecting' });
    let fatal;
    const ws = new WebSocket(url, { maxPayload: 8192, handshakeTimeout: 10_000 });
    const engine = new SyncEngine({ player, log, send: (message) => {
      if (ws.readyState !== WebSocket.OPEN) throw new Error('Relay disconnected.');
      ws.send(JSON.stringify(message));
    } });
    let joined = false;
    let pendingState;
    let lastPong = Date.now();
    let pingTimer;
    let peers;
    const abort = () => ws.terminate();
    signal.addEventListener('abort', abort, { once: true });
    const ended = new Promise((resolve) => {
      ws.on('error', () => {});
      ws.once('close', (code, reason) => {
        if ([4002, 4003, 4008, 4009].includes(code)) fatal = new Error(reason.toString());
        resolve();
      });
    });
    ws.once('open', async () => {
      try {
        const initial = await player.status();
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'join', room, secret, media, initial }));
      } catch (error) { log(error.message); ws.terminate(); }
    });
    ws.on('message', (raw) => {
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'joined') {
          joined = true; retries = 0;
          onEvent({ type: 'joined', room });
          log(`Joined ${room}. Play, pause and seek are shared.`);
          const ping = () => {
            if (Date.now() - lastPong > 15_000) return ws.terminate();
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', sentAt: Date.now() }));
          };
          ping(); pingTimer = setInterval(ping, 2000);
        } else if (message.type === 'pong') {
          lastPong = Date.now(); engine.clock(message.sentAt, message.serverTime);
        } else if (message.type === 'state') {
          pendingState = message.state;
          if (message.peers !== peers) {
            peers = message.peers;
            onEvent({ type: 'peers', count: peers });
            log(peers === 2 ? 'Both viewers are connected.' : 'Waiting for the other viewer…');
          }
        } else if (message.type === 'warning') {
          log(`Warning: ${message.message}`);
          onEvent({ type: 'warning', message: message.message });
        }
      } catch { ws.close(4002, 'Invalid relay response'); }
    });
    try {
      while (!signal.aborted && ws.readyState !== WebSocket.CLOSED && ws.readyState !== WebSocket.CLOSING) {
        if (joined) {
          if (pendingState) { engine.receive(pendingState); pendingState = null; }
          const playback = await engine.tick();
          onEvent({ type: 'playback', playing: playback.playing, position: playback.position, duration: playback.duration });
        }
        await delay(300, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) log(`Connection interrupted: ${error.message}`);
      ws.terminate();
    } finally {
      clearInterval(pingTimer);
      signal.removeEventListener('abort', abort);
      ws.terminate();
      await ended;
      await player.rate(1).catch(() => {});
    }
    if (fatal) throw fatal;
    if (signal.aborted) break;
    const backoff = Math.min(10_000, 500 * 2 ** retries++);
    onEvent({ type: 'disconnected', retryIn: backoff });
    log(`Relay disconnected. Retrying in ${(backoff / 1000).toFixed(1)}s…`);
    await delay(backoff, undefined, { signal }).catch(() => {});
  }
}
