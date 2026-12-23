import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

// Builds a generic Windows installer. It contains no connection details:
// people connect from the app with an invite code or the server's details.
if (process.platform !== 'win32') throw new Error('Build the Windows app on Windows.');
const [target = 'nsis', ...extra] = process.argv.slice(2);
if (!['dir', 'nsis'].includes(target)) throw new Error('Expected target dir or nsis.');
const output = resolve(extra.find((value) => value.startsWith('--out='))?.slice(6) || 'dist');
const builderArgs = extra.filter((value) => !value.startsWith('--out='));

await rm(join(output, 'win-unpacked'), { recursive: true, force: true });
await new Promise((accept, reject) => {
  const child = spawn(process.execPath, [resolve('node_modules/electron-builder/cli.js'), '--win', target, '--x64', '--publish', 'never',
    `--config.directories.output=${output}`, ...builderArgs], { stdio: 'inherit' });
  child.once('error', reject);
  child.once('exit', (code, signal) => code === 0 ? accept() : reject(new Error(`electron-builder failed (${signal || code})`)));
});
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const files = (await readdir(output)).filter((name) => name.startsWith(`MovieSync-Setup-${version}`));
console.log(target === 'nsis'
  ? `MovieSync installer is ready in ${output}: ${files.filter((name) => name.endsWith('.exe')).join(', ')}`
  : `MovieSync app folder is ready in ${join(output, 'win-unpacked')}.`);
