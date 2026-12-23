// Drives a <video> element for the shared SyncEngine, on phones and in the
// desktop app.

function waitFor(video, events, timeout) {
  return new Promise((resolve, reject) => {
    const done = (error) => {
      clearTimeout(timer);
      for (const name of events) video.removeEventListener(name, ok);
      video.removeEventListener('error', fail);
      error ? reject(error) : resolve();
    };
    const ok = () => done();
    const fail = () => done(new Error('This device can’t play that movie file.'));
    const timer = setTimeout(() => done(new Error('The movie took too long to open.')), timeout);
    for (const name of events) video.addEventListener(name, ok, { once: true });
    video.addEventListener('error', fail, { once: true });
  });
}

export class VideoPlayer {
  constructor(video) {
    this.video = video;
    this.itemId = 0;
  }
  // Loads a movie, paused at the start, and returns what the relay needs to
  // compare it with the other viewer's copy.
  async open(source, { size, signal } = {}) {
    const { video } = this;
    this.itemId += 1;
    video.preload = 'auto';
    video.playsInline = true;
    video.src = source;
    const loaded = waitFor(video, ['loadedmetadata'], 30_000);
    video.load();
    const abort = () => video.removeAttribute('src');
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await loaded;
      signal?.throwIfAborted();
      if (!(video.duration > 0) || !Number.isFinite(video.duration)) throw new Error('This device can’t play that movie file.');
      video.pause();
      await this.seek(0);
      return { duration: video.duration, size };
    } finally { signal?.removeEventListener('abort', abort); }
  }
  close() {
    const { video } = this;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  async status() {
    const { video } = this;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    return {
      playing: !video.paused && !video.ended,
      position: video.currentTime,
      duration,
      rate: video.playbackRate,
      stopped: !video.currentSrc,
      itemId: this.itemId,
    };
  }
  async play() {
    // play() can wait for buffering; the sync loop shouldn't hang on it.
    const started = this.video.play();
    await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 1500))]).catch((error) => {
      if (error?.name !== 'AbortError') throw new Error('The movie couldn’t start playing.');
    });
  }
  async pause() { this.video.pause(); }
  async seek(seconds) {
    const { video } = this;
    if (!(video.duration > 0)) throw new Error('Cannot seek without a loaded movie.');
    const target = Math.min(video.duration, Math.max(0, seconds));
    if (Math.abs(video.currentTime - target) < 0.01) return;
    const seeked = waitFor(video, ['seeked'], 1500).catch(() => {});
    video.currentTime = target;
    await seeked;
  }
  async rate(value) {
    this.video.playbackRate = value;
    // Keep the voices at their normal pitch while catching up or slowing down.
    this.video.preservesPitch = true;
  }
}
