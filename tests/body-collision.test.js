import assert from 'node:assert/strict';
import { test } from 'node:test';
import { circlesOverlap, dimensions, movePlayer } from '../shared/maze/maze.js';
import { enemySettings } from '../shared/maze/enemy.js';

const open = { canOccupy: () => true };
const player = dimensions.playerRadius;
const mimic = enemySettings.radius;
const avoid = (body, radius, obstacleRadius) => (x, z) => !circlesOverlap(x, z, radius, body, obstacleRadius);

test('players cannot cross through each other but can slide around a stationary player', () => {
  const first = { x: -1, z: 0 };
  const second = { x: 0, z: 0 };
  movePlayer(open, first, 3, 0, player, avoid(second, player, player));
  assert.ok(first.x <= -2 * player);
  assert.deepEqual(second, { x: 0, z: 0 });
  movePlayer(open, first, 2, 1, player, avoid(second, player, player));
  assert.ok(first.x > 0 && first.z >= 2 * player);
});

test('a crowd can block a corridor and a mimic can reach capture range without overlapping bodies', () => {
  const corridor = { canOccupy: (_, z) => Math.abs(z) <= 0.3 };
  const crowd = [{ x: 0, z: -0.25 }, { x: 0, z: 0.25 }];
  const blockedPlayer = { x: -1, z: 0 };
  const enemy = { x: 1, z: 0 };
  movePlayer(corridor, blockedPlayer, 3, 0, player,
    (x, z) => crowd.every(body => !circlesOverlap(x, z, player, body, player)));
  assert.ok(blockedPlayer.x < 0);
  movePlayer(corridor, enemy, -3, 0, mimic,
    (x, z) => crowd.every(body => !circlesOverlap(x, z, mimic, body, player)));
  assert.ok(enemy.x > 0);
  assert.ok(Math.hypot(enemy.x, enemy.z - 0.25) <= enemySettings.captureDistance);
  assert.ok(crowd.every(body => !circlesOverlap(enemy.x, enemy.z, mimic, body, player)));
  movePlayer(corridor, blockedPlayer, 3, 0, player);
  assert.ok(blockedPlayer.x > 0);
});
