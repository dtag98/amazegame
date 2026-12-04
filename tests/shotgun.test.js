import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMaze, dimensions } from '../shared/maze/maze.js';
import { traceShotgun } from '../shared/maze/shotgun.js';

const maze = createMaze([
  '########',
  '#......#',
  '########',
  '#......#',
  '########',
]);

test('a pellet burst selects the closest intersected player once', () => {
  const host = maze.cellCenter(1, 2);
  const near = maze.cellCenter(1, 3);
  const far = maze.cellCenter(1, 5);
  const { target, pellets } = traceShotgun(maze, host, [host, far, near], { yaw: -Math.PI / 2, pitch: 0 });
  assert.equal(target, near);
  assert.equal(pellets.length, 7);
  assert.ok(Math.abs(pellets[0].x - (near.x - dimensions.playerRadius)) < 0.001);
});

test('maze walls and ceiling stop pellets before a player can be hit', () => {
  const host = maze.cellCenter(1, 3);
  const behindWall = maze.cellCenter(3, 3);
  const blocked = traceShotgun(maze, host, [behindWall], { yaw: Math.PI, pitch: 0 });
  assert.equal(blocked.target, undefined);
  assert.ok(blocked.pellets.every(end => end.z < 3));

  const up = traceShotgun(maze, host, [], { yaw: 0, pitch: 1.5 });
  assert.ok(up.pellets.every(end => Math.abs(end.y - dimensions.wallHeight) < 0.001));
});
