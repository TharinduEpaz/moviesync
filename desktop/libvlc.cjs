// Runs in a dedicated Electron utility process. Only the main process supplies
// the resolved movie path. LibVLC owns the audio device, never a video window.
const { join } = require('node:path');
const port = process.parentPort;
let close, follow;

function start({ file, resources }) {
  const koffi = require(resources ? join(resources, 'koffi') : 'koffi');
  let library = 'libvlc.so.5';
  if (process.platform === 'win32') {
    const root = resources ? join(resources, 'VLC') : join(process.env.ProgramFiles, 'VideoLAN', 'VLC');
    process.env.VLC_PLUGIN_PATH = join(root, 'plugins');
    koffi.load(join(root, 'libvlccore.dll'));
    library = join(root, 'libvlc.dll');
  }
  const lib = koffi.load(library);
  const bind = (name, result, ...args) => lib.func('libvlc_' + name, result, args);
  const flags = ['--no-video', '--no-spu', '--no-metadata-network-access', '--no-media-library', '--quiet'];
  const instance = bind('new', 'void *', 'int', 'const char **')(flags.length, flags);
  if (!instance) throw Error('init');
  const media = bind('media_new_path', 'void *', 'void *', 'str')(instance, file);
  if (!media) throw Error('media');
  const player = bind('media_player_new_from_media', 'void *', 'void *')(media);
  if (!player) throw Error('player');
  const method = (name, result, ...args) => bind(name, result, 'void *', ...args).bind(null, player);
  const play = method('media_player_play', 'int');
  const pause = method('media_player_set_pause', 'void', 'int');
  const state = method('media_player_get_state', 'int');
  const time = method('media_player_get_time', 'int64_t');
  const seek = method('media_player_set_time', 'void', 'int64_t');
  const rate = method('media_player_set_rate', 'int', 'float');
  const volume = method('audio_set_volume', 'int', 'int');
  const mute = method('audio_set_mute', 'void', 'int');
  const stats = bind('media_get_stats', 'int', 'void *', 'void *');
  // LibVLC 3 libvlc_media_stats_t consists of 15 32-bit fields.
  const counters = new Int32Array(15);
  let playing = false, speed = 1, level = -1, settleUntil = 0;
  mute(1);
  if (play() < 0) throw Error('start');
  const timer = setInterval(() => {
    if (state() === 7) return fail();
    if (!stats(media, counters) || counters[10] <= 0) return;
    clearInterval(timer);
    pause(1);
    seek(0);
    port.postMessage({ type: 'ready' });
  }, 50);

  follow = ({ position, running, speed: nextSpeed, volume: nextLevel, jumped }) => {
    const target = Math.round(position * 1000);
    const current = state();
    if (current === 7) return fail();
    if (current === 6 && running) {
      mute(1);
      if (play() < 0) return fail();
      playing = false;
    }
    if (level !== nextLevel) {
      level = nextLevel;
      volume(Math.round(level * 100));
    }
    if (speed !== nextSpeed) {
      speed = nextSpeed;
      rate(speed);
    }
    if (!running && playing) { mute(1); pause(1); }
    // LibVLC 3 updates its clock in coarse steps. Avoid chasing stale samples.
    if (jumped || running !== playing ||
        (running && Date.now() > settleUntil && Math.abs(Number(time()) - target) > 450)) {
      seek(target);
      settleUntil = Date.now() + 1200;
    }
    if (running && !playing) pause(0);
    if (running) mute(level === 0 ? 1 : 0);
    playing = running;
  };
  close = () => {
    clearInterval(timer);
    method('media_player_stop', 'void')();
    method('media_player_release', 'void')();
    bind('media_release', 'void', 'void *')(media);
    bind('release', 'void', 'void *')(instance);
  };
}

function fail() { process.exit(1); }
port.on('message', ({ data }) => {
  try {
    if (data.type === 'open') start(data);
    else if (data.type === 'close') { close?.(); process.exit(0); }
    else follow?.(data);
  } catch { fail(); }
});
