import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createMazeSuitLocomotion } from '../client/Game stuff/maze-view.js';
import { createExplorationSuit } from '../client/src/exploration-suit.js';
import { suitFootprint } from '../client/src/maze-presentation.js';
import { layout } from '../shared/maze/layout.js';
import { createMaze, dimensions } from '../shared/maze/maze.js';
import { stepModes } from '../shared/maze/movement-audio.js';

const requireClient = createRequire(new URL('../client/package.json', import.meta.url));
const { Box3, Vector3 } = requireClient('three');
const maze = createMaze(layout);
const epsilon = 0.000002;

const gait = {
  hipX: 0.02,
  hipY: -0.045,
  lean: 0.18,
  roll: -0.05,
  feet: [{ x: -0.16, y: 0.16, z: 0.2, pitch: 0 }, { x: 0.15, y: 0.23, z: -0.19, pitch: -0.28 }],
  arms: [{ pitch: 0.3, elbow: 0.15 }, { pitch: -0.55, elbow: 0.48 }],
};

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} differs from ${expected}`);
}

function vectorNear(point, expected) {
  for (const [index, value] of point.toArray().entries()) near(value, expected[index]);
}

function pointAt(suit, name) {
  return suit.root.getObjectByName(name).getWorldPosition(new Vector3());
}

function bootHeights(suit) {
  return ['Right', 'Left'].map(side => {
    const sole = suit.root.getObjectByName(side + ' boot').getObjectByName('Boot sole');
    let lowest = Infinity;
    visitVertices(sole, point => { lowest = Math.min(lowest, point.y); });
    return lowest;
  });
}

function visitVertices(root, visit) {
  const point = new Vector3();
  root.traverse(mesh => {
    const positions = mesh.geometry?.getAttribute('position');
    if (!positions) return;
    for (let index = 0; index < positions.count; index++) {
      visit(mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld));
    }
  });
}

test('neutral model keeps its original silhouette, visor, gloves and soles after a gait reset', () => {
  const suit = createExplorationSuit();
  const second = createExplorationSuit();
  try {
    const initial = new Box3().setFromObject(suit.root, true);
    vectorNear(initial.min, [-0.44450094485, 0, -0.27950000001]);
    vectorNear(initial.max, [0.44450094485, 1.7, 0.17818477791]);
    near(suitFootprint(suit), 0.525072699711522);
    const originalGlove = pointAt(suit, 'Right glove');
    vectorNear(originalGlove, [-0.32, 0.842, 0.06]);
    vectorNear(pointAt(suit, 'Visor'), [0, 1.551, -0.004]);
    vectorNear(pointAt(suit, 'Left boot'), [0.134, 0, 0]);

    suit.setGait(gait);
    suit.root.updateMatrixWorld(true);
    assert.ok(pointAt(suit, 'Right glove').distanceTo(originalGlove) > 0.04);
    vectorNear(pointAt(second, 'Right glove'), originalGlove.toArray());
    vectorNear(pointAt(suit, 'Right ankle'), [-0.16, 0.16, 0.2]);
    near(bootHeights(suit)[0], 0);
    assert.ok(bootHeights(suit)[1] > 0);
    near(suit.helmet.rotation.x, 0);

    suit.setGait(undefined);
    suit.root.updateMatrixWorld(true);
    const reset = new Box3().setFromObject(suit.root, true);
    vectorNear(reset.min, initial.min.toArray());
    vectorNear(reset.max, initial.max.toArray());
    vectorNear(pointAt(suit, 'Right glove'), originalGlove.toArray());
    for (const [index, height] of bootHeights(suit).entries()) near(height, bootHeights(second)[index]);
  } finally {
    suit.dispose();
    second.dispose();
  }
});

test('a toe-down boot clears the floor without stretching an overextended leg', () => {
  const suit = createExplorationSuit();
  try {
    suit.setGait({ ...gait, feet: [{ x: -0.16, y: 0.16, z: 0.82, pitch: 0.35 }, gait.feet[1]] });
    suit.root.updateMatrixWorld(true);
    const hip = pointAt(suit, 'Right hip');
    const knee = pointAt(suit, 'Right knee');
    const ankle = pointAt(suit, 'Right ankle');
    near(hip.distanceTo(knee), 0.371);
    near(knee.distanceTo(ankle), 0.324);
    assert.ok(ankle.z < 0.82);
    near(bootHeights(suit)[0], 0);
  } finally {
    suit.dispose();
  }
});

test('walking a parallel wall and turning an inner corner keep posed limbs clear and soles above the floor', () => {
  const paths = [
    [[0.755, 2.75], [0.755, 4.8]],
    [[1.5, 3.2], [2.2, 3.2], [2.2, 2.2], [3.8, 2.2]],
  ];
  for (const path of paths) {
    const suit = createExplorationSuit();
    try {
      const locomotion = createMazeSuitLocomotion(suit, maze, suitFootprint(suit));
      const parallelWall = path === paths[0];
      locomotion.setPose({ x: path[0][0], z: path[0][1], yaw: Math.PI / 2, stepMode: stepModes.idle });
      const restingWidth = suit.root.scale.x;
      if (parallelWall) {
        near(restingWidth, 1);
        near(suit.root.scale.z, 1);
        // The suit's transverse direction is parallel to the wall after the quarter turn.
        suit.root.updateMatrixWorld(true);
        const left = pointAt(suit, 'Left boot');
        const right = pointAt(suit, 'Right boot');
        near(right.z - left.z, 0.268);
      }
      let liftedFrames = 0;
      let plantedFrames = 0;
      for (let segment = 1; segment < path.length; segment++) {
        const steps = Math.ceil(Math.hypot(path[segment][0] - path[segment - 1][0], path[segment][1] - path[segment - 1][1]) / 0.04);
        const [fromX, fromZ] = path[segment - 1];
        const dx = (path[segment][0] - fromX) / steps;
        const dz = (path[segment][1] - fromZ) / steps;
        const yaw = Math.atan2(dx, dz);
        for (let step = 1; step <= steps; step++) {
          const x = fromX + dx * step;
          const z = fromZ + dz * step;
          assert.ok(maze.canOccupy(x, z, dimensions.playerRadius));
          locomotion.setPose({ x, z, yaw, stepMode: stepModes.walk }, { dx, dz, elapsed: 1 / 60 });
          if (parallelWall) {
            near(suit.root.scale.x, restingWidth);
            near(suit.root.scale.z, 1);
          }
          suit.root.updateMatrixWorld(true);
          visitVertices(suit.root, point => {
            assert.ok(maze.canOccupy(point.x, point.z, 0.0001),
              `vertex ${point.x}, ${point.z} at ${x}, ${z}; visual center ${suit.root.position.x}, ${suit.root.position.z}`);
          });
          const heights = bootHeights(suit);
          assert.ok(Math.min(...heights) > -epsilon);
          if (Math.min(...heights) < epsilon) plantedFrames++;
          if (Math.max(...heights) > 0.02) liftedFrames++;
        }
      }
      assert.ok(plantedFrames > 20, 'the stance boot remains on the floor');
      assert.ok(liftedFrames > 8, 'the swing boot clears the floor');
    } finally {
      suit.dispose();
    }
  }
});
