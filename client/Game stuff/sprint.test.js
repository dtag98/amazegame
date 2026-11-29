import assert from 'node:assert/strict';
import test from 'node:test';
import { createMaze, dimensions, movePlayer } from './maze.js';
import { createSprint } from './sprint.js';

test('four seconds of sprinting depletes stamina and the next movement walks', () => {
  const sprint = createSprint();
  let distance = 0;
  const move = meters => {
    distance += meters;
    return true;
  };
  for (let frame = 0; frame < 240; frame++) sprint.update(1 / 60, true, move);
  assert.equal(sprint.fraction, 0);
  assert.ok(Math.abs(distance - 32) < 1e-9);

  distance = 0;
  sprint.update(1, true, move);
  assert.equal(distance, 3.5);
  assert.equal(sprint.fraction, 0);
});

test('a frame that depletes stamina moves at both speeds', () => {
  const sprint = createSprint();
  const distances = [];
  const move = meters => {
    distances.push(meters);
    return true;
  };
  sprint.update(3.75, true, move);
  distances.length = 0;
  sprint.update(0.5, true, move);
  assert.deepEqual(distances, [2, 0.875]);
  assert.equal(sprint.fraction, 0);
});

test('recovery waits 1.5 seconds and takes 10 more seconds to refill', () => {
  const sprint = createSprint();
  sprint.update(4, true, () => true);
  sprint.update(1.25, false);
  assert.equal(sprint.fraction, 0);
  sprint.update(0.25, false);
  assert.equal(sprint.fraction, 0);
  sprint.update(5, false);
  assert.equal(sprint.fraction, 0.5);
  sprint.update(5, false);
  assert.equal(sprint.fraction, 1);
  sprint.update(10, false);
  assert.equal(sprint.fraction, 1);
});

test('an exhausted player must release Left Shift before sprinting again', () => {
  const sprint = createSprint();
  let distance;
  const move = meters => {
    distance = meters;
    return true;
  };
  sprint.update(4, true, move);
  sprint.update(7, true, move);
  assert.equal(distance, 24.5);
  assert.equal(sprint.fraction, 0.55);
  sprint.update(1, true, move);
  assert.equal(distance, 3.5);
  sprint.update(0.1, false);
  sprint.update(1, true, move);
  assert.equal(distance, 8);
});

test('holding Left Shift while idle or blocked allows regeneration', () => {
  const maze = createMaze(['#####', '#...#', '#####']);
  const position = maze.cellCenter(1, 1);
  const moveEast = meters => {
    const { x } = position;
    movePlayer(maze, position, meters, 0, dimensions.playerRadius);
    return position.x !== x;
  };
  const sprint = createSprint();
  sprint.update(0.25, true, moveEast);
  assert.equal(sprint.fraction, 0.9375);
  sprint.update(1, true);
  assert.equal(sprint.fraction, 0.9375);

  // The corridor ends at x = 5.5.
  position.x = 5.5 - dimensions.playerRadius;
  sprint.update(1, true, moveEast);
  assert.equal(position.x, 5.25);
  assert.equal(sprint.fraction, 0.9875);
});

test('custom speeds and stamina timings are used together', () => {
  const sprint = createSprint({
    walkSpeed: 1, sprintSpeed: 3, sprintDuration: 2, recoveryDuration: 4, recoveryDelay: 0.5,
  });
  const distances = [];
  const move = meters => {
    distances.push(meters);
    return true;
  };
  sprint.update(2, true, move);
  sprint.update(1, false, move);
  assert.deepEqual(distances, [6, 1]);
  assert.equal(sprint.fraction, 0.125);
});
