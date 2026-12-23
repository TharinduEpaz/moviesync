import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { moviesDirectory, resolveMovieFile } from '../src/movies.js';

// Windows only lets administrators or Developer Mode create symlinks.
async function trySymlink(t, target, path) {
  try { await symlink(target, path); return true; }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.diagnostic('Skipped symlink checks: enable Windows Developer Mode to run them.');
    return false;
  }
}

test('movies resolve inside the dedicated folder, including nested and absolute paths', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'moviesync-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = moviesDirectory(home);
  await assert.rejects(resolveMovieFile(undefined, { home }), /--file/);
  assert.ok((await stat(directory)).isDirectory());
  await mkdir(join(directory, 'Movie Night'));
  const movie = join(directory, 'Movie Night', 'movie.mkv');
  await writeFile(movie, 'test movie');
  for (const input of ['Movie Night/movie.mkv', `~/${relative(home, directory).replaceAll('\\', '/')}/Movie Night/movie.mkv`, movie]) {
    assert.equal(await resolveMovieFile(input, { home }), await realpath(movie));
  }
  await assert.rejects(resolveMovieFile('missing.mkv', { home }), /Movie not found/);
  await assert.rejects(resolveMovieFile('Movie Night', { home }), /not a directory/);
});

test('outside paths and symlinks cannot bypass the dedicated movie folder', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'moviesync-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = moviesDirectory(home);
  await mkdir(directory, { recursive: true });
  const outside = join(home, 'elsewhere.mkv');
  await writeFile(outside, 'outside movie');
  await assert.rejects(resolveMovieFile(outside, { home }), /must be inside/);
  await assert.rejects(resolveMovieFile('../../elsewhere.mkv', { home }), /must be inside/);
  if (await trySymlink(t, outside, join(directory, 'linked.mkv'))) {
    await assert.rejects(resolveMovieFile('linked.mkv', { home }), /symlinks must point/);
  }
});

test('the movie folder follows each system’s convention', () => {
  assert.equal(moviesDirectory('/home', 'darwin'), join('/home', 'Movies', 'moviesync'));
  for (const platform of ['win32', 'linux']) assert.equal(moviesDirectory('/home', platform), join('/home', 'Videos', 'moviesync'));
});
