import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setCaptureSuitPose, visorZoom } from '../client/Game stuff/maze-view.js';
import { createCapturePresentation } from '../client/src/capture-presentation.js';
import { createExplorationSuit } from '../client/src/exploration-suit.js';
import { suitFootprint } from '../client/src/maze-presentation.js';
import { layout } from '../shared/maze/layout.js';
import { createMaze, dimensions } from '../shared/maze/maze.js';

const requireClient = createRequire(new URL('../client/package.json', import.meta.url));
const { PerspectiveCamera, Vector3 } = requireClient('three');
const maze = createMaze(layout);

function snapshotFor(turn, { x = 1.5, z = 3, yaw = 0, distance = 0.8 } = {}) {
  return {
    round: 1,
    playerX: x,
    playerZ: z,
    playerYaw: yaw,
    playerPitch: 0.1,
    mimicX: x - Math.sin(yaw + turn) * distance,
    mimicZ: z - Math.cos(yaw + turn) * distance,
    mimicYaw: yaw + turn + 0.15,
    mimicPitch: -0.05,
  };
}

function makeView() {
  const suit = createExplorationSuit();
  const footprint = suitFootprint(suit);
  const frames = [];
  const visor = suit.helmet.getObjectByName('Visor');
  const view = {
    addSuit() {
      return {
        visor,
        setPose(pose) {
          view.pose = pose;
          setCaptureSuitPose(suit, maze, footprint, pose);
        },
        setGrab(side, amount) { view.grab = { side, amount }; },
        dispose() { view.disposals++; },
      };
    },
    render(frame) {
      frames.push({ ...frame, focus: frame.focus.clone(), pose: view.pose, grab: view.grab });
      return true;
    },
    dispose: suit.dispose,
    disposals: 0,
    frames,
    suit,
  };
  return view;
}

test('front, side, direct rear and off-center rear use the actual shortest turn', () => {
  const cases = [
    { turn: -0.3, yaw: -3, minimum: 180, maximum: 180, grab: false },
    { turn: Math.PI / 2, yaw: 0, minimum: 265, maximum: 330, grab: false },
    { turn: Math.PI, yaw: 0, minimum: 400, maximum: 400, grab: true },
    { turn: -2.6, yaw: -2.8, minimum: 310, maximum: 399, grab: true },
  ];

  for (const { turn, yaw, minimum, maximum, grab } of cases) {
    const view = makeView();
    try {
      const capture = createCapturePresentation(view, maze, snapshotFor(turn, { yaw }));
      assert.ok(capture.durationMs >= minimum && capture.durationMs <= maximum);
      capture.render(0);
      capture.render(44);
      capture.render(capture.durationMs);
      const [first, turning, impact] = view.frames;
      assert.equal(first.yaw, yaw);
      assert.equal(turning.grab.amount > 0, grab);
      assert.equal(impact.grab.amount, 0);
      assert.ok(Math.abs(impact.yaw - (yaw + turn)) < 1e-9);
      assert.ok(view.frames.every(frame => frame.x === 1.5 && frame.z === 3));
      assert.equal(impact.framing, 1);
      assert.equal(view.frames[0].framing, 0);
    } finally {
      view.dispose();
    }
  }
});

test('the last live view opens and classifies the shot while capture geometry stays authoritative', () => {
  const view = makeView();
  try {
    const bearing = Math.PI - 0.12;
    const snapshot = Object.freeze(snapshotFor(bearing));
    const lastLiveView = { yaw: -3.08, pitch: -0.45 };
    const fromSnapshot = createCapturePresentation(view, maze, snapshot);
    assert.ok(fromSnapshot.durationMs > 390);
    fromSnapshot.dispose();

    const capture = createCapturePresentation(view, maze, snapshot, lastLiveView);
    assert.equal(capture.durationMs, 180);
    capture.render(0);
    capture.render(44);
    capture.render(capture.durationMs);
    const [opening, approach, impact] = view.frames;
    assert.equal(opening.yaw, lastLiveView.yaw);
    assert.equal(opening.pitch, lastLiveView.pitch);
    assert.equal(approach.grab.amount, 0);
    assert.ok(Math.abs(impact.yaw - (bearing - 2 * Math.PI)) < 1e-9);
    assert.ok(view.frames.every(frame => frame.x === snapshot.playerX && frame.z === snapshot.playerZ));
    assert.ok(Math.hypot(opening.pose.x - snapshot.mimicX, opening.pose.z - snapshot.mimicZ) < 1e-9);
    assert.equal(opening.pose.yaw, snapshot.mimicYaw);
    assert.equal(opening.pose.pitch, snapshot.mimicPitch);
  } finally {
    view.dispose();
  }
});

test('an incomplete last live view falls back to both server angles', () => {
  const view = makeView();
  try {
    const snapshot = snapshotFor(0.15, { yaw: 0.35 });
    const capture = createCapturePresentation(view, maze, snapshot, { yaw: -2.1, pitch: NaN });
    capture.render(0);
    assert.equal(view.frames[0].yaw, snapshot.playerYaw);
    assert.equal(view.frames[0].pitch, snapshot.playerPitch);
  } finally {
    view.dispose();
  }
});

test('the rear glove fades in above 120 degrees and a coincident capture keeps its heading', () => {
  const view = makeView();
  try {
    const side = createCapturePresentation(view, maze, snapshotFor(119 * Math.PI / 180));
    const rear = createCapturePresentation(view, maze, snapshotFor(122 * Math.PI / 180));
    side.render(46);
    rear.render(46);
    assert.equal(view.frames[0].grab.amount, 0);
    assert.ok(view.frames[1].grab.amount > 0 && view.frames[1].grab.amount < 0.1);
    const yaw = 3.13;
    const coincident = createCapturePresentation(view, maze, snapshotFor(Math.PI, { yaw, distance: 0.01 }));
    coincident.render(coincident.durationMs);
    assert.equal(view.frames.at(-1).yaw, yaw);
    assert.equal(view.frames.at(-1).pose.helmetOnly, true);
    assert.equal(view.frames.at(-1).grab.amount, 0);
    coincident.dispose();
    coincident.dispose();
    assert.equal(coincident.render(0), false);
    assert.equal(view.disposals, 1);
  } finally {
    view.dispose();
  }
});

function meshPositions(part, onPosition) {
  const point = new Vector3();
  part.updateWorldMatrix(true, true);
  part.traverse(mesh => {
    const positions = mesh.geometry?.getAttribute('position');
    if (!positions) return;
    for (let index = 0; index < positions.count; index++) {
      onPosition(point.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld));
    }
  });
}

test('aisle, wall and corner impacts fit the suit, keep lens clearance, and frame the visor', () => {
  const cases = [
    { snapshot: snapshotFor(Math.PI), compact: false },
    { snapshot: snapshotFor(Math.PI, { x: 0.755 }), compact: false },
    { snapshot: snapshotFor(Math.PI, { x: 1.75, z: 2.75, yaw: 2 * Math.PI / 3, distance: 0.88 }), compact: true },
  ];
  for (const { snapshot, compact } of cases) {
    const view = makeView();
    try {
      const capture = createCapturePresentation(view, maze, snapshot);
      for (let step = 0; step <= 12; step++) {
        capture.render(capture.durationMs * step / 12);
        assert.equal(view.pose.helmetOnly, compact);
        meshPositions(compact ? view.suit.helmet : view.suit.root, point => {
          assert.ok(maze.canOccupy(point.x, point.z, 0.00001));
        });
      }

      const impact = view.frames.at(-1);
      const camera = new PerspectiveCamera(75, 16 / 9, 0.05, 120);
      camera.position.set(impact.x, dimensions.eyeHeight, impact.z);
      camera.rotation.set(impact.pitch, impact.yaw, impact.roll, 'YXZ');
      camera.updateMatrixWorld();
      camera.zoom = visorZoom(impact.visor, camera, new Vector3());
      camera.updateProjectionMatrix();
      meshPositions(compact ? view.suit.helmet : view.suit.root, point => {
        assert.ok(point.applyMatrix4(camera.matrixWorldInverse).z <= -0.12);
      });

      let left = Infinity;
      let right = -Infinity;
      meshPositions(impact.visor, point => {
        point.project(camera);
        left = Math.min(left, point.x);
        right = Math.max(right, point.x);
      });
      const width = (right - left) / 2;
      assert.ok(width >= 0.55 && width <= 0.7, `visor width ${width} at (${snapshot.playerX}, ${snapshot.playerZ})`);
    } finally {
      view.dispose();
    }
  }
});

test('missing capture data and an unavailable renderer bail out before allocating a suit', () => {
  const view = { addSuit: () => assert.fail('must not create an actor') };
  assert.equal(createCapturePresentation(view, maze), undefined);
  assert.equal(createCapturePresentation(view, maze, { ...snapshotFor(0), playerX: -2 }), undefined);
  assert.equal(createCapturePresentation({ ...view, contextAvailable: () => false }, maze, snapshotFor(0)), undefined);
});
