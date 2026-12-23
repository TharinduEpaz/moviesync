// Plays a movie for one viewer, with no server or room, until `signal` aborts.
export async function playAlone({ player, signal, onStart, onPlayback }) {
  await player.play();
  onStart();
  while (!signal.aborted) {
    // One missed answer isn't a reason to close the movie.
    const status = await player.status().catch(() => null);
    if (status && !signal.aborted) onPlayback({ playing: status.playing, position: status.position, duration: status.duration });
    await new Promise((resolve) => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, 500);
      signal.addEventListener('abort', done);
      if (signal.aborted) done();
    });
  }
}
