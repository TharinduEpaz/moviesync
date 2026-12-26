const { contextBridge, ipcRenderer } = require('electron');
const invoke = async (name, ...args) => {
  const result = await ipcRenderer.invoke(name, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
// Follow the actual video clock, including local controls, remote seeks and buffering.
let audioEvents;
function followVideo(id) {
  audioEvents?.abort();
  audioEvents = new AbortController();
  const video = document.getElementById('video');
  const sync = (event) => {
    const running = !video.paused && !video.ended && !video.seeking && video.readyState >= 3 && event?.type !== 'waiting';
    invoke('audio:sync', { id, running, position: video.currentTime, speed: video.playbackRate,
      volume: video.muted ? 0 : video.volume, jumped: event?.type === 'seeked' }).catch(() => {});
  };
  for (const name of ['playing', 'pause', 'waiting', 'seeking', 'seeked', 'timeupdate', 'ratechange', 'volumechange', 'ended']) {
    video.addEventListener(name, sync, { signal: audioEvents.signal });
  }
  sync();
}
contextBridge.exposeInMainWorld('moviesync', {
  init: () => invoke('app:init'),
  listMovies: () => invoke('movies:list'),
  openMovies: () => invoke('movies:open'),
  start: (movie, { solo = false } = {}) => invoke('session:start', { movie, solo }),
  rejoin: () => invoke('session:rejoin'),
  stop: (keepPlaying = false) => invoke('session:stop', keepPlaying),
  listRooms: (server) => invoke('settings:rooms', server),
  saveConnection: (input) => invoke('settings:save', input),
  copyInvite: () => invoke('settings:copy-invite'),
  forgetConnection: () => invoke('settings:forget'),
  // Playback commands from the main process, answered by the player on the page.
  onPlayerCommand: (callback) => {
    ipcRenderer.on('player:command', async (_event, { id, command, input }) => {
      let reply;
      try {
        if (command === 'close' || command === 'open') { audioEvents?.abort(); audioEvents = null; }
        reply = { id, value: command === 'audio' ? followVideo(input) : await callback(command, input) };
      }
      catch (error) { reply = { id, error: error?.message || 'Playback failed.' }; }
      invoke('player:reply', reply).catch(() => {});
    });
  },
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('session:update', listener);
    return () => ipcRenderer.removeListener('session:update', listener);
  },
});
