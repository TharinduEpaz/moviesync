import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { MAX_SUBTITLE_BYTES, nameSubtitle, toVtt } from '../src/subtitles.js';

// Finds "Movie.srt", "Movie.en.srt" and so on beside "Movie.mkv".
export async function findSubtitles(movie) {
  const found = [];
  const entries = await readdir(dirname(movie), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !['.srt', '.vtt'].includes(extname(entry.name).toLowerCase())) continue;
    const named = nameSubtitle(entry.name, basename(movie));
    if (named) found.push({ file: join(dirname(movie), entry.name), ...named });
  }
  return found.sort((a, b) => a.label.localeCompare(b.label)).slice(0, 50);
}

export async function readSubtitles(file) {
  const bytes = await readFile(file);
  if (bytes.length > MAX_SUBTITLE_BYTES) throw new Error('Subtitle file is too large.');
  return toVtt(bytes);
}
