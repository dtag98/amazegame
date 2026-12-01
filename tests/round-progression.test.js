import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggressiveSpeed, catchUpBonus, createRoundProgression, lmsBonus } from '../shared/maze/round-progression.js';
import { createEnemy, enemySettings } from '../shared/maze/enemy.js';
import { createMaze } from '../shared/maze/maze.js';
import { footstepCadence, footstepGain, stepModes } from '../shared/maze/movement-audio.js';

const players = Array.from({ length: 6 }, (_, index) => ({ id: String(index), username: `Player ${index}` }));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} vs ${expected}`);

test('round stages are based on the starting roster, with grace-gated LMS and a persistent winner', () => {
  const round = createRoundProgression(6, 1000);
  assert.equal(round.update(2000, players).multiplier, 1);
  assert.equal(round.update(3000, players.slice(0, 4)).stepRange, 1.5);
  assert.equal(round.update(4000, players.slice(0, 2)).multiplier, 1.2);
  const remaining = players.slice(0, 1);
  const protectedSurvivor = round.update(59000, remaining);
  assert.equal(protectedSurvivor.lms, false);
  assert.equal(protectedSurvivor.winner.name, 'Player 0');
  assert.equal(round.update(61000, remaining).stepRange, 4);
  const final = round.update(71000, []);
  assert.equal(final.secondsInLms, 10);
  assert.equal(final.winner.name, 'Player 0');
  assert.equal(final.stepGain, 1.5);
  const next = createRoundProgression(1, 100000);
  assert.equal(next.update(100000, remaining).winner, undefined);
  assert.equal(next.update(160000, remaining).lms, true);
});

test('catch-up, Bloodlust and LMS replace one another and stack with the stage multiplier', () => {
  const round = createRoundProgression(6, 0);
  assert.deepEqual([0, 6, 12, 24, 36].map(catchUpBonus), [0, 1.5, 3, 6, 8]);
  let phase = round.update(125000, players.slice(0, 4));
  near(aggressiveSpeed(6, phase, 'chasing', 36).speed, 9.5 * 1.1);
  near(aggressiveSpeed(3.5, phase, 'approaching', 36).speed, 11.5 * 1.1);
  near(aggressiveSpeed(3.5, phase, 'trusted', 36).speed, 3.5 * 1.1);
  phase = round.update(150000, players.slice(0, 4));
  near(aggressiveSpeed(3.5, phase, 'approaching', 36).speed, 10.5 * 1.1);
  assert.equal(phase.aggression.escapeDelay, Infinity);
  round.captured(150000);
  phase = round.update(151000, players.slice(0, 3));
  assert.equal(phase.bloodlust, 1);
  assert.equal(phase.multiplier, 1.1);
  const times = [0, 10, 20, 30, 45, 60];
  times.forEach((seconds, index) => near((6 + lmsBonus(seconds)) * 1.3,
    [7.8, 9.1, 10.4, 11.7, 13.65, 15.6][index]));
  assert.ok(lmsBonus(61) > 6 && lmsBonus(3600) < 9);
});

test('LMS footsteps accelerate without exceeding the impact limit or boosting close-range gain', () => {
  assert.equal(footstepGain(1, 1.5), 1);
  assert.equal(footstepGain(10, 1.5), 1.5);
  assert.equal(footstepGain(20, 1.5, 44), 1.5);
  assert.ok(footstepGain(6, 1.5, 44) < 1.5);
  assert.ok(footstepCadence(stepModes.fast, true, 14) > footstepCadence(stepModes.fast, true, 8));
  assert.equal(footstepCadence(stepModes.fast, true, 19.5), 6);
});

const layout = ['#############################', ...Array(5).fill('#...........................#'), '#############################'];
const maze = createMaze(layout);
const actor = (index, col, row = 3) => ({ ...players[index], ...maze.cellCenter(row, col) });

function spawnMimic(living, { maze: level = maze, grace = 60, onCapture } = {}) {
  const round = createRoundProgression(living.length, 0, grace);
  let current;
  const enemy = createEnemy({ layout, maze: level, players: living, random: () => 0, getProgression: () => current, onCapture,
    settings: { ...enemySettings, spawnPathDistance: 8, spawnStraightDistance: 4 } });
  function tick(ms, elapsed = 0.05) {
    current = round.update(ms, living);
    enemy.update(elapsed, living);
  }
  return { enemy, tick };
}

test('approaching ramps without starting a chase and grace protects even a forced close chase', () => {
  const living = [actor(0, 22), actor(1, 24)];
  const { enemy, tick } = spawnMimic(living);
  Object.assign(enemy.position, maze.cellCenter(3, 1));
  tick(0, 0);
  tick(36000, 0);
  assert.equal(enemy.chaseTarget, null);
  assert.equal(enemy.debugSnapshot(living[0]).progression.bonus, 8);
  Object.assign(enemy.position, { x: living[0].x - 0.7, z: living[0].z });
  tick(36100);
  assert.equal(enemy.state, 'cautious');
  assert.equal(enemy.debugSnapshot(living[0]).progression.catchUp, 0);
  enemy.forceState('chasing');
  enemy.automatic();
  tick(36200);
  assert.equal(enemy.caught, false);
});

test('normal chases route to the last seen position and enter Searching after a clean escape', () => {
  function hiddenRoute(destination) {
    const living = [actor(0, 9), actor(1, 24)];
    const target = living[0];
    let hidden = false;
    const level = { ...maze, hasClearSegment(from, to, radius) {
      if (hidden && radius === undefined && to.id) return false;
      return maze.hasClearSegment(from, to, radius);
    } };
    const { enemy, tick } = spawnMimic(living, { maze: level, grace: 0 });
    Object.assign(enemy.position, maze.cellCenter(3, 6));
    tick(0);
    enemy.forceState('chasing');
    enemy.automatic();
    tick(50);
    hidden = true;
    Object.assign(target, maze.cellCenter(...destination));
    tick(100);
    const route = enemy.debugSnapshot(target).path;
    Object.assign(target, maze.cellCenter(3, 25));
    tick(3200, 3.1);
    assert.equal(enemy.state, 'searching');
    return route;
  }
  assert.deepEqual(hiddenRoute([2, 10]), hiddenRoute([4, 12]));
});

test('the final survivor stays targeted behind a corner and a fast chase stops at capture distance', () => {
  const living = [actor(0, 20)];
  const target = living[0];
  let hidden = true;
  const level = { ...maze, hasClearSegment(from, to, radius) {
    if (hidden && radius === undefined && to.id) return false;
    return maze.hasClearSegment(from, to, radius);
  } };
  let captured;
  const { enemy, tick } = spawnMimic(living, { maze: level, grace: 0,
    onCapture: (player, pose) => { captured = { player, pose }; } });
  Object.assign(enemy.position, maze.cellCenter(3, 5));
  tick(0);
  assert.equal(enemy.state, 'chasing');
  assert.equal(enemy.chaseTarget, target);
  const before = enemy.position.x;
  tick(60000);
  assert.ok(enemy.position.x > before);
  assert.equal(enemy.state, 'chasing');
  assert.equal(captured, undefined);
  hidden = false;
  Object.assign(enemy.position, { x: target.x - 4, z: target.z });
  tick(60100, 1);
  assert.equal(captured.player, target);
  assert.ok(captured.pose.x < target.x && target.x - captured.pose.x <= enemySettings.captureDistance);
});

test('an encounter keeps a similarly close target and gives visible groups more disguise time', () => {
  const living = [actor(0, 8), actor(1, 9), actor(2, 22)];
  const { enemy, tick } = spawnMimic(living, { grace: 0 });
  Object.assign(enemy.position, maze.cellCenter(3, 7));
  tick(10);
  enemy.forceState('trusted');
  enemy.automatic();
  tick(300, 0.3);
  let debug = enemy.debugSnapshot(living[0]);
  assert.equal(debug.progression.strategy, 'Group');
  assert.equal(debug.progression.target, 'Player 0');
  assert.ok(debug.disguiseTime > 15);
  living[1].x = living[0].x - 0.2;
  tick(600, 0.3);
  assert.equal(enemy.debugSnapshot(living[0]).progression.target, 'Player 0');
  Object.assign(living[1], maze.cellCenter(3, 21));
  tick(2800, 0.3);
  debug = enemy.debugSnapshot(living[0]);
  assert.equal(debug.progression.strategy, 'Isolated');
  assert.ok(debug.disguiseTime < 6);
});
