import assert from 'node:assert/strict';
import test from 'node:test';
import { approachSpeed, createEnemy, enemySettings } from './enemy.js';
import { layout as fullLayout } from './layout.js';
import { createMaze } from './maze.js';
import { createMimicAction, findPassingRoute, keepsSeparation, playerDistances, sampleRange, selectAction } from './mimic-actions.js';
import { createMinimap, mapPoint } from './minimap.js';
import { createNavigation, distanceBetween } from './navigation.js';

const layout = [
  '#########',
  '#...#...#',
  '###.#.#.#',
  '#.....#.#',
  '#.###.#.#',
  '#.......#',
  '#########',
];
const maze = createMaze(layout);
const start = { row: 1, column: 1 };
const spawn = start;
const goal = { row: 1, column: 7 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} vs ${expected}`);
const corridor = ['#############', '#...........#', '#############'];
const corridorMaze = createMaze(corridor);

function copyFixture(roll, leading = false) {
  const open = ['###########', ...Array(7).fill('#.........#'), '###########'];
  const copyMaze = createMaze(open);
  const player = copyMaze.cellCenter(4, 5);
  const settings = { ...settingsFor('following'), social: enemySettings.social,
    mimicDurationMin: 30, mimicDurationMax: 30, leading: { ...enemySettings.leading, chance: Number(leading) } };
  const enemy = createEnemy({ layout: open, maze: copyMaze, player, settings, random: () => roll });
  Object.assign(enemy.position, { x: player.x, z: player.z + (leading ? -2.2 : 2.2) });
  enemy.forceState('trusted');
  enemy.automatic();
  const tick = (axis, sign = 0) => {
    if (axis === 'strafe') player.x += sign * 0.18;
    if (axis === 'forward') player.z -= sign * 0.18;
    enemy.update(0.1, [player], 0, {
      strafe: axis === 'strafe' ? sign : 0,
      forward: axis === 'forward' ? sign : 0,
    });
  };
  tick();
  return { enemy, tick };
}

test('trusted movement copying is more likely for A/D than W/S and only rolls once per burst', () => {
  const copies = (axis, roll) => {
    const { enemy, tick } = copyFixture(roll);
    let count = 0;
    let wasCopying = false;
    for (let step = 0; step < 70; step++) {
      tick(axis, Math.floor(step / 2) % 2 === 0 ? 1 : -1);
      const copying = enemy.action === 'copying';
      if (copying && !wasCopying) count++;
      wasCopying = copying;
    }
    return count;
  };
  assert.equal(copies('strafe', 0.60), 1);
  assert.equal(copies('strafe', 0.65), 0);
  assert.equal(copies('forward', 0.44), 1);
  assert.equal(copies('forward', 0.45), 0);
});

test('a copy needs fresh movement and a new burst after the cooldown', () => {
  const { enemy, tick } = copyFixture(0.6);
  const idle = count => {
    for (let frame = 0; frame < count; frame++) tick();
  };
  const burst = () => {
    let copied = false;
    for (const sign of [1, 1, -1, -1, 1, 1]) {
      tick('strafe', sign);
      copied ||= enemy.action === 'copying';
    }
    return copied;
  };
  assert.equal(burst(), true);
  idle(17);
  assert.equal(enemy.action, 'following');
  assert.equal(burst(), false);
  idle(20);
  assert.equal(enemy.action, 'following');
  assert.equal(burst(), true);
});

test('a fresh A/D burst can interrupt a lead', () => {
  const { enemy, tick } = copyFixture(0, true);
  for (let frame = 0; frame < 30 && enemy.action !== 'leading'; frame++) {
    if (frame === 10) tick('forward', 1);
    else tick();
  }
  assert.equal(enemy.action, 'leading');
  for (const sign of [1, 1, -1, -1, 1, 1]) tick('strafe', sign);
  assert.equal(enemy.action, 'copying');
});

test('a lead favors a reachable dead end and gives up if the player stays behind', () => {
  const player = corridorMaze.cellCenter(1, 7);
  const position = corridorMaze.cellCenter(1, 8);
  const navigation = createNavigation(corridor, corridorMaze);
  const settings = { ...settingsFor('following'), mimicDurationMin: 30, mimicDurationMax: 30 };
  const lead = createMimicAction({
    name: 'leading', maze: corridorMaze, navigation, position, player, playerYaw: -Math.PI / 2,
    fromPlayer: playerDistances(navigation, player), settings, random: () => 0,
  });
  assert.deepEqual(lead.route.at(-1).cell, { row: 1, column: 11 });

  let playerOccluded = false;
  const watchedMaze = { ...corridorMaze,
    hasClearSegment(from, to, radius) {
      if (playerOccluded && to === player) return false;
      return corridorMaze.hasClearSegment(from, to, radius);
    },
  };
  const enemy = createEnemy({ layout: corridor, maze: watchedMaze, player, settings, random: () => 0 });
  Object.assign(enemy.position, position);
  enemy.forceState('trusted');
  enemy.automatic();
  for (let step = 0; step < 25 && enemy.action !== 'leading'; step++) {
    if (step === 10) player.x += 0.18;
    enemy.update(0.1, [player], -Math.PI / 2);
  }
  assert.equal(enemy.action, 'leading');
  for (let step = 0; step < 6; step++) enemy.update(0.1, [player], -Math.PI / 2);
  const beforeCorner = enemy.position.x;
  playerOccluded = true;
  for (let step = 0; step < 2; step++) enemy.update(0.1, [player], -Math.PI / 2);
  assert.equal(enemy.action, 'leading');
  assert.ok(enemy.position.x > beforeCorner);
  playerOccluded = false;
  for (let step = 0; step < 50; step++) enemy.update(0.1, [player], -Math.PI / 2);
  assert.ok(enemy.position.x > position.x);
  assert.equal(enemy.action, 'following');
});

test('a trusted mimic settles at its follow gap and walks again when the player moves', () => {
  const player = corridorMaze.cellCenter(1, 6);
  const settings = { ...enemySettings, mimicDurationMin: 30, mimicDurationMax: 30 };
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, settings, random: () => 0 });
  Object.assign(enemy.position, { x: player.x - 2, z: player.z });
  enemy.forceState('trusted');
  enemy.automatic();
  for (let tick = 0; tick < 20; tick++) enemy.update(0.05, [player], -Math.PI / 2);
  const settled = { ...enemy.position };
  for (let tick = 0; tick < 70; tick++) enemy.update(0.05, [player], -Math.PI / 2);
  assert.deepEqual(enemy.position, settled);
  assert.equal(enemy.action, 'following');
  player.x += 1;
  for (let tick = 0; tick < 8; tick++) enemy.update(0.05, [player], -Math.PI / 2);
  assert.ok(enemy.position.x > settled.x);
});

test('a trusted follower matches a sprint briefly and ignores a second onset during cooldown', () => {
  const player = corridorMaze.cellCenter(1, 7);
  const settings = { ...settingsFor('following'), mimicDurationMin: 30, mimicDurationMax: 30,
    leading: { ...enemySettings.leading, chance: 0 } };
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, settings, random: () => 0 });
  Object.assign(enemy.position, { x: player.x - 4, z: player.z });
  enemy.forceState('trusted');
  enemy.automatic();
  enemy.update(0.05, [player], -Math.PI / 2);
  const speeds = [];
  for (let frame = 0; frame < 12; frame++) {
    player.x += 0.16;
    enemy.update(0.05, [player], -Math.PI / 2, { forward: 1, sprinted: frame !== 7 });
    speeds.push(enemy.debugSnapshot(player).speed);
  }
  assert.ok(speeds[0] > settings.walkSpeed);
  assert.ok(speeds.slice(5).every(speed => speed <= settings.walkSpeed + 1e-6));
});

test('the mimic can take a clear path into the player’s view and lead along an ordinary corridor', () => {
  const open = ['###########', ...Array(7).fill('#.........#'), '###########'];
  const openMaze = createMaze(open);
  const navigation = createNavigation(open, openMaze);
  const player = openMaze.cellCenter(4, 4);
  const position = { x: player.x - 2.5, z: player.z };
  const lead = createMimicAction({
    name: 'leading', maze: openMaze, navigation, position, player, playerYaw: -Math.PI / 2,
    fromPlayer: playerDistances(navigation, player), settings: enemySettings, random: () => 0,
  });
  assert.ok(lead.route.at(-1).point.x > player.x);
  let previous = position;
  for (const { point } of lead.route) {
    assert.ok(openMaze.hasClearSegment(previous, point, enemySettings.radius));
    assert.ok(keepsSeparation(previous, point, player, enemySettings.separation));
    previous = point;
  }
});

function settingsFor(action) {
  const actions = Object.fromEntries(Object.entries(enemySettings.actions).map(([name, config]) =>
    [name, { ...config, weight: Number(name === action) }]));
  return { ...enemySettings, spawnPathDistance: 3, spawnStraightDistance: 3, actions,
    social: { ...enemySettings.social, enabled: false },
    cautious: { ...enemySettings.cautious, trustTime: 0, gap: [5, 5] },
    followOffset: { ...enemySettings.followOffset, enabled: false },
    freeMovement: { ...enemySettings.freeMovement, enabled: false } };
}

test('BFS picks a shortest route through walkable orthogonal cells', () => {
  const navigation = createNavigation(layout, maze);
  const search = navigation.search(start);
  const route = search.routeTo(goal);
  assert.deepEqual(route[0], start);
  assert.deepEqual(route.at(-1), goal);
  assert.equal(route.length, 11);
  assert.equal(search.distanceTo(goal), 15);
  route.forEach(({ row, column }, index) => {
    assert.equal(layout[row][column], '.');
    if (index > 0) {
      const previous = route[index - 1];
      assert.equal(Math.abs(row - previous.row) + Math.abs(column - previous.column), 1);
    }
  });
  assert.equal(search.routeTo({ row: 1, column: 4 }), null);
});

test('target selection uses shortest reachable maze distance', () => {
  const navigation = createNavigation(layout, maze);
  const fartherByRoute = maze.cellCenter(3, 1);
  const nearerByRoute = maze.cellCenter(3, 3);
  const source = maze.cellCenter(start.row, start.column);
  assert.ok(distanceBetween(source, fartherByRoute) < distanceBetween(source, nearerByRoute));
  assert.equal(navigation.selectTarget(start, [fartherByRoute, nearerByRoute]).player, nearerByRoute);

  const split = ['#######', '#..#..#', '#######'];
  const splitMaze = createMaze(split);
  const splitNavigation = createNavigation(split, splitMaze);
  assert.equal(splitNavigation.search(start).routeTo({ row: 1, column: 4 }), null);
  assert.equal(splitNavigation.selectTarget(start, [splitMaze.cellCenter(1, 4)]), null);
});

test('random default spawns are reachable and separated from the player', () => {
  const fullMaze = createMaze(fullLayout);
  const navigation = createNavigation(fullLayout, fullMaze);
  const player = fullMaze.cellCenter(spawn.row, spawn.column);
  const search = navigation.search(spawn);
  const positions = [0, 0.5, 0.999].map(value => {
    const { position } = createEnemy({ layout: fullLayout, maze: fullMaze, player, random: () => value });
    const distance = search.distanceTo(navigation.cellAt(position));
    assert.ok(Number.isFinite(distance) && distance >= enemySettings.spawnPathDistance);
    assert.ok(distanceBetween(position, player) >= enemySettings.spawnStraightDistance);
    return position;
  });
  assert.equal(new Set(positions.map(({ x, z }) => `${x},${z}`)).size, positions.length);
});

test('approach speed ramps with remaining route distance and clamps at both ends', () => {
  near(approachSpeed(100), 2);
  near(approachSpeed(20), 2);
  near(approachSpeed(12.5), 2.75);
  near(approachSpeed(5), 3.5);
  near(approachSpeed(0), 3.5);
});

test('the hunt ramps at five-second steps, caps out and skips trust at maximum impatience', () => {
  const hall = ['#'.repeat(42), '#' + '.'.repeat(40) + '#', '#'.repeat(42)];
  const space = createMaze(hall);
  const far = space.cellCenter(1, 32);
  const enemy = createEnemy({ layout: hall, maze: space, player: far, random: () => 0 });
  Object.assign(enemy.position, space.cellCenter(1, 3));
  enemy.update(4.95, []);
  assert.equal(enemy.debugSnapshot(far).huntStep, 0);
  enemy.update(0.05, [far]);
  near(enemy.debugSnapshot(far).speed, 2.65);
  enemy.update(5, []);
  assert.equal(enemy.debugSnapshot(far).huntStep, 2);
  enemy.update(30, []);
  assert.equal(enemy.debugSnapshot(far).huntStep, 3);
  const close = { x: enemy.position.x + 4, z: enemy.position.z };
  enemy.update(0, [close]);
  assert.equal(enemy.state, 'chasing');
  assert.equal(enemy.debugSnapshot(close).huntStep, 0);
  assert.equal(enemy.debugSnapshot(close).impatience, 3);
});

test('search expiry preserves impatience and an early step shortens the cautious and trusted timers', () => {
  const player = corridorMaze.cellCenter(1, 6);
  const settings = { ...enemySettings, social: { ...enemySettings.social, enabled: false } };
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, settings, random: () => 0 });
  enemy.forceState('searching');
  enemy.automatic();
  enemy.update(8, []);
  assert.equal(enemy.state, 'approaching');
  assert.equal(enemy.debugSnapshot(player).huntStep, 1);
  Object.assign(enemy.position, { x: player.x - 3.5, z: player.z });
  enemy.update(0, [player]);
  assert.equal(enemy.state, 'cautious');
  assert.equal(enemy.debugSnapshot(player).huntStep, 0);
  enemy.update(1.99, [player]);
  assert.equal(enemy.state, 'cautious');
  enemy.update(0.02, [player]);
  assert.equal(enemy.state, 'trusted');
  near(enemy.debugSnapshot(player).disguiseTime, 4);
});

test('lost-player Searching gains speed at the first step', () => {
  const player = corridorMaze.cellCenter(1, 6);
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, random: () => 0,
    settings: { ...enemySettings, walkSpeed: 0 } });
  Object.assign(enemy.position, corridorMaze.cellCenter(1, 3));
  enemy.forceState('searching');
  enemy.update(4.95, []);
  near(enemy.debugSnapshot(player).speed, 0);
  enemy.update(0.05, []);
  assert.equal(enemy.state, 'searching');
  near(enemy.debugSnapshot(player).speed, 0.65);
  enemy.update(0, [player]);
  assert.equal(enemy.state, 'searching');
  assert.equal(enemy.debugSnapshot(player).huntStep, 0);
});

test('a stationary player earns trust after one cautious check and gets uninterrupted following', () => {
  const player = corridorMaze.cellCenter(1, 6);
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, random: () => 0 });
  Object.assign(enemy.position, { x: player.x - 4.8, z: player.z });
  enemy.update(0, [player]);
  assert.equal(enemy.state, 'cautious');
  assert.equal(enemy.action, null);
  let checks = 0;
  let checking = false;
  for (let frame = 0; frame < 140 && enemy.state === 'cautious'; frame++) {
    enemy.update(0.05, [player]);
    const checkingNow = enemy.action === 'a-d-spam';
    if (checkingNow && !checking) checks++;
    checking = checkingNow;
  }
  assert.equal(checks, 1);
  assert.equal(enemy.state, 'trusted');
  for (let frame = 0; frame < 65; frame++) {
    enemy.update(0.05, [player]);
    assert.equal(enemy.action, 'following');
  }
});

test('following commits to an off-center waypoint and gives it up when a wall blocks the target', () => {
  const player = maze.cellCenter(3, 5);
  const enemy = createEnemy({ layout, maze, player, random: () => 0 });
  Object.assign(enemy.position, maze.cellCenter(3, 1));
  enemy.forceAction('following');
  enemy.update(0.05, [player]);
  const first = enemy.debugSnapshot(player).path[0];
  assert.ok(first && Math.abs(first.z - player.z) >= 0.2);
  enemy.update(0.05, [player]);
  assert.deepEqual(enemy.debugSnapshot(player).path[0], first);
  Object.assign(player, maze.cellCenter(1, 2));
  assert.equal(maze.hasClearSegment(enemy.position, player, enemySettings.radius), false);
  enemy.update(0.05, [player]);
  const path = enemy.debugSnapshot(player).path;
  assert.notDeepEqual(path[0], first);
  assert.ok(maze.canOccupy(enemy.position.x, enemy.position.z, enemySettings.radius));
});

test('trusted following pauses before taking a small sidestep at its preferred distance', () => {
  const player = corridorMaze.cellCenter(1, 6);
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, random: () => 0 });
  const nearPlayer = { x: player.x - 1.75, z: player.z };
  Object.assign(enemy.position, nearPlayer);
  enemy.forceAction('following');
  for (let i = 0; i < 10; i++) enemy.update(0.05, [player]);
  assert.deepEqual(enemy.position, nearPlayer);
  for (let i = 0; i < 8; i++) enemy.update(0.05, [player]);
  near(enemy.position.x, nearPlayer.x);
  near(Math.abs(enemy.position.z - nearPlayer.z), 0.25);
  assert.ok(corridorMaze.canOccupy(enemy.position.x, enemy.position.z, enemySettings.radius));
  const resting = { ...enemy.position };
  enemy.update(0.2, [player]);
  assert.deepEqual(enemy.position, resting);
});

test('an occluding wall prevents the mimic transition even inside five meters', () => {
  const occluded = ['#######', '#.#...#', '#.....#', '#######'];
  const blockedMaze = createMaze(occluded);
  const player = blockedMaze.cellCenter(1, 1);
  const enemy = createEnemy({
    layout: occluded, maze: blockedMaze, player, random: () => 0,
    settings: { ...enemySettings, spawnPathDistance: 6, spawnStraightDistance: 3 },
  });
  near(distanceBetween(enemy.position, player), 3);
  assert.equal(blockedMaze.hasClearSegment(enemy.position, player), false);
  assert.equal(blockedMaze.hasClearSegment(player, blockedMaze.cellCenter(2, 1)), true);
  enemy.update(0, [player]);
  assert.equal(enemy.state, 'approaching');
});

test('the enemy rounds corners and intersections, then pursues after losing sight', () => {
  const player = maze.cellCenter(goal.row, goal.column);
  const enemy = createEnemy({ layout, maze, player, random: () => 0,
    settings: { ...enemySettings, captureDistance: 0 } });
  const states = new Set();
  const crossed = new Set();
  for (let frame = 0; frame < 360; frame++) {
    enemy.update(0.05, [player]);
    const { x, z } = enemy.position;
    assert.equal(maze.canOccupy(x, z, enemySettings.radius), true);
    crossed.add(`${Math.round(z / maze.spacing)},${Math.round(x / maze.spacing)}`);
    states.add(enemy.state);
  }
  assert.deepEqual([...states], ['approaching', 'cautious', 'trusted', 'chasing']);
  assert.ok(crossed.has('2,3') && crossed.has('3,3') && crossed.has('3,4'));
  near(distanceBetween(enemy.position, player), enemySettings.chaseStopDistance);
  Object.assign(player, maze.cellCenter(3, 3));
  assert.equal(maze.hasClearSegment(enemy.position, player), false);
  for (let frame = 0; frame < 140; frame++) {
    enemy.update(0.05, [player]);
    assert.equal(enemy.state, 'chasing');
    assert.equal(maze.canOccupy(enemy.position.x, enemy.position.z, enemySettings.radius), true);
  }
  near(distanceBetween(enemy.position, player), enemySettings.chaseStopDistance);
});

test('mimic duration is sampled once at the low, middle, and high ends', () => {
  const straight = ['#########', '#.......#', '#########'];
  const straightMaze = createMaze(straight);
  const player = straightMaze.cellCenter(1, 1);
  for (const [roll, duration] of [[0, 5], [0.5, 10], [0.999, 14.99]]) {
    let draws = 0;
    const enemy = createEnemy({
      layout: straight, maze: straightMaze, player, random: () => draws++ === 2 ? roll : 0,
      settings: { ...settingsFor('observing'), ambush: { ...enemySettings.ambush, chance: 0 } },
    });
    enemy.update(0, [player]);
    assert.equal(enemy.state, 'trusted');
    Object.assign(enemy.position, { x: player.x + 1.3, z: player.z });
    enemy.update(duration - 0.001, [player]);
    assert.equal(enemy.state, 'trusted');
    enemy.update(0.002, [player]);
    assert.equal(enemy.state, 'chasing');
  }
});

test('mimic waits for an opening after the disguise timer', () => {
  const player = corridorMaze.cellCenter(1, 1);
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, player, random: () => 0,
    settings: { ...settingsFor('observing'), walkSpeed: 0, ambush: { ...enemySettings.ambush, chance: 0 } },
  });
  enemy.update(0, [player]);
  Object.assign(player, corridorMaze.cellCenter(1, 9));
  enemy.update(5, [player]);
  assert.equal(enemy.state, 'trusted');
  Object.assign(player, corridorMaze.cellCenter(1, 1));
  Object.assign(enemy.position, { x: player.x + 1.3, z: player.z });
  enemy.update(0.05, [player]);
  assert.equal(enemy.state, 'chasing');
  assert.equal(enemy.action, null);
});

test('mimic waits for visibility before using the five-second fallback reveal', () => {
  const player = maze.cellCenter(1, 3);
  const enemy = createEnemy({ layout, maze, player, random: () => 0,
    settings: { ...settingsFor('observing'), walkSpeed: 0 } });
  enemy.update(0, [player]);
  assert.equal(enemy.state, 'trusted');
  Object.assign(player, maze.cellCenter(3, 3));
  assert.ok(distanceBetween(enemy.position, player) < enemySettings.attackDistance);
  assert.equal(maze.hasClearSegment(enemy.position, player), false);
  enemy.update(5, [player]);
  enemy.update(4.99, [player]);
  assert.equal(enemy.state, 'trusted');
  enemy.update(0.02, [player]);
  assert.equal(enemy.state, 'trusted');
  Object.assign(player, maze.cellCenter(1, 3));
  assert.ok(distanceBetween(enemy.position, player) > enemySettings.ambush.distance);
  enemy.update(0, [player]);
  assert.equal(enemy.state, 'chasing');
});

test('ambush prefers a rear opening, waits briefly in view, and restarts the wait if the player leaves', () => {
  const settings = { ...settingsFor('following'), walkSpeed: 0,
    ambush: { ...enemySettings.ambush, chance: 1 } };
  const start = () => {
    const player = corridorMaze.cellCenter(1, 1);
    const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, settings, random: () => 0 });
    const place = distance => Object.assign(enemy.position, { x: player.x + distance, z: player.z });
    place(1.3);
    enemy.update(0, [player]);
    return { enemy, player, place };
  };
  const toward = -Math.PI / 2;
  const away = Math.PI / 2;
  const ambusher = start();
  ambusher.enemy.update(5, [ambusher.player], toward);
  assert.equal(ambusher.enemy.state, 'trusted');
  ambusher.enemy.update(0, [ambusher.player], away);
  assert.equal(ambusher.enemy.state, 'chasing');
  assert.match(ambusher.enemy.debugSnapshot(ambusher.player).reason, /Ambushed/);

  const patient = start();
  patient.enemy.update(6.5, [patient.player], toward);
  assert.equal(patient.enemy.state, 'trusted');
  patient.place(2);
  patient.enemy.update(0.1, [patient.player], toward);
  patient.place(1.3);
  patient.enemy.update(1.99, [patient.player], toward);
  assert.equal(patient.enemy.state, 'trusted');
  patient.enemy.update(0.02, [patient.player], toward);
  assert.equal(patient.enemy.state, 'chasing');
  assert.match(patient.enemy.debugSnapshot(patient.player).reason, /Revealed at close range/);
});

test('capture requires contact and clear sight in an automatic chase', () => {
  let visible = true;
  const maze = { ...corridorMaze, hasClearSegment: (...args) => visible && corridorMaze.hasClearSegment(...args) };
  const player = maze.cellCenter(1, 1);
  const enemy = createEnemy({ layout: corridor, maze, player, random: () => 0 });
  Object.assign(enemy.position, { x: player.x + 0.8, z: player.z });
  enemy.forceState('chasing');
  enemy.update(0, [player]);
  assert.equal(enemy.caught, false);
  enemy.automatic();
  visible = false;
  enemy.update(0, [player]);
  assert.equal(enemy.caught, false);
  visible = true;
  enemy.position.x = player.x + 1;
  enemy.update(0, [player]);
  assert.equal(enemy.caught, false);
  enemy.update(enemySettings.repathInterval, [player]);
  assert.equal(enemy.caught, true);
  const capturedAt = { ...enemy.position };
  enemy.update(1, [player]);
  assert.deepEqual(enemy.position, capturedAt);
});

test('weighted selection covers all actions, avoids repeats, and samples configured duration bounds', () => {
  const { actions } = enemySettings;
  const rolls = [0, 0.25, 0.5, 0.6, 0.75, 0.85, 0.95];
  assert.deepEqual(rolls.map(roll => selectAction(actions, null, () => roll)),
    Object.keys(actions).filter(name => actions[name].weight > 0));
  assert.equal(selectAction(actions, 'following', () => 0), 'exploring');
  assert.equal(selectAction(settingsFor('following').actions, 'following', () => 0), 'following');
  for (const { duration: [min, max] } of Object.values(actions)) {
    near(sampleRange([min, max], () => 0), min);
    near(sampleRange([min, max], () => 0.5), (max + min) / 2);
    assert.ok(sampleRange([min, max], () => 0.999) <= max);
  }
});

test('an explorer keeps an independent destination through repaths and turns through a junction', () => {
  const player = maze.cellCenter(1, 1);
  let draws = 0;
  const enemy = createEnemy({
    layout, maze, player, random: () => draws++ === 4 ? 0.2 : 0, settings: settingsFor('exploring'),
  });
  enemy.update(0, [player]);
  assert.equal(enemy.action, 'exploring');
  const start = { ...enemy.position };
  for (let frame = 0; frame < 15; frame++) {
    enemy.update(0.05, [player]);
    assert.equal(enemy.action, 'exploring');
    assert.ok(maze.canOccupy(enemy.position.x, enemy.position.z, enemySettings.radius));
  }
  near(enemy.position.x, start.x);
  near(enemy.position.z, start.z + 2.625);
  enemy.update(0.2, [player]);
  assert.ok(Math.abs(enemy.position.x - start.x) > 0.1);
  near(enemy.position.z, maze.cellCenter(3, 3).z);
});

test('passing uses a clear side route and falls back to exploring at a dead end', () => {
  const position = corridorMaze.cellCenter(1, 3);
  const player = corridorMaze.cellCenter(1, 5);
  const route = findPassingRoute(corridorMaze, position, player, enemySettings);
  assert.ok(route.at(-1).point.x > player.x);
  let from = position;
  for (const { point } of route) {
    assert.ok(corridorMaze.hasClearSegment(from, point, enemySettings.radius));
    assert.ok(keepsSeparation(from, point, player, enemySettings.separation));
    from = point;
  }
  const deadEnd = corridorMaze.cellCenter(1, 11);
  const nearEnd = corridorMaze.cellCenter(1, 9);
  assert.equal(findPassingRoute(corridorMaze, nearEnd, deadEnd, enemySettings), null);
  const navigation = createNavigation(corridor, corridorMaze);
  const action = createMimicAction({
    name: 'passing', maze: corridorMaze, navigation, position: nearEnd, player: deadEnd,
    fromPlayer: playerDistances(navigation, deadEnd), settings: enemySettings, random: () => 0,
  });
  assert.equal(action.name, 'exploring');
});

test('the mimic walks past the player at a safe distance', () => {
  const player = corridorMaze.cellCenter(1, 5);
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, player, random: () => 0, settings: settingsFor('passing'),
  });
  enemy.update(0, [player]);
  assert.equal(enemy.action, 'passing');
  assert.ok(enemy.position.x < player.x);
  for (let frame = 0; frame < 38; frame++) {
    enemy.update(0.05, [player]);
    assert.ok(distanceBetween(enemy.position, player) >= enemySettings.separation);
    assert.ok(corridorMaze.canOccupy(enemy.position.x, enemy.position.z, enemySettings.radius));
  }
  near(enemy.position.x, player.x + enemySettings.passBeyond);
  near(enemy.position.z, player.z);
});

test('sprinting uses the player sprint speed and retreating walks away', () => {
  for (const [action, speed] of [['sprinting', 8], ['retreating', 3.5]]) {
    const player = corridorMaze.cellCenter(1, 1);
    const enemy = createEnemy({
      layout: corridor, maze: corridorMaze, player, random: () => 0, settings: settingsFor(action),
    });
    enemy.update(0, [player]);
    assert.equal(enemy.action, action);
    const start = enemy.position.x;
    enemy.update(0.1, [player]);
    const dx = enemy.position.x - start;
    near(Math.abs(dx), 0.1 * speed);
    if (action === 'retreating') assert.ok(dx > 0);
    near(enemy.yaw, Math.sign(dx) * 0.1 * enemySettings.turnSpeed);
  }
});

test('following keeps a sampled distance for the action and hesitating pauses at a junction', () => {
  const player = maze.cellCenter(1, 1);
  const navigation = createNavigation(layout, maze);
  const context = {
    maze, navigation, position: maze.cellCenter(1, 3), player,
    fromPlayer: playerDistances(navigation, player), settings: enemySettings,
  };
  for (const [roll, gap] of [[0, 2], [0.5, 3], [0.999, 3.998]]) {
    const action = createMimicAction({ ...context, name: 'following', random: () => roll });
    near(action.gap, gap);
    near(action.remaining, 1.5 + 1.5 * roll);
  }

  const enemy = createEnemy({ layout, maze, player, random: () => 0, settings: settingsFor('hesitating') });
  enemy.update(0, [player]);
  for (let frame = 0; frame < 18; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'hesitating');
  const junction = maze.cellCenter(3, 3);
  near(distanceBetween(enemy.position, junction), 0);
  for (let frame = 0; frame < 6; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'hesitating');
  near(distanceBetween(enemy.position, junction), 0);
});

test('observing turns smoothly without moving and blocked actions recover', () => {
  const player = corridorMaze.cellCenter(1, 1);
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, player, random: () => 0, settings: settingsFor('exploring'),
  });
  enemy.update(0, [player]);
  Object.assign(player, { x: enemy.position.x + 1, z: enemy.position.z });
  for (let frame = 0; frame < 20 && enemy.action !== 'observing'; frame++) {
    enemy.update(0.05, [player]);
    assert.ok(distanceBetween(enemy.position, player) >= enemySettings.separation - 1e-6);
  }
  assert.equal(enemy.action, 'observing');
  const still = { ...enemy.position };
  const previousYaw = enemy.yaw;
  Object.assign(player, corridorMaze.cellCenter(1, 1));
  enemy.update(0.05, [player]);
  assert.deepEqual(enemy.position, still);
  near(Math.abs(enemy.yaw - previousYaw), 0.05 * enemySettings.turnSpeed);
  assert.equal(keepsSeparation({ x: 0, z: 0 }, { x: -0.1, z: 0 }, { x: 0.2, z: 0 }, 0.65), true);
  assert.equal(keepsSeparation({ x: 0, z: 0 }, { x: 0.1, z: 0 }, { x: 0.2, z: 0 }, 0.65), false);
});

test('the leash interrupts independent navigation and brings the mimic back to the player', () => {
  const player = corridorMaze.cellCenter(1, 1);
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, player, random: () => 0,
    settings: { ...settingsFor('exploring'), mimicLeash: 8 },
  });
  enemy.update(0, [player]);
  assert.equal(enemy.action, 'exploring');
  Object.assign(player, corridorMaze.cellCenter(1, 11));
  const before = distanceBetween(enemy.position, player);
  for (let frame = 0; frame < 7; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'following');
  assert.ok(distanceBetween(enemy.position, player) < before);
});

test('minimap projects both axes from rendered bounds and can skip creating DOM', () => {
  const { bounds } = maze;
  assert.deepEqual(mapPoint(bounds, { x: bounds.minX, z: bounds.minZ }), { x: 0, y: 0 });
  assert.deepEqual(mapPoint(bounds, { x: bounds.maxX, z: bounds.maxZ }), { x: 1, y: 1 });
  const player = mapPoint(bounds, maze.cellCenter(start.row, start.column));
  const enemy = mapPoint(bounds, maze.cellCenter(3, 5));
  near(player.x, 2 / 13);
  near(player.y, 2 / 10);
  near(enemy.x, 8 / 13);
  near(enemy.y, 5 / 10);
  assert.equal(createMinimap(maze, { minimapEnabled: false }), null);
});

test('chasing immediately reverses a stale waypoint for a clear target on the other side', () => {
  const player = corridorMaze.cellCenter(1, 1);
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, settings: settingsFor('following'), random: () => 0 });
  enemy.forceState('chasing');
  enemy.update(0.05, [player]);
  const before = enemy.position.x;
  player.x = 7.5;
  enemy.update(0.05, [player]);
  assert.ok(enemy.position.x > before);
  assert.deepEqual(enemy.debugSnapshot(player).path, [player]);
});

test('a long valid pass has enough time to finish at walking speed with the shortest timer roll', () => {
  const position = corridorMaze.cellCenter(1, 3);
  const player = { x: 8.5, z: 1.5 };
  const navigation = createNavigation(corridor, corridorMaze);
  const action = createMimicAction({
    name: 'passing', maze: corridorMaze, navigation, position, player,
    fromPlayer: playerDistances(navigation, player), settings: enemySettings, random: () => 0,
  });
  assert.equal(action.name, 'passing');
  near(action.remaining, 7.5 / enemySettings.walkSpeed);
  assert.ok(action.remaining > enemySettings.actions.passing.duration[0]);
});

test('stationary observing skips pursuit and stationary occluded pursuit reuses its grid route', () => {
  let centers = 0;
  const watchedMaze = { ...maze, cellCenter(...args) { centers++; return maze.cellCenter(...args); } };
  const player = maze.cellCenter(1, 1);
  const enemy = createEnemy({ layout, maze: watchedMaze, player, settings: settingsFor('observing'), random: () => 0 });
  enemy.forceAction('observing');
  enemy.update(0, [player]);
  centers = 0;
  for (let frame = 0; frame < 30; frame++) enemy.update(1 / 60, [player]);
  assert.equal(centers, 0);

  let stopped = false;
  const scriptedMaze = {
    ...watchedMaze,
    canOccupy(...args) { return !stopped && watchedMaze.canOccupy(...args); },
  };
  const occludedPlayer = maze.cellCenter(goal.row, goal.column);
  const settings = { ...enemySettings, chaseSpeed: 0 };
  const chaser = createEnemy({ layout, maze: scriptedMaze, player: occludedPlayer, settings, random: () => 0 });
  chaser.forceState('chasing');
  chaser.update(0, [occludedPlayer]);
  const path = chaser.debugSnapshot(occludedPlayer).path;
  assert.ok(path.length > 5);
  stopped = true;
  centers = 0;
  for (let frame = 0; frame < 60; frame++) chaser.update(1 / 60, [occludedPlayer]);
  assert.ok(centers <= 12, `reused grid route, saw ${centers} center lookups`);
  assert.deepEqual(chaser.debugSnapshot(occludedPlayer).path, path);
});

test('blocked automatic pursuit retries once, then completes its recovery pause outside the leash', () => {
  let stuck = false;
  const blockedMaze = {
    ...corridorMaze,
    canOccupy(...args) { return !stuck && corridorMaze.canOccupy(...args); },
  };
  const player = corridorMaze.cellCenter(1, 1);
  const settings = { ...settingsFor('following'), mimicLeash: 6, blockedTimeout: 0.2 };
  const enemy = createEnemy({ layout: corridor, maze: blockedMaze, player, settings, random: () => 0 });
  enemy.update(0, [player]);
  Object.assign(player, corridorMaze.cellCenter(1, 11));
  stuck = true;
  for (let frame = 0; frame < 5; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'following');
  assert.equal(enemy.debugSnapshot(player).blocked, true);
  for (let frame = 0; frame < 5; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'observing');
  stuck = false;
  const still = { ...enemy.position };
  for (let frame = 0; frame < 5; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'observing');
  assert.deepEqual(enemy.position, still);
  for (let frame = 0; frame < 10; frame++) enemy.update(0.05, [player]);
  assert.equal(enemy.action, 'following');
  assert.ok(enemy.position.x > still.x);
});

test('forced actions retain their override, including an unavailable action', () => {
  for (const action of Object.keys(enemySettings.actions)) {
    const actionMaze = action === 'hesitating' ? maze : corridorMaze;
    const actionLayout = action === 'hesitating' ? layout : corridor;
    const player = actionMaze.cellCenter(1, action === 'passing' ? 5 : 1);
    const enemy = createEnemy({
      layout: actionLayout, maze: actionMaze, player, settings: settingsFor(action), random: () => 0,
    });
    enemy.forceAction(action);
    for (let frame = 0; frame < 50; frame++) enemy.update(0.05, [player]);
    assert.equal(enemy.state, 'trusted');
    assert.equal(enemy.action, action);
    assert.equal(enemy.debugSnapshot(player).override.action, action);
  }
  const player = corridorMaze.cellCenter(1, 1);
  const enemy = createEnemy({ layout: corridor, maze: corridorMaze, player, settings: settingsFor('hesitating'), random: () => 0 });
  enemy.forceAction('hesitating');
  enemy.update(0, [player]);
  assert.equal(enemy.action, 'hesitating');
  assert.equal(enemy.debugSnapshot(player).blocked, true);
  assert.deepEqual(enemy.debugSnapshot(player).path, []);
});

test('forced states persist, freeze preserves enemy timers, and Automatic resumes progression', () => {
  const player = corridorMaze.cellCenter(1, 1);
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, player, random: () => 0,
    settings: { ...settingsFor('observing'), ambush: { ...enemySettings.ambush, chance: 0 } },
  });
  enemy.forceState('approaching');
  enemy.update(0.05, [player]);
  assert.equal(enemy.state, 'approaching');
  enemy.forceState('trusted');
  enemy.update(0.1, [player]);
  const before = enemy.debugSnapshot(player);
  const position = { ...enemy.position };
  enemy.setFrozen(true);
  enemy.update(30, [player]);
  const frozen = enemy.debugSnapshot(player);
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.speed, 0);
  assert.equal(frozen.actionTime, before.actionTime);
  assert.equal(frozen.disguiseTime, before.disguiseTime);
  assert.deepEqual(enemy.position, position);
  enemy.setFrozen(false);
  enemy.update(30, [player]);
  assert.equal(enemy.state, 'trusted');
  enemy.automatic();
  assert.equal(enemy.debugSnapshot(player).override, null);
  near(enemy.debugSnapshot(player).disguiseTime, 5);
  Object.assign(enemy.position, { x: player.x + 1.3, z: player.z });
  enemy.update(5.01, [player]);
  assert.equal(enemy.state, 'chasing');
  enemy.forceState('chasing');
  assert.equal(enemy.state, 'chasing');
  assert.ok(enemy.debugSnapshot(player).lineOfSight);
});

test('multiplayer capture reports only its target and the same mimic pursues a survivor', () => {
  const victim = { id: 'victim', ...corridorMaze.cellCenter(1, 1) };
  const survivor = { id: 'survivor', ...corridorMaze.cellCenter(1, 7) };
  const captures = [];
  const observed = [];
  const getPlayerControls = player => {
    observed.push(player.id);
    return { yaw: 0, forward: 0, strafe: 0, sprinted: false };
  };
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, players: [victim, survivor],
    settings: { ...enemySettings, spawnPathDistance: 1, spawnStraightDistance: 1 },
    random: () => 0,
    onCapture: (player, pose) => captures.push({ player: player.id, pose }),
  });
  Object.assign(enemy.position, { x: victim.x + 0.8, z: victim.z });
  enemy.forceState('chasing');
  enemy.automatic();
  const expectedCapture = {
    player: victim.id,
    pose: { x: victim.x + 0.8, z: victim.z, yaw: enemy.facingYaw, pitch: enemy.lookPitch },
  };

  enemy.update(0, [survivor, victim], 0, null, null, getPlayerControls);
  assert.deepEqual(captures, [expectedCapture]);
  assert.deepEqual(observed, [victim.id]);
  assert.equal(enemy.caught, false);
  assert.equal(enemy.state, 'approaching');
  assert.equal(enemy.action, null);
  assert.equal(enemy.debugSnapshot(victim).lastKnown, null);
  assert.equal(enemy.position.x, victim.x + 0.8);

  enemy.update(0.1, [survivor], 0, null, null, getPlayerControls);
  assert.deepEqual(observed, [victim.id, survivor.id]);
  assert.deepEqual(captures, [expectedCapture]);
  assert.ok(enemy.position.x > victim.x + 0.8);
});

test('a disguised mimic uses the tracked player gaze until that player leaves', () => {
  const player = { ...corridorMaze.cellCenter(1, 1), yaw: -Math.PI / 2 };
  const other = { ...corridorMaze.cellCenter(1, 9), yaw: Math.PI / 2 };
  const enemy = createEnemy({
    layout: corridor, maze: corridorMaze, players: [player, other], random: () => 0,
    settings: { ...settingsFor('following'), walkSpeed: 0, ambush: { ...enemySettings.ambush, chance: 1 } },
  });
  Object.assign(enemy.position, { x: player.x + 1.3, z: player.z });
  const getPlayerControls = target => ({ yaw: target.yaw, forward: 0, strafe: 0, sprinted: false });
  const update = (elapsed, players = [other, player]) =>
    enemy.update(elapsed, players, 0, null, null, getPlayerControls);

  update(0);
  update(5);
  assert.equal(enemy.state, 'trusted');
  player.yaw = other.yaw;
  update(0);
  assert.equal(enemy.state, 'chasing');
  assert.match(enemy.debugSnapshot(player).reason, /Ambushed/);

  const before = { ...enemy.position };
  update(0.1, [other]);
  assert.equal(enemy.state, 'approaching');
  assert.ok(enemy.position.x > before.x);
});
