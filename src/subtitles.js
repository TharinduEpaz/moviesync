// Subtitle handling shared by the desktop and phone apps.
export const MAX_SUBTITLE_BYTES = 10 * 1024 * 1024;

// Turns an .srt or .vtt file into the WebVTT text a <track> element accepts.
export function toVtt(bytes) {
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder('windows-1252').decode(bytes); } // Common for older .srt files.
  }
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(text)) return text;
  return `WEBVTT\n\n${text
    .replace(/^\s*(\d+:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d+:\d{2}:\d{2})[,.](\d{3}).*$/gm, '$1.$2 --> $3.$4')
    .replace(/\{\\[^}]*\}/g, '') // Positioning codes such as {\an8}.
    .replace(/<\/?font[^>]*>/gi, '')}`;
}

// Names "Movie.en.srt" after its language when it belongs to "Movie.mkv".
// Returns null for a file that belongs to another movie.
export function nameSubtitle(file, movie) {
  const base = (name) => name.replace(/\.[^.]*$/, '');
  const name = base(file);
  if (!name.toLowerCase().startsWith(base(movie).toLowerCase())) return null;
  const suffix = name.slice(base(movie).length);
  if (suffix && !/^[._-]/.test(suffix)) return null;
  return label(suffix.slice(1));
}

function label(suffix) {
  const code = suffix.split(/[._-]/).find((part) => /^[a-z]{2,3}$/i.test(part));
  if (!code) return { language: '', label: suffix || 'Subtitles' };
  let name;
  try { name = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(code.toLowerCase()); } catch { /* Not a language code. */ }
  return { language: name ? code.toLowerCase() : '', label: name || suffix };
}
