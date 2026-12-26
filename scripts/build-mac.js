import { access, constants, mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { validateConnection } from '../desktop/config.js';

if (process.platform !== 'darwin') throw new Error('Build the macOS app on a Mac.');
const [target = 'dmg', arch = 'arm64', ...extra] = process.argv.slice(2);
if (!['dir', 'dmg'].includes(target) || !['arm64', 'x64'].includes(arch)) throw new Error('Expected target dir/dmg and architecture arm64/x64.');
const preview = extra.includes('--preview');
const output = resolve(extra.find((value) => value.startsWith('--out='))?.slice(6) || 'dist');
const builderArgs = extra.filter((value) => value !== '--preview' && !value.startsWith('--out='));
let connection = null;
// Configuration can prefill the server address. Room credentials are never
// embedded. The desktop app restores only locally saved rooms.
if (!preview) {
  const file = process.env.MOVIESYNC_CLIENT_CONFIG || 'client.config.json';
  let text = null;
  try { text = await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT' || process.env.MOVIESYNC_CLIENT_CONFIG) throw error; }
  if (text !== null) {
    try {
      const { server } = JSON.parse(text);
      connection = { server: validateConnection({ server, room: 'discovery', secret: 'connection-discovery' }).server };
      if (/YOUR-SERVICE|REPLACE_WITH/i.test(JSON.stringify(connection))) throw new Error('Placeholder');
    } catch {
      throw new Error(`${file} still has example or invalid values. Fix it, or delete it to build an app that is set up in the app.`);
    }
  }
}
const temporary = await mkdtemp(join(tmpdir(), 'moviesync-build-'));
async function run(binary, args, env = process.env) {
  await new Promise((accept, reject) => {
    const child = spawn(binary, args, { stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? accept() : reject(new Error(`${binary} failed (${signal || code})`)));
  });
}
try {
  const configFile = join(temporary, 'private-build-config.json');
  await writeFile(configFile, JSON.stringify(connection), { mode: 0o600 });
  // Signing inside a File Provider-managed Documents folder can fail because
  // macOS re-adds FinderInfo to nested .app bundles. Build in a temporary folder,
  // then export completed artifacts to the project after signing is finished.
  await run(process.execPath, [resolve('node_modules/electron-builder/cli.js'), '--mac', target, `--${arch}`, '--publish', 'never',
    `--config.directories.output=${temporary}`, ...(preview ? ['--config.artifactName=MovieSync-${version}-preview-${arch}.${ext}'] : []), ...builderArgs],
  { ...process.env, MOVIESYNC_BUILD_CONFIG: configFile });
  const appFolder = join(temporary, arch === 'arm64' ? 'mac-arm64' : 'mac', 'MovieSync.app');
  // Every Mac build uses the bundled VLC window, including previews.
  await access(join(appFolder, 'Contents/Resources/VLC.app/Contents/MacOS/VLC'), constants.X_OK)
    .catch((cause) => { throw new Error('Mac builds require a runnable bundled VLC executable.', { cause }); });
  await mkdir(output, { recursive: true });
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const archive = join(output, `MovieSync-${version}${preview ? '-preview' : ''}-${arch}.zip`);
  await rm(archive, { force: true });
  await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--sequesterRsrc', appFolder, archive]);
  // Export archives, rather than loose .app bundles, so File Provider cannot
  // alter the signature's metadata while the artifacts sit in Documents.
  for (const entry of await readdir(temporary, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(dmg|blockmap)$/.test(entry.name)) continue;
    const destination = join(output, entry.name);
    await rm(destination, { recursive: true, force: true });
    await run('/usr/bin/ditto', ['--norsrc', '--noextattr', join(temporary, entry.name), destination]);
  }
  console.log(`MovieSync ${preview ? 'preview ' : ''}${arch} artifacts are ready in ${output}.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
