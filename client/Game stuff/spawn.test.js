import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnemy, enemySettings } from './enemy.js';
import { layout } from './layout.js';
import { createMaze, dimensions } from './maze.js';
import { createNavigation, distanceBetween } from './navigation.js';
import { choosePlayerSpawn } from './spawn.js';

test('randomized player spawns have clearance, face valid neighbors, and leave room for enemy spawns', () => {
  const maze = createMaze(layout);
  const navigation = createNavigation(layout, maze);
  const seen = new Set();
  for (let index = 0; index < 32; index++) {
    const roll = index / 32;
    const spawn = choosePlayerSpawn(layout, maze, dimensions.playerRadius, () => roll);
    const { row, column, position, yaw } = spawn;
    seen.add(`${row},${column}`);
    assert.equal(layout[row][column], '.');
    assert.deepEqual(position, maze.cellCenter(row, column));
    assert.ok(maze.canOccupy(position.x, position.z, dimensions.playerRadius));
    const nextRow = row - Math.round(Math.cos(yaw));
    const nextColumn = column - Math.round(Math.sin(yaw));
    assert.equal(layout[nextRow][nextColumn], '.');
    assert.ok(maze.hasClearSegment(position, maze.cellCenter(nextRow, nextColumn), dimensions.playerRadius));
    const enemy = createEnemy({ layout, maze, player: position, random: () => roll });
    const target = navigation.cellAt(enemy.position);
    const steps = navigation.search(spawn).distanceTo(target);
    assert.ok(Number.isFinite(steps) && steps >= enemySettings.spawnPathDistance);
    assert.ok(distanceBetween(position, enemy.position) >= enemySettings.spawnStraightDistance);
  }
  assert.equal(seen.size, 32);
});

test('repeated resets avoid the current player cell and select a fresh enemy', () => {
  const maze = createMaze(layout);
  let previous;
  let previousEnemy;
  for (let reset = 0; reset < 5; reset++) {
    const spawn = choosePlayerSpawn(layout, maze, dimensions.playerRadius, () => 0, previous);
    const enemy = createEnemy({ layout, maze, player: spawn.position, random: () => 0 });
    assert.notDeepEqual(previous?.position, spawn.position);
    assert.notEqual(previousEnemy, enemy);
    assert.equal(enemy.state, 'approaching');
    assert.equal(enemy.debugSnapshot(spawn.position).override, null);
    assert.equal(enemy.frozen, false);
    previous = spawn;
    previousEnemy = enemy;
  }
});
