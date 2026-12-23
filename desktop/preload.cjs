const { contextBridge, ipcRenderer } = require('electron');
const invoke = async (name, ...args) => {
  const result = await ipcRenderer.invoke(name, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
contextBridge.exposeInMainWorld('moviesync', {
  init: () => invoke('app:init'),
  listMovies: () => invoke('movies:list'),
  openMovies: () => invoke('movies:open'),
  start: (movie, { solo = false } = {}) => invoke('session:start', { movie, solo }),
  stop: () => invoke('session:stop'),
  listRooms: (server) => invoke('settings:rooms', server),
  saveConnection: (input) => invoke('settings:save', input),
  copyInvite: () => invoke('settings:copy-invite'),
  forgetConnection: () => invoke('settings:forget'),
  // Playback commands from the main process, answered by the player on the page.
  onPlayerCommand: (callback) => {
    ipcRenderer.on('player:command', async (_event, { id, command, input }) => {
      let reply;
      try { reply = { id, value: await callback(command, input) }; }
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
