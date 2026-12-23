import { VideoPlayer } from './video-player.js';

const $ = (id) => document.getElementById(id);
const HIDE_AFTER = 3000;
const SKIP = 10;
const MARKUP = `
  <video id="video" playsinline></video>
  <div id="player-spinner" class="player-spinner" hidden></div>
  <div id="player-flash" class="player-flash" aria-hidden="true"></div>
  <div class="player-top">
    <button id="player-leave" type="button" aria-label="Leave movie night" title="Leave movie night"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg></button>
    <div id="player-status" class="status" role="status" data-phase="idle"><span class="dot"></span><span id="player-status-label"></span></div>
  </div>
  <div id="player-warning" class="notice player-warning" role="alert" hidden></div>
  <div class="player-bottom">
    <div class="player-timeline">
      <div class="player-track">
        <div id="preview" class="player-preview" hidden><video id="preview-video" muted playsinline preload="metadata"></video><span id="preview-time"></span></div>
        <input id="seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="Seek">
      </div>
      <span id="remaining"></span>
    </div>
    <div class="player-buttons">
      <button id="play" type="button" aria-label="Play"><svg class="icon-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg><svg class="icon-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg></button>
      <button id="back" type="button" aria-label="Back 10 seconds" title="Back 10 seconds" class="skip"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V1L6.5 5.5 12 10V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg><span aria-hidden="true">10</span></button>
      <button id="forward" type="button" aria-label="Forward 10 seconds" title="Forward 10 seconds" class="skip"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V1l5.5 4.5L12 10V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z"/></svg><span aria-hidden="true">10</span></button>
      <div class="player-volume">
        <button id="mute" type="button" aria-label="Mute"><svg class="icon-sound" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9zM16.5 12A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg><svg class="icon-muted" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9zM21 9.4 19.6 8 17 10.6 14.4 8 13 9.4l2.6 2.6L13 14.6l1.4 1.4 2.6-2.6 2.6 2.6 1.4-1.4-2.6-2.6z"/></svg></button>
        <input id="volume" type="range" min="0" max="1" step="0.01" value="1" aria-label="Volume">
      </div>
      <span id="player-title" class="player-title"></span>
      <button id="tracks" type="button" aria-label="Audio and subtitles" title="Audio and subtitles" aria-haspopup="true" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-3v4l-5-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm1 6v2h4v-2zm6 0v2h8v-2zm-6 3v2h8v-2zm10 0v2h4v-2z"/></svg></button>
      <button id="fullscreen" type="button" aria-label="Full screen" title="Full screen"><svg class="icon-enter" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z"/></svg><svg class="icon-exit" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4h2v6H4V8h4zM14 4h2v4h4v2h-6zM4 14h6v6H8v-4H4zM14 14h6v2h-4v4h-2z"/></svg></button>
    </div>
    <div id="tracks-menu" class="tracks-menu" hidden>
      <div><h3>Audio</h3><div id="audio-options" role="menu" aria-label="Audio"></div><p id="audio-hint" hidden>This device always plays the movie’s main audio track.</p></div>
      <div><h3>Subtitles</h3><div id="subtitle-options" role="menu" aria-label="Subtitles"></div><label id="add-subtitles" class="add-subtitles" hidden>Add a subtitle file…<input id="player-subtitles" type="file"></label><p id="subtitle-hint"></p></div>
    </div>
  </div>
`;

export function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const pad = (value) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  return hours ? `${hours}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}` : `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

// The full-window player, shared by the desktop and phone apps. It fills the
// page's empty #player section. Buttons act on the video directly: the sync
// engine notices the change and shares it with the partner. `touch` selects the
// phone layout, where the app itself always fills the screen.
export function createPlayerView({ onLeave, onFailure, touch = false }) {
  const root = $('player');
  root.innerHTML = MARKUP;
  root.classList.toggle('touch', touch);
  const video = $('video');
  const preview = $('preview-video');
  const seek = $('seek');
  const volume = $('volume');
  const player = new VideoPlayer(video);
  let opening = null;
  let visible = false;
  let scrubbing = false;
  let hideTimer;
  let clickTimer;
  let subtitle = null; // The chosen text track.
  let source = '';
  let previewTarget = null;

  // --- Commands from the main process ---
  function whenDecodable(signal) {
    // Metadata can load for video this computer can't decode (some HEVC, for
    // example). Only a decoded frame proves it plays.
    if (video.readyState >= 2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const events = new AbortController();
      const done = (error) => { events.abort(); clearTimeout(timer); error ? reject(error) : resolve(); };
      const timer = setTimeout(() => done(new Error('No picture')), 15_000);
      video.addEventListener('loadeddata', () => done(), { signal: events.signal });
      video.addEventListener('error', () => done(new Error('No picture')), { signal: events.signal });
      signal.addEventListener('abort', () => done(signal.reason), { signal: events.signal });
    });
  }
  // Loads a movie, paused at the start.
  async function load(url, { size, signal, subtitles = [] } = {}) {
    reset();
    const media = await player.open(url, { size, signal });
    source = url;
    seek.max = media.duration;
    for (const item of subtitles) addSubtitle(item);
    renderTracks();
    return media;
  }
  async function open({ url, size, subtitles }) {
    close();
    const attempt = opening = new AbortController();
    try {
      const { duration } = await load(url, { size, subtitles, signal: attempt.signal });
      await whenDecodable(attempt.signal);
      if (!video.videoWidth) return { supported: false };
      return { supported: true, duration, audio: video.audioTracks ? video.audioTracks.length > 0 : true };
    } catch { return { supported: false }; }
    finally { if (opening === attempt) opening = null; }
  }
  function reset() {
    player.close();
    video.replaceChildren();
    preview.removeAttribute('src'); preview.load(); preview.hidden = true;
    source = ''; subtitle = null; scrubbing = false; previewTarget = null;
  }
  function close() { opening?.abort(); opening = null; reset(); }
  function command(name, input) {
    switch (name) {
      case 'open': return open(input);
      case 'close': return close();
      case 'status':
        if (video.error) throw new Error('Playback failed.');
        return player.status();
      case 'play': case 'pause': case 'seek': case 'rate': return player[name](input);
      default: throw new Error('Unknown player command.');
    }
  }

  // --- Showing and hiding ---
  function hide() { clearTimeout(hideTimer); root.classList.add('idle'); }
  function wake() {
    root.classList.remove('idle');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!video.paused && !scrubbing && $('tracks-menu').hidden) hide();
    }, HIDE_AFTER);
  }
  function show(next) {
    if (visible === next) return;
    visible = next;
    root.hidden = !visible;
    document.querySelector('main').inert = visible;
    document.body.classList.toggle('watching', visible);
    if (visible) { render(); wake(); root.focus(); }
    else {
      clearTimeout(hideTimer); clearTimeout(clickTimer); toggleMenu(false);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  }
  function flash(symbol, side = '') {
    const badge = $('player-flash');
    if (touch && !side) return; // The big button in the middle already shows it.
    badge.textContent = symbol; badge.dataset.side = side;
    badge.classList.remove('show'); void badge.offsetWidth; badge.classList.add('show');
  }

  // --- Controls ---
  function togglePlay() {
    if (video.paused) { video.play().catch(() => {}); flash('▶'); } else { video.pause(); flash('❚❚'); }
    wake();
  }
  function seekTo(seconds) {
    if (video.duration > 0) video.currentTime = Math.min(video.duration, Math.max(0, seconds));
    render(); wake();
  }
  function skip(seconds) { seekTo(video.currentTime + seconds); seconds < 0 ? flash(`−${SKIP}`, 'back') : flash(`+${SKIP}`, 'forward'); }
  function setVolume(value, muted = false) {
    video.volume = Math.min(1, Math.max(0, value)); video.muted = muted;
    if (!touch) localStorage.setItem('volume', String(video.volume)); // Phones have their own volume buttons.
    wake();
  }
  function toggleFullscreen() {
    if (touch) return;
    (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch(() => {});
    wake();
  }
  function toggleMenu(open = $('tracks-menu').hidden) {
    $('tracks-menu').hidden = !open;
    $('tracks').setAttribute('aria-expanded', String(open));
    if (open) renderTracks();
  }
  const subtitleTracks = () => [...video.textTracks].filter(({ kind }) => ['subtitles', 'captions'].includes(kind));
  function chooseSubtitle(chosen) {
    subtitle = chosen;
    for (const track of video.textTracks) track.mode = track === chosen ? 'showing' : 'disabled';
    renderTracks();
  }
  function addSubtitle({ url, label, language, selected = false }) {
    const element = document.createElement('track');
    Object.assign(element, { kind: 'subtitles', src: url, label, srclang: language });
    video.append(element);
    if (selected) chooseSubtitle(element.track); else renderTracks();
  }
  function subtitleHint(message) { $('subtitle-hint').textContent = message; $('subtitle-hint').hidden = !message; }
  function languageName(code) {
    if (!code || code === 'und') return '';
    try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code); } catch { return code; }
  }
  function renderTracks() {
    const group = (container, options) => container.replaceChildren(...options.map(({ label, checked, choose }) => {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = label;
      button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-checked', String(checked));
      button.addEventListener('click', () => { choose(); wake(); });
      return button;
    }));
    const audio = [...video.audioTracks ?? []];
    group($('audio-options'), audio.map((track, i) => ({
      label: [languageName(track.language), track.label === 'SoundHandler' ? '' : track.label].filter(Boolean).join(' · ') || `Track ${i + 1}`,
      checked: track.enabled,
      choose: () => { audio.forEach((other, j) => { other.enabled = i === j; }); renderTracks(); },
    })));
    $('audio-hint').hidden = Boolean(video.audioTracks);
    const subtitles = subtitleTracks();
    group($('subtitle-options'), [{ label: 'Off', checked: !subtitle, choose: () => chooseSubtitle(null) },
      ...subtitles.map((track, i) => ({ label: track.label || languageName(track.language) || `Track ${i + 1}`, checked: subtitle === track, choose: () => chooseSubtitle(track) }))]);
    subtitleHint(subtitles.length ? '' : touch ? 'Choose an .srt or .vtt file from this device.' : 'To add subtitles, put an .srt file with the movie’s name next to it.');
  }
  function render() {
    const { duration } = video;
    if (!scrubbing) seek.value = video.currentTime;
    const position = Number(seek.value);
    const progress = duration > 0 ? position / duration * 100 : 0;
    seek.style.setProperty('--progress', `${progress}%`);
    seek.setAttribute('aria-valuetext', `${clock(position)} of ${clock(duration)}`);
    $('remaining').textContent = duration > 0 ? clock(duration - position) : '';
    root.classList.toggle('paused', video.paused);
    $('play').setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
    const level = video.muted ? 0 : video.volume;
    volume.value = level; volume.style.setProperty('--progress', `${level * 100}%`);
    root.classList.toggle('muted', level === 0);
    $('mute').setAttribute('aria-label', level === 0 ? 'Unmute' : 'Mute');
  }

  // --- Timeline preview ---
  function showPreview(event) {
    if (!(video.duration > 0)) return;
    const box = seek.getBoundingClientRect();
    const fraction = scrubbing ? Number(seek.value) / video.duration : Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    // Opened on first use, so a phone doesn't decode the movie twice for nothing.
    if (source && !preview.src) preview.src = source;
    const card = $('preview');
    card.hidden = false;
    const half = card.offsetWidth / 2;
    card.style.left = `${Math.min(box.width - half, Math.max(half, fraction * box.width))}px`;
    const target = fraction * video.duration;
    $('preview-time').textContent = clock(target);
    previewTarget = target;
    if (!preview.seeking) advancePreview();
  }
  // One seek at a time, always to the latest place pointed at.
  function advancePreview() {
    if (previewTarget === null || !(preview.duration > 0)) return;
    const target = previewTarget; previewTarget = null;
    preview.currentTime = target;
  }

  preview.addEventListener('seeked', () => { preview.hidden = false; advancePreview(); }); // Until then, only the time shows.
  preview.addEventListener('loadedmetadata', advancePreview);
  seek.addEventListener('pointermove', (event) => { if (event.pointerType !== 'touch') showPreview(event); });
  seek.addEventListener('pointerleave', () => { if (!scrubbing) $('preview').hidden = true; });
  // Only the place where the slider is released is shared, not every step.
  seek.addEventListener('input', () => { scrubbing = true; render(); showPreview(); wake(); });
  seek.addEventListener('change', () => { scrubbing = false; $('preview').hidden = true; seekTo(Number(seek.value)); });
  const release = (event) => { scrubbing = false; if (event.pointerType === 'touch') $('preview').hidden = true; render(); wake(); };
  seek.addEventListener('pointerup', (event) => setTimeout(release, 0, event));
  seek.addEventListener('pointercancel', release);

  for (const name of ['timeupdate', 'play', 'pause', 'seeking', 'seeked', 'volumechange', 'durationchange']) video.addEventListener(name, render);
  video.addEventListener('play', wake); video.addEventListener('pause', wake);
  const buffering = (value) => () => { $('player-spinner').hidden = !value; };
  for (const name of ['waiting', 'seeking']) video.addEventListener(name, buffering(true));
  for (const name of ['playing', 'seeked', 'canplay', 'emptied', 'error']) video.addEventListener(name, buffering(false));
  video.addEventListener('error', () => { if (visible) onFailure(); });

  // Chromium also reports moves for a resting pointer when the page changes
  // beneath it. Those must not keep the controls on screen.
  let pointer = '';
  let touched = false;
  let wasIdle = false;
  let lastTap = { side: 0, time: 0 };
  root.addEventListener('pointerdown', (event) => { touched = event.pointerType === 'touch'; wasIdle = root.classList.contains('idle'); }, true);
  root.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const place = `${event.screenX},${event.screenY}`;
    if (place !== pointer) { pointer = place; wake(); }
  });
  root.addEventListener('focusin', wake);
  // Mouse clicks shouldn't leave focus on a button, or Space would press it again.
  root.addEventListener('mousedown', (event) => { if (event.target.closest('button')) event.preventDefault(); });
  // A tap shows or hides the controls. Tapping one side twice skips, and each
  // further tap skips again.
  function tap(event) {
    const x = event.clientX / root.clientWidth;
    const side = x < 0.4 ? -1 : x > 0.6 ? 1 : 0;
    const again = side !== 0 && side === lastTap.side && event.timeStamp - lastTap.time < 300;
    lastTap = { side, time: event.timeStamp };
    clearTimeout(clickTimer);
    if (again) skip(side * SKIP);
    else clickTimer = setTimeout(wasIdle ? wake : hide, side ? 300 : 0);
  }
  video.addEventListener('click', (event) => {
    if (!$('tracks-menu').hidden) { toggleMenu(false); return wake(); }
    if (touched) return tap(event);
    clearTimeout(clickTimer); clickTimer = setTimeout(togglePlay, 220); // Leaves room for a double-click.
  });
  video.addEventListener('dblclick', () => { if (touched) return; clearTimeout(clickTimer); toggleFullscreen(); });
  $('play').addEventListener('click', togglePlay);
  $('back').addEventListener('click', () => skip(-SKIP));
  $('forward').addEventListener('click', () => skip(SKIP));
  $('mute').addEventListener('click', () => setVolume(video.volume || 1, !video.muted && video.volume > 0));
  volume.addEventListener('input', () => setVolume(Number(volume.value)));
  $('tracks').addEventListener('click', () => { toggleMenu(); wake(); });
  $('add-subtitles').hidden = !touch;
  $('fullscreen').addEventListener('click', toggleFullscreen);
  $('player-leave').addEventListener('click', onLeave);
  document.addEventListener('fullscreenchange', () => {
    root.classList.toggle('fullscreen', Boolean(document.fullscreenElement));
    $('fullscreen').setAttribute('aria-label', document.fullscreenElement ? 'Exit full screen' : 'Full screen');
  });
  document.addEventListener('keydown', (event) => {
    if (!visible || event.ctrlKey || event.metaKey || event.altKey) return;
    const onButton = event.target.closest?.('button');
    if (onButton && [' ', 'Enter'].includes(event.key)) return wake();
    const actions = {
      ' ': togglePlay, k: togglePlay, ArrowLeft: () => skip(-SKIP), ArrowRight: () => skip(SKIP), j: () => skip(-SKIP), l: () => skip(SKIP),
      ArrowUp: () => setVolume(video.volume + 0.05), ArrowDown: () => setVolume(video.volume - 0.05),
      m: () => $('mute').click(), f: toggleFullscreen, c: () => chooseSubtitle(subtitle ? null : subtitleTracks()[0] ?? null),
      Escape: () => toggleMenu(false),
    };
    const act = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!act || (event.repeat && [' ', 'k', 'f', 'm', 'c'].includes(event.key.toLowerCase()))) return;
    event.preventDefault(); act(); wake();
  });
  const saved = touch ? 1 : Number(localStorage.getItem('volume') ?? 1);
  video.volume = saved >= 0 && saved <= 1 ? saved : 1;

  return {
    command, player, load, close, addSubtitle, subtitleHint,
    update({ visible: next, title, phase, status, warning, solo }) {
      $('player-title').textContent = title;
      $('player-status').hidden = solo;
      $('player-leave').title = solo ? 'Back to library' : 'Leave movie night';
      $('player-leave').setAttribute('aria-label', $('player-leave').title);
      $('player-status').dataset.phase = phase; $('player-status-label').textContent = status;
      $('player-warning').textContent = warning; $('player-warning').hidden = !warning;
      show(next);
    },
  };
}
