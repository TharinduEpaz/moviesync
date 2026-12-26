import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VlcPlayer } from '../desktop/mac-vlc.js';

test('fractional VLC 3 seeks use decimal percentages, not misparsed decimal seconds', async () => {
  const player = new VlcPlayer({ port: 8080, password: 'test' });
  player.duration = 600;
  const requests = [];
  player.request = async (...args) => requests.push(args);
  await player.seek(12.345);
  assert.deepEqual(requests[0], ['seek', '2.0575000%']);
  await player.seek(-20); assert.equal(requests[1][1], '0.0000000%');
  await player.seek(700); assert.equal(requests[2][1], '100.0000000%');
});
