import assert from 'node:assert/strict';
import test from 'node:test';
import { layout } from './layout.js';
import { createMaze, dimensions, movePlayer } from './maze.js';

const radius = dimensions.playerRadius;
const spawn = { row: 1, column: 1 };
const cornerLayout = [
  '#######',
  '#.....#',
  '#####.#',
  '#####.#',
  '#######',
];

test('the fixed maze has a sealed perimeter and every open cell is reachable', () => {
  assert.equal(layout.length, 35);
  for (const row of layout) assert.match(row, /^#[.#]{33}#$/);
  assert.match(layout[0], /^#+$/);
  assert.match(layout.at(-1), /^#+$/);
  assert.equal(layout[spawn.row][spawn.column], '.');

  const maze = createMaze(layout);
  const directions = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  const queue = [[spawn.row, spawn.column]];
  const visited = new Set([queue[0].join(',')]);
  for (const [row, column] of queue) {
    const current = maze.cellCenter(row, column);
    assert.equal(maze.canOccupy(current.x, current.z, radius), true);
    for (const [dr, dc] of directions) {
      const next = [row + dr, column + dc];
      const key = next.join(',');
      if (layout[next[0]][next[1]] !== '.' || visited.has(key)) continue;

      const target = maze.cellCenter(...next);
      const position = { ...current };
      movePlayer(maze, position, target.x - current.x, target.z - current.z, radius);
      assert.ok(Math.hypot(position.x - target.x, position.z - target.z) < 1e-8);
      visited.add(key);
      queue.push(next);
    }
  }
  assert.equal(visited.size, layout.join('').replaceAll('#', '').length);
});

test('straight corridors and perimeter walls use the configured dimensions', () => {
  const config = { ...dimensions, corridorWidth: 2.75, wallThickness: 1.25 };
  const maze = createMaze(cornerLayout, config);
  const center = maze.cellCenter(1, 2);
  const halfWidth = config.corridorWidth / 2;
  const northFloorEdge = center.z - halfWidth;
  const southFloorEdge = center.z + halfWidth;
  assert.equal(northFloorEdge - maze.bounds.minZ, config.wallThickness);
  assert.equal(maze.canOccupy(center.x, northFloorEdge + radius, radius), true);
  assert.equal(maze.canOccupy(center.x, southFloorEdge - radius, radius), true);
  assert.equal(maze.canOccupy(center.x, northFloorEdge + radius - 0.01, radius), false);
  assert.equal(maze.canOccupy(center.x, southFloorEdge - radius + 0.01, radius), false);
});

test('the player slides alongside walls and rounds a right-angle turn', () => {
  const maze = createMaze(cornerLayout);
  const position = { x: 3, z: 2.2 };
  movePlayer(maze, position, 2, 1, radius);
  assert.ok(Math.abs(position.x - 5) < 1e-8);
  assert.ok(position.z >= 2.2 && position.z <= 2.25);

  // The inner wall corner is at (6.5, 2.5).
  assert.equal(maze.canOccupy(6.65, 2.35, radius), false);
  assert.equal(maze.canOccupy(6.7, 2.3, radius), true);
  movePlayer(maze, position, 2.5, 0, radius);
  movePlayer(maze, position, 0, 2.2, radius);
  assert.ok(Math.abs(position.x - 7.5) < 1e-8);
  assert.ok(position.z > 4.39);
});

test('large movement steps cannot cross an interior wall or leave the perimeter', () => {
  const maze = createMaze(['#######', '#.....#', '#######', '#.....#', '#######']);
  const position = maze.cellCenter(1, 2);
  assert.equal(maze.canOccupy(position.x, 4.5, radius), true);
  movePlayer(maze, position, 0, 6, radius);
  assert.ok(position.z >= 2.125 && position.z <= 2.25);
  movePlayer(maze, position, 0, -6, radius);
  assert.ok(position.z >= 0.75 && position.z <= 0.875);
});
