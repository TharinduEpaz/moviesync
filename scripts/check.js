import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

for (const directory of ['src', 'desktop', 'scripts', 'mobile', 'mobile/web', 'mobile/scripts']) {
  for (const file of await readdir(directory)) {
    if (!/\.(js|cjs)$/.test(file)) continue;
    const checked = spawnSync(process.execPath, ['--check', join(directory, file)], { stdio: 'inherit' });
    if (checked.status !== 0) process.exit(checked.status || 1);
  }
}
console.log('All JavaScript syntax checks passed.');
