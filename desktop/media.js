import { open } from 'node:fs/promises';
import { extname } from 'node:path';

const CHUNK = 1024 * 1024;
const types = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.ogv': 'video/ogg' };

// "bytes=0-", "bytes=5-9" or "bytes=-500", as { start, end } inclusive. Null
// means the whole file, false means the range can't be satisfied.
export function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start < size && start <= end ? { start, end } : false;
}

// Serves a movie to the <video> element. Seeking needs byte ranges, and the
// file is read only as fast as the player consumes it.
export async function serveFile(file, request) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const range = parseRange(request.headers.get('range'), size);
    if (range === false) {
      await handle.close();
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    let position = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const headers = { 'Accept-Ranges': 'bytes', 'Content-Length': String(end - position + 1),
      'Content-Type': types[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (range) headers['Content-Range'] = `bytes ${position}-${end}/${size}`;
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const wanted = Math.min(CHUNK, end - position + 1);
          const { bytesRead, buffer } = wanted > 0 ? await handle.read(new Uint8Array(wanted), 0, wanted, position) : { bytesRead: 0 };
          if (!bytesRead) { await handle.close(); controller.close(); return; }
          position += bytesRead;
          controller.enqueue(buffer.subarray(0, bytesRead));
        } catch (error) { await handle.close().catch(() => {}); controller.error(error); }
      },
      cancel: () => handle.close().catch(() => {}),
    }, { highWaterMark: 1 });
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch (error) { await handle.close().catch(() => {}); throw error; }
}

async function readAt(handle, position, length) {
  const { bytesRead, buffer } = await handle.read(Buffer.alloc(length), 0, length, position);
  return buffer.subarray(0, bytesRead);
}

// Whether the file contains sound. The built-in player silently drops audio it
// can't decode (AC3 and DTS, common in movie files), which looks just like a
// movie that has none. When unsure this says yes.
export async function hasAudioTrack(file) {
  const handle = await open(file, 'r');
  try {
    const extension = extname(file).toLowerCase();
    if (extension === '.mkv' || extension === '.webm') {
      // Matroska lists its tracks near the start, by codec name.
      const head = await readAt(handle, 0, 8 * 1024 * 1024);
      return /A_(AC3|EAC3|DTS|TRUEHD|MLP|AAC|MPEG|PCM|FLAC|VORBIS|OPUS|ALAC|MS|QUICKTIME|REAL|TTA1|WAVPACK4)/.test(head.toString('latin1'));
    }
    if (['.mp4', '.m4v', '.mov'].includes(extension)) {
      const { size } = await handle.stat();
      for (let offset = 0; offset + 8 <= size;) {
        const header = await readAt(handle, offset, 16);
        let length = header.readUInt32BE(0);
        if (length === 1 && header.length === 16) length = Number(header.readBigUInt64BE(8));
        else if (length === 0) length = size - offset;
        if (length < 8) return true;
        if (header.toString('latin1', 4, 8) === 'moov') return (await readAt(handle, offset, Math.min(length, 64 * 1024 * 1024))).includes('soun');
        offset += length;
      }
    }
    return true;
  } finally { await handle.close(); }
}
