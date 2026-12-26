import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateConnection } from '../src/connection.js';

export { validateConnection };

// Only locally saved profiles can restore a room. Ignore credentials in old build configurations.
export async function loadServer({ packaged, resourcesPath, root, env = process.env }) {
  const file = packaged ? join(resourcesPath, 'client-config.json') : env.MOVIESYNC_CLIENT_CONFIG || join(root, 'client.config.json');
  let input;
  try { input = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    input = !packaged && env.MOVIESYNC_SERVER ? { server: env.MOVIESYNC_SERVER } : null;
  }
  if (!input) return '';
  return validateConnection({ server: input.server, room: 'discovery', secret: 'connection-discovery' }).server;
}
