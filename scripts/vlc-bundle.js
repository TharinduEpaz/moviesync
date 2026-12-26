import { mkdtemp, mkdir, access, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const VLC_VERSION = '3.0.24';
export async function acquireVlc(arch) {
  const cache = join(tmpdir(), `moviesync-vlc-${VLC_VERSION}`, arch);
  const bundle = join(cache, 'VLC.app');
  try { await access(join(bundle, 'Contents', 'MacOS', 'VLC')); await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]); return bundle; }
  catch { /* Populate a fresh, verified cache below. */ }
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), 'moviesync-vlc-download-'));
  const mount = join(temporary, 'mount');
  let mounted = false;
  try {
    const name = `vlc-${VLC_VERSION}-${arch === 'arm64' ? 'arm64' : 'intel64'}.dmg`;
    const base = `https://download.videolan.org/videolan/vlc/${VLC_VERSION}/macosx/${name}`;
    console.log(`Downloading official VLC ${VLC_VERSION} (${arch})…`);
    const dmg = join(temporary, name);
    const options = ['--fail', '--location', '--silent', '--show-error', '--connect-timeout', '15', '--max-time', '180', '--retry', '2'];
    const [, checksum] = await Promise.all([
      run('/usr/bin/curl', [...options, base, '--output', dmg]),
      run('/usr/bin/curl', [...options, `${base}.sha256`]),
    ]);
    const bytes = await readFile(dmg);
    const expected = checksum.stdout.match(/\b[a-f0-9]{64}\b/i)?.[0].toLowerCase();
    if (!expected || createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('VLC checksum verification failed.');
    console.log('VLC download checksum verified.');
    await mkdir(mount);
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg]); mounted = true;
    await rm(bundle, { recursive: true, force: true });
    // VLC signs its headers/JARs using extended attributes. Preserve these;
    // stripping all xattrs invalidates the original application's signature.
    await run('/usr/bin/ditto', ['--noqtn', join(mount, 'VLC.app'), bundle]);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
    return bundle;
  } finally {
    if (mounted) await run('/usr/bin/hdiutil', ['detach', mount]);
    await rm(temporary, { recursive: true, force: true });
  }
}

// Windows: the official portable ZIP, checked against VideoLAN's SHA-256 and
// VideoLAN's Authenticode signature on vlc.exe. Returns the folder holding vlc.exe.
export async function acquireWindowsVlc() {
  const cache = await mkdtemp(join(tmpdir(), 'moviesync-win-vlc-'));
  const folder = join(cache, `vlc-${VLC_VERSION}`);
  const temporary = await mkdtemp(join(tmpdir(), 'moviesync-vlc-download-'));
  try {
    const name = `vlc-${VLC_VERSION}-win64.zip`;
    const base = `https://download.videolan.org/videolan/vlc/${VLC_VERSION}/win64/${name}`;
    console.log(`Downloading official VLC ${VLC_VERSION} (win64)…`);
    const download = async (url) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
      return Buffer.from(await response.arrayBuffer());
    };
    const [bytes, checksum] = await Promise.all([download(base), download(`${base}.sha256`)]);
    const expected = checksum.toString().match(/\b[a-f0-9]{64}\b/i)?.[0].toLowerCase();
    if (!expected || createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('VLC checksum verification failed.');
    console.log('VLC download checksum verified.');
    const archive = join(temporary, name);
    await writeFile(archive, bytes);
    // Windows 10 and 11 include bsdtar, which extracts ZIP archives.
    const windows = process.platform === 'win32';
    await run(windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar', ['-xf', archive, '-C', cache]);
    if (windows) await verifyWindowsSignature(join(folder, 'vlc.exe'));
    await access(join(folder, 'libvlc.dll'));
    return { folder, cleanup: () => rm(cache, { recursive: true, force: true }) };
  } catch (error) {
    await rm(cache, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function verifyWindowsSignature(file) {
  const script = '$s = Get-AuthenticodeSignature -LiteralPath $args[0]; "$($s.Status)|$($s.SignerCertificate.Subject)"';
  // When started from PowerShell 7 (as on GitHub's Windows runners), the
  // inherited PSModulePath points Windows PowerShell at PowerShell 7's modules,
  // which it can't load. Without it, Windows PowerShell uses its own.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  const { stdout, stderr } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& { ${script} }`, file], { env });
  const [status, subject = ''] = stdout.trim().split('|');
  if (status !== 'Valid' || !/VideoLAN/i.test(subject)) {
    throw new Error(`VLC's signature could not be verified (${status || 'no result'}${subject ? `, signed by ${subject}` : ''}). ${stderr.trim().split(/\r?\n/)[0] ?? ''}`.trim());
  }
}
