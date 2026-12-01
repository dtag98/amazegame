import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnemy, enemySettings } from './enemy.js';
import { createGaze, createTrackingAim, gazeSettings, trackingSettings } from './gaze.js';

test('a hallway glance stays off-center and tries the other side when the wall blocks its first aim', () => {
  const gaze = createGaze(gazeSettings, () => 0.9);
  gaze.update(0.2, {
    position: { x: 0, z: 0 },
    player: { x: 0, z: -3 },
    bodyYaw: 0,
    visible: false,
    candidates: () => [{ x: 0, z: 3 }],
    canLook: angle => angle <= 0,
  });
  assert.ok(gaze.yaw < -0.05 && gaze.yaw >= -0.16);
});
import { approximateJiggle, createInputHistory, createKeyboardGesture, keyboardSettings, movementVector } from './keyboard-motion.js';
import { createMaze, dimensions } from './maze.js';
import { keepsSeparation, refineMimicRoute } from './mimic-actions.js';
import { createSprint } from './sprint.js';
import { createSocialAction, socialTravelTime } from './social.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
const hall = ['###########', ...Array(9).fill('#.........#'), '###########'];
const hallMaze = createMaze(hall);

test('player tracking waits for the next sample, overshoots and settles', () => {
  const aim = createTrackingAim({ ...trackingSettings, interval: [0.2, 0.2] }, () => 0.5);
  const position = { x: 0, z: 0 };
  const ahead = { x: 0, z: 3 };
  const side = { x: 3, z: 0 };
  near(aim(0, position, ahead, 0), 0);
  near(aim(0.19, position, side, 0), 0);
  near(aim(0.02, position, side, 0), Math.PI / 2 + trackingSettings.overshoot);
  const halfway = aim(0.05, position, side, Math.PI / 2);
  assert.ok(halfway > Math.PI / 2 && halfway < Math.PI / 2 + trackingSettings.overshoot);
  near(aim(0.06, position, side, Math.PI / 2), Math.PI / 2);
});

test('moving aim can land accurately and a stationary player loses the aim bias', () => {
  const settings = { ...trackingSettings, interval: [0.2, 0.2] };
  const position = { x: 0, z: 0 };
  const away = { x: 0, z: 3 };
  const side = { x: 3, z: 0 };
  const exact = createTrackingAim(settings, () => 0.1);
  near(exact(0, position, away, 0), 0);
  near(exact(0.21, position, side, 0), Math.PI / 2);
  const biased = createTrackingAim(settings, () => 0.9);
  assert.ok(biased(0, position, away, 0) > 0);
  assert.ok(biased(0.2, position, away, 0) > 0);
  near(biased(0.15, position, away, 0), 0);
  near(biased(0.03, { x: 1, z: 0 }, away, 0), Math.atan2(-1, 3));
});

test('ordinary tracking checks a corridor and looks back at the same stationary player', () => {
  const gaze = createGaze({ ...gazeSettings, hold: [0.6, 0.6], interval: [0.6, 0.6], turnSpeed: [2, 2] }, () => 0);
  const player = { x: 0, z: 3 };
  const context = { position: { x: 0, z: 0 }, player, bodyYaw: 0, visible: true, tracking: true,
    candidates: () => [player, { x: 3, z: 2 }] };
  gaze.update(0.05, context);
  assert.ok(gaze.yaw > 0);
  for (let i = 0; i < 8; i++) gaze.update(0.1, context);
  const returning = gaze.yaw;
  assert.ok(returning > 0);
  for (let i = 0; i < 3; i++) gaze.update(0.1, context);
  near(gaze.yaw, 0);
  for (let i = 0; i < 4; i++) gaze.update(0.1, context);
  assert.ok(gaze.yaw > 0);
});

test('following slows to its inside gap and waits for the outside gap before resuming', () => {
  const player = hallMaze.cellCenter(4, 7);
  const settings = {
    ...enemySettings,
    followOffset: { ...enemySettings.followOffset, lateral: [0, 0] },
    drift: { ...enemySettings.drift, pause: [30, 30] },
    actions: { ...enemySettings.actions, following: { ...enemySettings.actions.following, duration: [30, 30] } },
  };
  const enemy = createEnemy({ layout: hall, maze: hallMaze, player, settings, random: () => 0.5 });
  Object.assign(enemy.position, hallMaze.cellCenter(4, 4));
  enemy.forceAction('following');
  const gap = () => Math.hypot(enemy.position.x - player.x, enemy.position.z - player.z);
  let slowed = false;
  for (let frame = 0; frame < 60; frame++) {
    const before = gap();
    enemy.update(0.05, [player]);
    const distanceMoved = before - gap();
    slowed ||= before < 3.3 && distanceMoved > 0 && distanceMoved < settings.walkSpeed * 0.05;
  }
  assert.ok(slowed);
  near(gap(), 2.75);
  player.x += 0.5;
  enemy.update(0.05, [player]);
  near(gap(), 3.25);
  assert.equal(enemy.debugSnapshot(player).blocked, false);
  player.x += 0.3;
  enemy.update(0.05, [player]);
  assert.ok(gap() < 3.55);
});

test('following holds, makes a short clear sideways step, then pauses or stays still if boxed in', () => {
  const settings = { ...enemySettings,
    drift: { ...enemySettings.drift, pause: [0.6, 0.6], distance: [0.4, 0.4] },
    actions: { ...enemySettings.actions, following: { ...enemySettings.actions.following, duration: [30, 30] } },
  };
  const run = (layout, maze, player) => {
    const enemy = createEnemy({ layout, maze, player, settings, random: () => 0.5 });
    const start = { x: player.x - 2.7, z: player.z };
    Object.assign(enemy.position, start);
    enemy.forceAction('following');
    const frames = count => {
      for (let i = 0; i < count; i++) {
        const before = { ...enemy.position };
        enemy.update(0.05, [player]);
        assert.ok(maze.canOccupy(enemy.position.x, enemy.position.z, settings.radius));
        assert.ok(keepsSeparation(before, enemy.position, player, settings.separation));
      }
    };
    frames(10);
    assert.deepEqual(enemy.position, start);
    frames(9);
    return { enemy, start, frames };
  };
  const open = run(hall, hallMaze, hallMaze.cellCenter(4, 7));
  near(open.enemy.position.x, open.start.x);
  near(Math.abs(open.enemy.position.z - open.start.z), 0.4);
  const paused = { ...open.enemy.position };
  open.frames(7);
  assert.deepEqual(open.enemy.position, paused);

  const tight = ['################', '#..............#', '################'];
  const narrow = createMaze(tight, { ...dimensions, corridorWidth: 0.8, wallThickness: 0.4 });
  const boxed = run(tight, narrow, narrow.cellCenter(1, 9));
  assert.deepEqual(boxed.enemy.position, boxed.start);
  assert.equal(boxed.enemy.debugSnapshot(narrow.cellCenter(1, 9)).blocked, false);
});

test('jiggle replies trim the edges and can miss, drop, or add a tap without losing the rhythm', () => {
  const input = [0, 1, 0, -1, 0, 1, 0].map(strafe => ({ strafe, forward: 0, duration: 0.1 }));
  const reply = (chance, type) => {
    const draws = [chance, type, 0.5];
    return approximateJiggle(input, 'strafe', keyboardSettings, () => draws.shift());
  };
  const sequence = beats => beats.map(beat => beat.strafe);
  assert.deepEqual(reply(0.31, 0), input.slice(1, -1));
  assert.deepEqual(sequence(reply(0.29, 0)), [1, 0, -1, 0, -1]);
  assert.deepEqual(sequence(reply(0.29, 0.5)), [1, 0, -1]);
  assert.deepEqual(sequence(reply(0.29, 0.8)), [1, 0, -1, 0, 1, 0, -1]);
  assert.deepEqual(sequence(input), [0, 1, 0, -1, 0, 1, 0]);
});

test('uneven circling uses one slower leg and falls back to a clear even arc', () => {
  const player = hallMaze.cellCenter(4, 4);
  const position = hallMaze.cellCenter(4, 6);
  const radius = position.x - player.x;
  const tosses = [0.5, 0.5, 0.5, 0.5, 0.5, 0.1, 0.2, 0.5, 0.8, 0.9, 0.4, 0.1, 0.5];
  const makeCircle = maze => {
    let index = 0;
    return createSocialAction({ name: 'circling', position, player, maze, settings: enemySettings,
      random: () => tosses[index++] ?? 0.5 });
  };
  const uneven = makeCircle(hallMaze);
  assert.equal(uneven.route.filter(beat => beat.speed < uneven.speed).length, 1);
  assert.ok(uneven.route.some(({ point }) => Math.abs(Math.hypot(point.x - player.x, point.z - player.z) - radius) > 0.05));
  let previous = position;
  for (const { point } of uneven.route) {
    assert.ok(hallMaze.hasClearSegment(previous, point, enemySettings.radius));
    assert.ok(keepsSeparation(previous, point, player, enemySettings.separation));
    previous = point;
  }
  near(uneven.remaining, socialTravelTime(position, uneven.route, uneven.speed));
  const even = makeCircle({
    hasClearSegment: (from, to, clearance) => hallMaze.hasClearSegment(from, to, clearance) &&
      Math.abs(Math.hypot(to.x - player.x, to.z - player.z) - radius) < 1e-6,
  });
  for (const { point } of even.route) near(Math.hypot(point.x - player.x, point.z - player.z), radius);
});

test('generated taps can hesitate once or repeat a direction and then return to the sequence', () => {
  const gesture = (name, mistakeChance, mistakeType) => {
    const draws = [0.5, ...(name === 'wasd-spam' ? [0.5] : []), 0, 0, mistakeType];
    return createKeyboardGesture(name, [], 0, 1, 2, 3.5, { ...keyboardSettings, mistakeChance },
      () => draws.shift() ?? 0.5);
  };
  for (const name of ['w-s-spam', 'a-d-spam', 'wasd-spam']) {
    const regular = gesture(name, 0, 0);
    const repeat = gesture(name, 1, 0);
    const hesitate = gesture(name, 1, 0.75);
    const directions = steps => steps.map(({ forward, strafe }) => [forward, strafe]);
    const expected = directions(regular.steps);
    assert.deepEqual(directions(hesitate.steps), expected);
    assert.deepEqual(directions(repeat.steps), expected.with(2, expected[0]));
    near(hesitate.steps[1].duration - 0.0525, 0.12);
    assert.deepEqual(hesitate.steps.slice(2), repeat.steps.slice(2).with(0, hesitate.steps[2]));
    near(repeat.speed, 3.5);
    near(hesitate.speed, repeat.speed);
  }
});

test('keyboard history keeps short changes and pauses and clips to the replay window', () => {
  const history = createInputHistory(1.6);
  history.record(0.45, { forward: 1, strafe: 1 });
  history.record(0.17, { forward: 0, strafe: 0 });
  history.record(0.4, { forward: -1, strafe: 0 });
  history.record(0.12, { forward: -1, strafe: 0 });
  const recent = history.recent(1);
  assert.deepEqual(recent.map(({ forward, strafe }) => [forward, strafe]), [[1, 1], [0, 0], [-1, 0]]);
  for (const [index, expected] of [0.31, 0.17, 0.52].entries()) near(recent[index].duration, expected);
  const replay = createKeyboardGesture('copying', recent, 0, 1, 2, 3.5, keyboardSettings, () => 0.5);
  near(replay.steps[0].duration, 0.165);
  assert.deepEqual(replay.steps.slice(1), recent);
  assert.deepEqual(movementVector(0, 0, replay.yaw), { x: 0, z: 0 });
  const diagonal = movementVector(1, 1, replay.yaw);
  near(Math.hypot(diagonal.x, diagonal.z), 1);
  near(diagonal.x, Math.SQRT1_2);
  near(diagonal.z, -Math.SQRT1_2);
});

test('gesture speed is sampled once and keyboard changes remain normalized', () => {
  for (const name of ['w-s-spam', 'a-d-spam', 'wasd-spam', 'copying']) {
    const input = [{ forward: 1, strafe: 1, duration: 0.15 }];
    for (const [roll, multiplier] of [[0, 0.95], [0.5, 1], [1, 1.05]]) {
      let call = 0;
      const gesture = createKeyboardGesture(name, input, 0, 1, 3, 3.5, keyboardSettings,
        () => call++ === 0 ? roll : 1 - roll);
      near(gesture.speed, 3.5 * multiplier);
      for (const { forward, strafe } of gesture.steps) {
        const vector = movementVector(forward, strafe, gesture.yaw);
        near(Math.hypot(vector.x, vector.z), forward || strafe ? 1 : 0);
      }
    }
  }
});

test('the mimic strafes at its sampled speed while its body faces its gaze', () => {
  const player = hallMaze.cellCenter(4, 6);
  const enemy = createEnemy({ layout: hall, maze: hallMaze, player, random: () => 0.4, gazeRandom: () => 0 });
  Object.assign(enemy.position, hallMaze.cellCenter(4, 4));
  enemy.forceAction('a-d-spam');
  let independent = false;
  let movingFrames = 0;
  let maxSpeed = 0;
  for (let frame = 0; frame < 40; frame++) {
    enemy.update(0.01, [player]);
    const debug = enemy.debugSnapshot(player);
    near(enemy.position.x, hallMaze.cellCenter(4, 4).x);
    if (debug.moveHeading !== null) {
      movingFrames++;
      maxSpeed = Math.max(debug.speed, maxSpeed);
      assert.ok(debug.speed <= enemySettings.walkSpeed * 0.99 + 1e-6);
      independent ||= Math.abs(Math.sin(debug.moveHeading - enemy.facingYaw)) > 0.3;
      assert.equal(debug.lookHeading, enemy.facingYaw);
    }
  }
  near(maxSpeed, enemySettings.walkSpeed * 0.99);
  assert.ok(movingFrames > 10 && independent);
});

test('independent routes use safe off-center shortcuts and retain bends at walls', () => {
  const layout = ['#########', '#...#...#', '###.#.#.#', '#.....#.#', '#.###.#.#', '#.......#', '#########'];
  const maze = createMaze(layout);
  const position = maze.cellCenter(1, 2);
  const player = maze.cellCenter(1, 1);
  const toRoute = (cells, grid) => cells.map(([row, column]) => ({ cell: { row, column }, point: grid.cellCenter(row, column) }));
  const straight = toRoute([[4, 4], [4, 5], [4, 6]], hallMaze);
  const clear = refineMimicRoute(straight, hallMaze, hallMaze.cellCenter(4, 4), hallMaze.cellCenter(4, 2), enemySettings, () => 0.8);
  assert.equal(clear.length, 1);
  assert.ok(Math.abs(clear[0].point.z - straight.at(-1).point.z) > 0.6);
  const gridRoute = toRoute([[1, 2], [1, 3], [2, 3], [3, 3], [3, 4], [3, 5]], maze);
  const around = refineMimicRoute(gridRoute, maze, position, player, enemySettings, () => 0);
  assert.ok(around.length > 1 && around.length < gridRoute.length);
  assert.equal(maze.hasClearSegment(position, around.at(-1).point, enemySettings.radius), false);
  let previous = position;
  for (const { point } of around) {
    assert.ok(maze.hasClearSegment(previous, point, enemySettings.radius));
    assert.ok(keepsSeparation(previous, point, player, enemySettings.separation));
    previous = point;
  }
});

test('nearby sprint onset can interrupt a glance, rolls once, and respects cooldown', () => {
  const position = { x: 0, z: 0 };
  const player = { x: 3, z: 0 };
  const context = { position, player, visible: true, bodyYaw: 0, sprinted: false, candidates: () => [{ x: -4, z: 1 }] };
  const settings = { ...gazeSettings, hold: [3, 3] };
  const responsive = createGaze(settings, () => 0);
  responsive.update(0.1, context);
  const before = responsive.yaw;
  responsive.update(0.1, { ...context, sprinted: true });
  assert.equal(responsive.reason, 'Player started sprinting nearby');
  assert.ok(responsive.yaw > before);
  near(responsive.yaw - before, 0.1 * settings.turnSpeed[0]);

  let draws = 0;
  const skipped = createGaze(settings, () => { draws++; return 0.99; });
  skipped.update(0.1, context);
  const firstDraws = draws;
  skipped.update(0.1, { ...context, sprinted: true });
  assert.equal(draws, firstDraws + 1);
  assert.equal(skipped.reason, null);
  for (let i = 0; i < 4; i++) skipped.update(0.1, { ...context, sprinted: true });
  skipped.update(0.1, context);
  skipped.update(0.1, { ...context, sprinted: true });
  assert.equal(draws, firstDraws + 1);
  skipped.update(0.8, context);
  skipped.update(0.1, { ...context, sprinted: true });
  assert.equal(draws, firstDraws + 2);
});

test('rapid approach can interrupt a glance but enemy movement alone cannot', () => {
  const context = { position: { x: 0, z: 0 }, player: { x: 4, z: 0 }, visible: true, bodyYaw: 0,
    sprinted: false, candidates: () => [{ x: -4, z: 1 }] };
  const gaze = createGaze(gazeSettings, () => 0);
  gaze.update(0.1, context);
  gaze.update(0.1, { ...context, position: { x: 0.8, z: 0 } });
  assert.equal(gaze.reason, null);
  gaze.update(0.1, { ...context, player: { x: 3.2, z: 0 } });
  assert.equal(gaze.reason, 'Player approached quickly');
});

test('holding sprint only reports an onset when sprint movement succeeds', () => {
  const sprint = createSprint();
  assert.equal(sprint.update(0.1, true), false);
  assert.equal(sprint.update(0.1, true, () => false), false);
  assert.equal(sprint.update(0.1, false, () => true), false);
  assert.equal(sprint.update(0.1, true, () => true), true);
});
