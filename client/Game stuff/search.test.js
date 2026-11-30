import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnemy, enemySettings } from './enemy.js';
import { createMaze } from './maze.js';

const layout = ['###############', '#.............#', '#.#############', '#.............#', '###############'];
const maze = createMaze(layout);
const sighting = maze.cellCenter(1, 1);

function startChase(random = () => 0, search = {}) {
  const player = { ...sighting };
  const enemy = createEnemy({
    layout, maze, player, random,
    settings: { ...enemySettings, spawnPathDistance: 3, spawnStraightDistance: 3, chaseSpeed: 0,
      search: { ...enemySettings.search, ...search } },
  });
  Object.assign(enemy.position, maze.cellCenter(1, 3));
  enemy.forceState('chasing');
  enemy.automatic();
  enemy.update(0, [player]);
  return { enemy, player };
}

test('escape requires continuous occlusion and twelve meters by maze path', () => {
  const { enemy, player } = startChase();
  Object.assign(player, maze.cellCenter(3, 2));
  enemy.update(3.5, [player]);
  assert.equal(enemy.state, 'chasing');
  assert.ok(enemy.debugSnapshot(player).mazeDistance < 12);

  Object.assign(player, sighting);
  enemy.update(0.05, [player]);
  assert.equal(enemy.debugSnapshot(player).lostSight, 0);
  Object.assign(player, maze.cellCenter(3, 8));
  enemy.update(2.99, [player]);
  assert.equal(enemy.state, 'chasing');
  assert.ok(enemy.debugSnapshot(player).straightDistance < 12);
  assert.ok(enemy.debugSnapshot(player).mazeDistance >= 12);
  enemy.update(0.02, [player]);
  const debug = enemy.debugSnapshot(player);
  assert.equal(enemy.state, 'searching');
  assert.equal(debug.searchTime, 8);
  assert.deepEqual(debug.lastKnown, sighting);
  assert.deepEqual(debug.path.at(-1), sighting);
});

test('different hidden player positions produce identical search routes and movement', () => {
  const a = startChase(() => 0.5);
  const b = startChase(() => 0.5);
  Object.assign(a.player, maze.cellCenter(3, 8));
  Object.assign(b.player, maze.cellCenter(3, 12));
  for (const { enemy, player } of [a, b]) enemy.update(3.01, [player]);
  for (let frame = 0; frame < 25; frame++) {
    for (const { enemy, player } of [a, b]) {
      enemy.update(0.05, [player]);
      assert.equal(enemy.state, 'searching');
      assert.equal(enemy.debugSnapshot(player).lineOfSight, false);
    }
    assert.deepEqual(a.enemy.position, b.enemy.position);
    assert.deepEqual(a.enemy.debugSnapshot(a.player).path, b.enemy.debugSnapshot(b.player).path);
  }
  assert.equal(a.enemy.debugSnapshot(a.player).searchTime < 10, true);
});

test('search rediscovers the player immediately and resets sight timing', () => {
  const { enemy, player } = startChase();
  Object.assign(player, maze.cellCenter(3, 8));
  enemy.update(3.01, [player]);
  assert.equal(enemy.state, 'searching');
  Object.assign(player, maze.cellCenter(1, 12));
  enemy.update(0.01, [player]);
  const debug = enemy.debugSnapshot(player);
  assert.equal(enemy.state, 'chasing');
  assert.equal(debug.lostSight, 0);
  assert.equal(debug.searchTime, null);
  assert.deepEqual(debug.lastKnown, player);
  assert.match(debug.reason, /Rediscovered/);
});

test('search expires without a sighting and clears the encounter timers', () => {
  const { enemy, player } = startChase(() => 0.999, { radius: 2 });
  Object.assign(player, maze.cellCenter(3, 8));
  enemy.update(3.01, [player]);
  const duration = enemy.debugSnapshot(player).searchTime;
  assert.ok(duration > 11.9 && duration <= 12);
  for (let time = 0; time < duration - 0.1; time += 0.05) {
    enemy.update(0.05, [player]);
    assert.equal(enemy.state, 'searching');
  }
  enemy.update(0.1, [player]);
  assert.equal(enemy.state, 'approaching');
  const debug = enemy.debugSnapshot(player);
  assert.equal(debug.searchTime, null);
  assert.equal(debug.lostSight, null);
  assert.equal(debug.disguiseTime, null);
  assert.equal(debug.lastKnown, null);
  assert.equal(debug.reason, 'Search expired');
});

test('forced Searching ignores rediscovery until Automatic is selected', () => {
  const { enemy, player } = startChase();
  enemy.forceState('searching');
  enemy.update(0.05, [player]);
  assert.equal(enemy.state, 'searching');
  assert.equal(enemy.debugSnapshot(player).override.state, 'searching');
  enemy.automatic();
  enemy.update(0.05, [player]);
  assert.equal(enemy.state, 'chasing');
});
