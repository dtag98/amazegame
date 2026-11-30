import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnemy, enemySettings } from './enemy.js';
import { createMaze } from './maze.js';
import { createNavigation, distanceBetween } from './navigation.js';
import { chooseSocial, createEncounterGestures, createMotionHistory, createSocialAction, socialSettings } from './social.js';

const hall = ['###########', ...Array(9).fill('#.........#'), '###########'];
const hallMaze = createMaze(hall);
const corner = ['#########', '#...#...#', '###.#.#.#', '#.....#.#', '#.###.#.#', '#.......#', '#########'];
const cornerMaze = createMaze(corner);
const narrow = ['###########', '#.........#', '###########'];
const narrowMaze = createMaze(narrow);
const still = new Set(['spinning', 'staring', 'nodding', 'head-shaking']);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} vs ${expected}`);

for (const name of Object.keys(socialSettings.actions)) {
  test(`${name} runs independently with wall clearance and player separation`, () => {
    const peek = name === 'peeking';
    const maze = peek ? cornerMaze : hallMaze;
    const layout = peek ? corner : hall;
    const position = peek ? maze.cellCenter(1, 2) : maze.cellCenter(4, 4);
    const player = peek ? maze.cellCenter(2, 3) : maze.cellCenter(4, 6);
    const enemy = createEnemy({ layout, maze, player, random: () => 0 });
    Object.assign(enemy.position, position);
    if (name === 'copying') {
      enemy.forceAction('observing');
      enemy.update(0, [player]);
      for (let frame = 0; frame < 10; frame++) {
        player.z += frame % 2 ? -0.11 : 0.11;
        enemy.update(0.09, [player], 0, { forward: 0, strafe: frame % 2 ? -1 : 1 });
      }
    }
    enemy.forceAction(name);
    enemy.update(0, [player]);
    assert.equal(enemy.action, name);
    assert.ok(enemy.debugSnapshot(player).actionTime > 0);
    let maxDistance = 0;
    let maxSpeed = 0;
    let pitchMin = 0;
    let pitchMax = 0;
    let sawCover = false;
    const initialYaw = enemy.yaw;
    for (let frame = 0; frame < 400 && enemy.debugSnapshot(player).actionTime !== null; frame++) {
      enemy.update(0.02, [player]);
      maxDistance = Math.max(maxDistance, distanceBetween(enemy.position, position));
      const debug = enemy.debugSnapshot(player);
      maxSpeed = Math.max(maxSpeed, debug.speed);
      pitchMin = Math.min(pitchMin, enemy.pitch);
      pitchMax = Math.max(pitchMax, enemy.pitch);
      sawCover ||= !debug.lineOfSight;
      assert.ok(!debug.blocked);
      assert.ok(maze.canOccupy(enemy.position.x, enemy.position.z, enemySettings.radius));
      assert.ok(distanceBetween(enemy.position, player) >= enemySettings.separation);
      if (name === 'w-s-spam') near(enemy.position.z, position.z);
      if (name === 'a-d-spam') near(enemy.position.x, position.x);
    }
    assert.equal(enemy.debugSnapshot(player).actionTime, null);
    assert.equal(maxDistance > 0.1, !still.has(name));
    if (name === 'nodding') assert.ok(pitchMin < -0.02 && pitchMax > 0.02);
    if (name === 'spinning') near(Math.abs(enemy.yaw - initialYaw), Math.PI * 2);
    if (name === 'head-shaking') assert.notEqual(enemy.yaw, initialYaw);
    if (name === 'backing-away') {
      assert.ok(enemy.position.x < position.x);
      assert.ok(Math.sin(enemy.yaw) > 0.8);
    }
    if (name === 'fake-departure') near(distanceBetween(enemy.position, position), 0);
    if (name === 'startled-sprint') near(maxSpeed, enemySettings.sprintSpeed);
    if (peek) assert.equal(sawCover, true);
  });
}

test('recent player motion is classified in camera-relative directions', () => {
  const center = { x: 0, z: 0 };
  const history = createMotionHistory(socialSettings);
  const player = { x: 2, z: 0 };
  history.record(0, player, Math.PI / 2);
  for (let i = 0; i < 6; i++) {
    player.z += i % 2 === 0 ? 0.12 : -0.12;
    history.record(0.09, player, Math.PI / 2);
  }
  let observed = history.detect(center);
  assert.ok(observed.patterns.includes('strafing'));
  assert.ok(!observed.patterns.includes('forward/backward'));
  for (let i = 0; i < 4; i++) history.record(0.09, player, Math.PI / 2);
  assert.ok(history.detect(center).patterns.includes('stopped'));
  for (let i = 0; i < 25; i++) history.record(0.09, player, Math.PI / 2);
  observed = history.detect(center);
  assert.deepEqual(observed, { patterns: [] });
});

test('directional tracking detects forward/backward, approach, and an orbit', () => {
  const center = { x: 0, z: 0 };
  const approach = createMotionHistory(socialSettings);
  approach.record(0, { x: 3, z: 0 }, 0);
  for (let i = 0; i < 8; i++) approach.record(0.09, { x: 3 - i * 0.15, z: i % 2 ? 0.12 : 0 }, 0);
  const signals = approach.detect(center).patterns;
  assert.ok(signals.includes('forward/backward') && signals.includes('approaching'));
  const orbit = createMotionHistory(socialSettings);
  for (let i = 0; i < 14; i++) orbit.record(0.09, { x: 2 * Math.cos(i * 0.13), z: 2 * Math.sin(i * 0.13) }, 0);
  assert.ok(orbit.detect(center).patterns.includes('circling'));
});

test('ordinary social actions are rare and never select a key gesture', () => {
  assert.deepEqual(chooseSocial(socialSettings, 2, ['circling'], null, () => 0), {
    name: 'circling', reason: 'Reacted to circling',
  });
  assert.equal(chooseSocial(socialSettings, 2, ['strafing'], null, () => 0.99), null);
  assert.equal(chooseSocial(socialSettings, 4, [], null, () => 0.5), null);
  assert.equal(chooseSocial(socialSettings, 2, [], null, () => 0.5), null);
  assert.equal(chooseSocial(socialSettings, 6, ['strafing'], null, () => 0), null);
  assert.equal(chooseSocial(socialSettings, 0.9, [], null, () => 0), null);
  const excluded = new Set(['w-s-spam', 'a-d-spam', 'wasd-spam', 'copying', 'backing-away']);
  for (let i = 0; i < 100; i++) {
    const result = chooseSocial({ ...socialSettings, nearChance: 1 }, 2, [], null, () => i / 100);
    assert.ok(result && !excluded.has(result.name));
  }
});

test('the first back-away and the rare probe are each tried once per encounter', () => {
  const accepted = createEncounterGestures(socialSettings, () => 0.02);
  assert.equal(accepted.opening().name, 'backing-away');
  assert.equal(accepted.opening().probe, true);
  assert.equal(accepted.opening(), null);
  const declined = createEncounterGestures(socialSettings, () => 0.66);
  assert.equal(declined.opening(), null);
  assert.equal(declined.opening(), null);
  assert.equal(declined.opening(), null);
});

test('an echo requires matching taps and movement, and rolls only once per burst and cooldown', () => {
  const patterns = ['strafing'];
  const input = [1, -1, 1].map(strafe => ({ strafe, forward: 0, duration: 0.1 }));
  let rolls = 0;
  const draws = [0.76, 0.74, 0.9];
  const gestures = createEncounterGestures(socialSettings, () => draws[rolls++]);
  assert.equal(gestures.echo(0, [], input, true), null);
  assert.equal(gestures.echo(0, patterns, [], true), null);
  assert.equal(rolls, 0);
  assert.equal(gestures.echo(0, patterns, input, true), null);
  assert.equal(gestures.echo(2, patterns, input, true), null);
  gestures.echo(0, [], [], true);
  assert.equal(gestures.echo(1, patterns, input, true), null);
  assert.equal(gestures.echo(2, patterns, input, true), null);
  assert.equal(rolls, 1);
  gestures.echo(0, [], [], true);
  assert.deepEqual(gestures.echo(0, patterns, input, true).copy, input);
  assert.equal(rolls, 3);
});

test('automatic mimicking opens by following and can reciprocate recent matching player strafing', () => {
  const player = hallMaze.cellCenter(4, 6);
  const settings = { ...enemySettings, social: { ...socialSettings,
    greetingChance: 0, probeChance: 0, nearChance: 0, midChance: 0 } };
  const enemy = createEnemy({ layout: hall, maze: hallMaze, player, settings, random: () => 0 });
  Object.assign(enemy.position, hallMaze.cellCenter(4, 4));
  enemy.update(0, [player]);
  assert.equal(enemy.action, 'following');
  for (let i = 0; i < 7; i++) {
    enemy.update(0.09, [player], Math.PI / 2, { forward: 0, strafe: i % 2 ? -1 : 1 });
    assert.equal(enemy.action, 'following');
  }
  for (let i = 0; i < 10 && enemy.action !== 'copying'; i++) {
    player.z += i % 2 ? -0.12 : 0.12;
    enemy.update(0.09, [player], Math.PI / 2, { forward: 0, strafe: i % 2 ? -1 : 1 });
  }
  assert.equal(enemy.action, 'copying');
  assert.match(enemy.debugSnapshot(player).reason, /Echoed/);
});

test('blocked social actions fall back without rerolling each frame in a narrow corridor', () => {
  const maze = narrowMaze;
  const position = maze.cellCenter(1, 3);
  const player = maze.cellCenter(1, 5);
  const navigation = createNavigation(narrow, maze);
  assert.equal(createSocialAction({
    name: 'circling', maze, navigation, position, player, copy: [], settings: enemySettings, random: () => 0,
  }), null);
  let calls = 0;
  const enemy = createEnemy({ layout: narrow, maze, player, random: () => { calls++; return 0; } });
  Object.assign(enemy.position, position);
  enemy.forceAction('circling');
  enemy.update(0, [player]);
  assert.ok(enemy.debugSnapshot(player).blocked);
  const initialCalls = calls;
  for (let i = 0; i < 20; i++) enemy.update(0.02, [player]);
  assert.equal(calls, initialCalls);
  assert.deepEqual(enemy.position, position);

  const actions = Object.fromEntries(Object.entries(socialSettings.actions).map(([name, action]) =>
    [name, { ...action, weight: Number(name === 'circling') }]));
  const automatic = createEnemy({
    layout: narrow, maze, player, random: () => 0,
    settings: { ...enemySettings, social: { ...socialSettings, actions, greetingChance: 0 } },
  });
  Object.assign(automatic.position, position);
  automatic.update(0, [player]);
  assert.equal(automatic.action, 'following');
  assert.match(automatic.debugSnapshot(player).reason, /No safe circling/);
  for (let i = 0; i < 20; i++) automatic.update(0.02, [player]);
  assert.equal(automatic.action, 'following');
  assert.ok(automatic.position.x > position.x);
});
