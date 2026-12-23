import { positionAt } from './protocol.js';

// All player operations are awaited by one polling loop; remote commands cannot
// race local polling and accidentally publish themselves back to the relay.
export class SyncEngine {
  constructor({ player, send, now = Date.now, log = console.log }) {
    Object.assign(this, { player, send, now, log });
    // How long a player's reported state can lag behind commands. Zero means it
    // never does, so quick successive actions by the viewer all count.
    this.settleMs = player.settleMs ?? 1000;
    this.offset = 0;
    this.bestRtt = Infinity;
    this.state = null;
    this.previous = null;
    this.suppressUntil = 0;
    this.pendingSince = null;
    this.force = true;
  }
  clock(sentAt, serverTime, receivedAt = this.now()) {
    const rtt = receivedAt - sentAt;
    if (rtt < 0 || rtt > 5000) return;
    if (rtt <= this.bestRtt + 20) {
      this.bestRtt = Math.min(rtt, this.bestRtt);
      this.offset = serverTime - (sentAt + receivedAt) / 2;
    }
  }
  reset() { this.state = null; this.previous = null; this.pendingSince = null; this.force = true; this.bestRtt = Infinity; }
  receive(state) {
    if (!this.state || state.revision >= this.state.revision) {
      this.state = state;
      if (this.pendingSince !== null && state.revision > this.pendingRevision) this.pendingSince = null;
    }
  }
  async tick() {
    const observedAt = this.now();
    const actual = await this.player.status();
    const now = this.now();
    // The sample was taken during the player's round trip, approximately halfway.
    const sampledAt = (observedAt + now) / 2;
    if (actual.duration <= 0) throw new Error('No playable movie is loaded.');
    if (this.itemId !== undefined && actual.itemId !== this.itemId) throw new Error('The movie changed during playback.');
    this.itemId = actual.itemId;
    if (!this.state) { this.previous = { ...actual, at: sampledAt }; return actual; }
    if (this.pendingSince !== null) {
      if (now - this.pendingSince > 5000) throw new Error('Relay stopped acknowledging controls. Reconnecting.');
      // Keep the published sample when the player is exact, so anything the
      // viewer does while waiting is still noticed afterwards.
      if (this.settleMs) this.previous = { ...actual, at: sampledAt };
      return actual;
    }
    const previous = this.previous;
    if (previous && !this.force && now >= this.suppressUntil) {
      const expected = previous.position + (previous.playing ? (sampledAt - previous.at) / 1000 * previous.rate : 0);
      const jumped = Math.abs(actual.position - expected) > 1.5;
      const toggled = actual.playing !== previous.playing;
      if (jumped || toggled) {
        this.pendingSince = now;
        this.pendingRevision = this.state.revision;
        this.log(`Shared ${jumped ? 'seek' : actual.playing ? 'play' : 'pause'} at ${actual.position.toFixed(1)}s`);
        this.send({ type: 'control', action: jumped ? 'seek' : actual.playing ? 'play' : 'pause',
          playing: actual.playing, position: actual.position, baseRevision: this.state.revision });
        this.previous = { ...actual, at: sampledAt };
        return actual;
      }
    }
    const target = Math.min(actual.duration, positionAt(this.state, sampledAt + this.offset));
    const drift = target - actual.position;
    let changed = false;
    let repositioned = false;
    const remoteChanged = this.appliedRevision !== this.state.revision;
    if (this.force || actual.playing !== this.state.playing || Math.abs(drift) > 1 || (!this.state.playing && Math.abs(drift) > 0.3)) {
      // Pause while seeking, then recalculate the target after the command latency.
      await this.player.pause();
      await this.player.rate(1);
      await this.player.seek(Math.min(actual.duration, positionAt(this.state, this.now() + this.offset)));
      if (this.state.playing) await this.player.play();
      changed = true;
      repositioned = true;
      this.log(`Synced: ${this.state.playing ? 'playing' : 'paused'} at ${target.toFixed(1)}s`);
    } else {
      const rate = this.state.playing && Math.abs(drift) > 0.2 ? (drift > 0 ? 1.03 : 0.97) : 1;
      if (Math.abs(actual.rate - rate) > 0.005) { await this.player.rate(rate); changed = true; }
    }
    if (repositioned || remoteChanged) this.suppressUntil = this.now() + this.settleMs;
    this.appliedRevision = this.state.revision;
    this.force = false;
    // Re-sample after commands so the next poll compares against their result.
    this.previous = { ...(changed ? await this.player.status() : actual), at: changed ? this.now() : sampledAt };
    return actual;
  }
}
