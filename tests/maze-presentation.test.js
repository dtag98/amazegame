import assert from 'node:assert/strict';
import test from 'node:test';
import { createExplorationSuit } from '../client/src/exploration-suit.js';
import { availableWallClearance, smoothMazePosition, suitFootprint } from '../client/src/maze-presentation.js';
import { layout } from '../shared/maze/layout.js';
import { createMaze, dimensions } from '../shared/maze/maze.js';

const maze = createMaze(layout);

test('an unobstructed position moves at render cadence and settles on the snapshot', () => {
  const current = { x: 1.5, z: 3 };
  const target = { x: 1.5, z: 2.5 };
  smoothMazePosition(maze, current, target, 0.5, dimensions.playerRadius);
  assert.deepEqual(current, { x: 1.5, z: 2.75 });
  for (let frame = 0; frame < 20; frame++) {
    smoothMazePosition(maze, current, target, 0.5, dimensions.playerRadius);
  }
  assert.deepEqual(current, target);
});

test('a coalesced corner update never places the rendered center in a wall', () => {
  const current = { x: 2.22, z: 3.2 };
  const target = { x: 3.2, z: 2.22 };
  const blend = 1 - Math.exp(-22 * 0.033);
  assert.equal(maze.canOccupy((current.x + target.x) / 2, (current.z + target.z) / 2, 0.0001), false);
  for (let frame = 0; frame < 30; frame++) {
    smoothMazePosition(maze, current, target, blend, dimensions.playerRadius);
    assert.ok(maze.canOccupy(current.x, current.z, dimensions.playerRadius));
  }
  assert.deepEqual(current, target);
});

test('wall clearance bounds the suit and independently rotated helmet', () => {
  const suit = createExplorationSuit({ height: 1.7 });
  try {
    const footprint = suitFootprint(suit);
    assert.equal(availableWallClearance(maze, 1.5, 3, footprint), footprint);
    const clearance = availableWallClearance(maze, 0.75, 3, footprint);
    assert.ok(clearance > 0.245 && clearance <= 0.25);

    suit.root.scale.x = suit.root.scale.z = clearance / footprint;
    suit.root.position.set(0.75, 0, 3);
    suit.helmet.rotation.order = 'YXZ';
    const vertex = suit.root.position.clone();
    for (const yaw of [0, Math.PI / 4, Math.PI / 2, Math.PI]) {
      suit.root.rotation.y = yaw;
      suit.helmet.rotation.set(-Math.PI / 2 + 0.01, Math.PI / 3, Math.PI / 24);
      suit.root.updateMatrixWorld(true);
      suit.root.traverse(object => {
        const positions = object.geometry?.getAttribute('position');
        if (!positions) return;
        for (let index = 0; index < positions.count; index++) {
          vertex.fromBufferAttribute(positions, index).applyMatrix4(object.matrixWorld);
          assert.ok(Math.hypot(vertex.x - 0.75, vertex.z - 3) <= clearance);
        }
      });
    }
  } finally {
    suit.dispose();
  }
});
