import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnemy, enemySettings } from './enemy.js';
import { createMaze } from './maze.js';
import { createVoiceDetector } from './microphone.js';

test('push-to-talk detects a sustained onset once and rearms after quiet and cooldown', () => {
  const detector = createVoiceDetector();
  assert.equal(detector.update(1, false, 0.5), false);
  assert.equal(detector.update(0.1, true, 0.01), false);
  assert.equal(detector.update(0.03, true, 0.05), false);
  assert.equal(detector.update(0.03, true, 0.05), true);
  assert.equal(detector.update(0.1, true, 0), false);
  assert.equal(detector.update(1.2, true, 0.05), false);
  assert.equal(detector.update(0.2, true, 0), false);
  assert.equal(detector.update(0.06, true, 0.05), true);
  detector.release();
  assert.equal(detector.update(0.06, true, 0.05), false);
  assert.equal(detector.update(1.2, false, 0.5), false);
  assert.equal(detector.update(0.06, true, 0.05), true);
});

test('a voice turns the disguised mimic’s body without changing its action', () => {
  const layout = ['###########', ...Array(9).fill('#.........#'), '###########'];
  const maze = createMaze(layout);
  const player = maze.cellCenter(4, 6);
  const enemy = createEnemy({ layout, maze, player, random: () => 0,
    settings: { ...enemySettings, gaze: { ...enemySettings.gaze, yaw: 0 } } });
  Object.assign(enemy.position, maze.cellCenter(4, 4));
  enemy.forceAction('observing');
  assert.equal(enemy.update(0.1, [player], 0, null, maze.cellCenter(4, 10)), false);
  assert.equal(enemy.debugSnapshot(player).lastHeard, null);
  const voice = maze.cellCenter(8, 7);
  assert.equal(enemy.update(0.1, [player], 0, null, voice), true);
  assert.deepEqual(enemy.debugSnapshot(player).lastHeard, voice);
  assert.notEqual(enemy.facingYaw, enemy.yaw);
  assert.equal(enemy.debugSnapshot(player).lookHeading, enemy.facingYaw);
  assert.equal(enemy.state, 'trusted');
  assert.equal(enemy.action, 'observing');
  for (let frame = 0; frame < 25; frame++) enemy.update(0.05, [player]);
  assert.ok(Math.abs(enemy.facingYaw - enemy.yaw) < 1e-6);
});

test('search redirects to an audible corner without extending its timer or reacting to farther voices', () => {
  const layout = ['########', '#...####', '###.####', '###....#', '########'];
  const maze = createMaze(layout);
  const player = maze.cellCenter(3, 5);
  const enemy = createEnemy({ layout, maze, player, random: () => 0, settings: { ...enemySettings, walkSpeed: 0 } });
  Object.assign(enemy.position, maze.cellCenter(1, 2));
  enemy.forceState('searching');
  const initialTime = enemy.debugSnapshot(player).searchTime;
  const tooFar = player;
  assert.equal(maze.hasClearSegment(enemy.position, tooFar), false);
  enemy.update(0.1, [player], 0, null, tooFar);
  assert.equal(enemy.debugSnapshot(player).lastHeard, null);
  const voice = maze.cellCenter(3, 3);
  assert.equal(maze.hasClearSegment(enemy.position, voice), false);
  enemy.update(0.1, [player], 0, null, voice);
  const debug = enemy.debugSnapshot(player);
  assert.equal(enemy.state, 'searching');
  assert.deepEqual(debug.lastHeard, voice);
  assert.deepEqual(debug.path.at(-1), voice);
  assert.equal(debug.lastKnown, null);
  assert.ok(Math.abs(debug.searchTime - (initialTime - 0.2)) < 1e-8);
});
