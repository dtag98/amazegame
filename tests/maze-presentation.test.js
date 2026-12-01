import assert from 'node:assert/strict';
import test from 'node:test';
import { createExplorationSuit } from '../client/src/exploration-suit.js';
import { availableWallClearance, canOccupyEllipse, fitSuitToWalls, smoothMazePosition, suitFootprint } from '../client/src/maze-presentation.js';
import { layout } from '../shared/maze/layout.js';
import { createMaze, dimensions } from '../shared/maze/maze.js';
import { createMazeSuitLocomotion } from '../client/Game stuff/maze-view.js';

const maze = createMaze(layout);

test('walking suits keep their proportions beside walls while presentation can nudge them inward', () => {
  const suit = createExplorationSuit({ height: 1.7 });
  const locomotion = createMazeSuitLocomotion(suit, maze, 0.82);
  const original = suit.root.scale.toArray();
  try {
    for (const z of [2.75, 3.2, 4]) {
      locomotion.setPose({ x: 0.755, z, yaw: 1.4 });
      assert.deepEqual(suit.root.scale.toArray(), original);
      assert.ok(suit.root.position.x > 0.755 && suit.root.position.x <= 1.40500001);
      assert.equal(suit.root.rotation.y, 1.4);
    }
  } finally {
    suit.dispose();
  }
});

test('suit wall fit keeps its full depth along a corridor and envelopes a corner without a scale snap', () => {
  const radius = 0.82;
  for (const z of [2.75, 3, 4, 4.8]) {
    const { scaleX, scaleZ } = fitSuitToWalls(maze, 0.755, z, radius);
    assert.ok(scaleX > 0.30 && scaleX < 0.32);
    assert.equal(scaleZ, 1);
    assert.ok(canOccupyEllipse(maze, 0.755, z, radius * scaleX, radius * scaleZ));
  }

  const path = [[2.2, 3.2], [2.2, 2.2], [3.8, 2.2]];
  let previous;
  for (let segment = 1; segment < path.length; segment++) {
    const [x0, z0] = path[segment - 1];
    const [x1, z1] = path[segment];
    const frames = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.025);
    for (let frame = 0; frame <= frames; frame++) {
      const x = x0 + (x1 - x0) * frame / frames;
      const z = z0 + (z1 - z0) * frame / frames;
      const fit = fitSuitToWalls(maze, x, z, radius);
      assert.ok(canOccupyEllipse(maze, x, z, radius * fit.scaleX, radius * fit.scaleZ));
      if (previous) {
        assert.ok(Math.abs(fit.scaleX - previous.scaleX) < 0.10);
        assert.ok(Math.abs(fit.scaleZ - previous.scaleZ) < 0.10);
      }
      previous = fit;
    }
  }
});

test('an unobstructed position moves at render cadence and settles on the snapshot', () => {
  const current = { x: 1.5, z: 3 };
  const target = { x: 1.5, z: 2.5 };
  assert.equal(smoothMazePosition(maze, current, target, 0.5, dimensions.playerRadius), false);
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
    assert.equal(smoothMazePosition(maze, current, target, blend, dimensions.playerRadius), false);
    assert.ok(maze.canOccupy(current.x, current.z, dimensions.playerRadius));
  }
  assert.deepEqual(current, target);
});

test('a blocked sweep reports the snap to a reachable authoritative position', () => {
  const current = maze.cellCenter(2, 1);
  const target = maze.cellCenter(2, 3);
  const radius = dimensions.playerRadius;
  assert.equal(maze.hasClearSegment(current, target, radius), false);
  assert.equal(smoothMazePosition(maze, current, target, 0.5, radius), false);
  assert.notDeepEqual(current, target);
  assert.equal(smoothMazePosition(maze, current, target, 0.5, radius), true);
  assert.deepEqual(current, target);
  assert.equal(smoothMazePosition(maze, current, target, 0.5, radius), false);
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
