// Builds the app's web layer into www/, which Capacitor copies into the
// Android and iOS projects. The sync engine and connection checks come
// straight from ../src, so phones and computers share one implementation.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, 'www');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(root, 'web', 'app.js')],
  outfile: join(out, 'app.js'),
  bundle: true,
  format: 'esm',
  target: ['es2022', 'safari16', 'chrome110'],
  minify: true,
  sourcemap: false,
  banner: { js: `globalThis.MOVIESYNC_VERSION=${JSON.stringify(version)};` },
  logLevel: 'warning',
});
for (const file of ['index.html', 'styles.css']) await copyFile(join(root, 'web', file), join(out, file));
await copyFile(join(root, '..', 'src', 'player.css'), join(out, 'player.css'));
console.log(`Built MovieSync ${version} for mobile in www/.`);
