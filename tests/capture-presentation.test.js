import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createCaptureStrike, setCaptureSuitPose, visorZoom } from '../client/Game stuff/maze-view.js';
import { createCapturePresentation } from '../client/src/capture-presentation.js';
import { createCaptureTransition } from '../client/src/capture-transition.js';
import { createCaptureTorso, createExplorationSuit } from '../client/src/exploration-suit.js';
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
  const captureTorso = createCaptureTorso(suit);
  const frames = [];
  const visor = suit.helmet.getObjectByName('Visor');
  const view = {
    addSuit() {
      return {
        visor,
        setPose(pose) {
          view.pose = pose;
          setCaptureSuitPose(suit, maze, footprint, pose, captureTorso);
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
    captureTorso,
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
      assert.ok(capture.windupStartMs >= minimum && capture.windupStartMs <= maximum);
      capture.render(0);
      capture.render(44);
      capture.render(capture.windupStartMs);
      const [first, turning, visorPeak] = view.frames;
      assert.equal(first.yaw, yaw);
      assert.equal(turning.grab.amount > 0, grab);
      assert.equal(visorPeak.grab.amount, 0);
      assert.equal(visorPeak.strike, undefined);
      assert.ok(Math.abs(visorPeak.yaw - (yaw + turn)) < 1e-9);
      assert.ok(view.frames.every(frame => frame.x === 1.5 && frame.z === 3));
      assert.equal(visorPeak.framing, 1);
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
    assert.ok(fromSnapshot.windupStartMs > 390);
    fromSnapshot.dispose();

    const capture = createCapturePresentation(view, maze, snapshot, lastLiveView);
    assert.equal(capture.windupStartMs, 180);
    capture.render(0);
    capture.render(44);
    capture.render(capture.windupStartMs);
    const [opening, approach, visorPeak] = view.frames;
    assert.equal(opening.yaw, lastLiveView.yaw);
    assert.equal(opening.pitch, lastLiveView.pitch);
    assert.equal(approach.grab.amount, 0);
    assert.ok(Math.abs(visorPeak.yaw - (bearing - 2 * Math.PI)) < 1e-9);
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
    coincident.render(coincident.windupStartMs);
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
  part.traverseVisible(mesh => {
    const positions = mesh.geometry?.getAttribute('position');
    if (!positions) return;
    for (let index = 0; index < positions.count; index++) {
      onPosition(point.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld));
    }
  });
}

function aimCamera(camera, frame) {
  camera.position.set(frame.x, dimensions.eyeHeight, frame.z);
  camera.rotation.set(frame.pitch, frame.yaw, frame.roll, 'YXZ');
  camera.updateMatrixWorld();
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  camera.zoom += (visorZoom(frame.visor, camera, new Vector3(), frame.zoomOut) - camera.zoom) * frame.framing;
  camera.updateProjectionMatrix();
}

function measureVisor(frame, camera) {
  aimCamera(camera, frame);
  let left = Infinity;
  let right = -Infinity;
  let top = -Infinity;
  let bottom = Infinity;
  meshPositions(frame.visor, point => {
    point.project(camera);
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.max(top, point.y);
    bottom = Math.min(bottom, point.y);
  });
  return {
    depth: -camera.worldToLocal(frame.focus.clone()).z,
    width: (right - left) / 2,
    centerX: (right + left) / 2,
    edges: { left, right, top, bottom },
  };
}

function localYaw(part) {
  const facing = new Vector3(0, 0, 1).applyQuaternion(part.quaternion);
  return Math.atan2(facing.x, facing.z);
}

function sleeveRingCenter(sleeve, ring, camera) {
  const positions = sleeve.geometry.getAttribute('position');
  const verticesPerRing = 12;
  const center = new Vector3();
  const point = new Vector3();
  for (let vertex = 0; vertex < verticesPerRing; vertex++) {
    center.add(point.fromBufferAttribute(positions, ring * verticesPerRing + vertex));
  }
  center.divideScalar(verticesPerRing);
  return camera.worldToLocal(sleeve.localToWorld(center));
}

test('aisle, wall and corner lunges fit the suit, keep lens clearance, and frame the visor', () => {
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
        capture.render(capture.windupStartMs * step / 12);
        assert.equal(view.pose.helmetOnly, compact);
        meshPositions(compact ? view.suit.helmet : view.suit.root, point => {
          assert.ok(maze.canOccupy(point.x, point.z, 0.00001));
        });
      }

      const visorPeak = view.frames.at(-1);
      const camera = new PerspectiveCamera(75, 16 / 9, 0.05, 120);
      aimCamera(camera, visorPeak);
      meshPositions(compact ? view.suit.helmet : view.suit.root, point => {
        assert.ok(point.applyMatrix4(camera.matrixWorldInverse).z <= -0.12);
      });

      let left = Infinity;
      let right = -Infinity;
      meshPositions(visorPeak.visor, point => {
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

test('compact torso travel stops at the last clear point on its path', () => {
  const suit = createExplorationSuit();
  const footprint = suitFootprint(suit);
  const captureTorso = createCaptureTorso(suit);
  const hinge = suit.root.getObjectByName('Upper body pivot');
  const limit = -0.022;
  const constrainedMaze = {
    canOccupy: () => true,
    hasClearSegment(from, to, clearance) {
      assert.ok(clearance > 0);
      return Math.min(from.z, to.z) >= limit;
    },
  };
  function depthAt(depth) {
    setCaptureSuitPose(suit, constrainedMaze, footprint, {
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, scale: 0.32, helmetOnly: true,
      torso: { pitch: 0, yaw: 0, roll: 0, side: 1, depth, depthLimit: depth <= 0 ? -0.14 : 0.02 },
    }, captureTorso);
    return hinge.getWorldPosition(new Vector3()).z;
  }
  try {
    assert.equal(depthAt(0), 0);
    const loaded = depthAt(-0.14);
    assert.ok(loaded >= limit && loaded < limit + 0.001, `compact travel stopped at ${loaded} m`);
    assert.ok(Math.abs(depthAt(-0.07) - loaded / 2) < 1e-9, 'the blocked path still uses the full easing range');
    assert.ok(Math.abs(depthAt(0.02) - 0.02 * 0.32) < 1e-9);
  } finally {
    suit.dispose();
  }
});

test('the chest and visor retreat together and drive forward without a held pose', () => {
  const cases = [
    { name: 'front', snapshot: snapshotFor(0) },
    { name: 'rear wall', snapshot: snapshotFor(Math.PI, { x: 0.755 }) },
    { name: 'off-center rear', snapshot: snapshotFor(-2.8, { x: 0.755 }) },
    { name: 'compact corner', snapshot: snapshotFor(Math.PI, { x: 1.75, z: 2.75, yaw: 2 * Math.PI / 3, distance: 0.88 }) },
  ];
  for (const { name, snapshot } of cases) {
    for (const aspect of [16 / 9, 9 / 16, 21 / 9]) {
      const view = makeView();
      const camera = new PerspectiveCamera(75, aspect, 0.05, 120);
      const capture = createCapturePresentation(view, maze, snapshot);
      const hinge = view.suit.root.getObjectByName('Upper body pivot');
      const torso = view.suit.root.getObjectByName('Torso');
      const away = new Vector3(snapshot.mimicX - snapshot.playerX, 0, snapshot.mimicZ - snapshot.playerZ).normalize();
      const label = `${name} at aspect ${aspect.toFixed(2)}`;
      function sample(time) {
        assert.equal(capture.render(time), true, label);
        const frame = view.frames.at(-1);
        const measurement = measureVisor(frame, camera);
        const limit = time > capture.windupStartMs ? 0.96001 : 1;
        const { left, right, top, bottom } = measurement.edges;
        assert.ok(left >= -limit, `${label} at ${time} ms: left edge ${left}`);
        assert.ok(right <= limit, `${label} at ${time} ms: right edge ${right}`);
        assert.ok(top <= limit, `${label} at ${time} ms: top edge ${top}`);
        assert.ok(bottom >= -limit, `${label} at ${time} ms: bottom edge ${bottom}`);
        meshPositions(view.suit.helmet, point => {
          assert.ok(maze.canOccupy(point.x, point.z, 0.00001), `${label}: hood intersects wall`);
          assert.ok(camera.worldToLocal(point).z < -camera.near, `${label}: hood intersects lens`);
        });
        if (frame.strike) {
          meshPositions(torso, point => {
            assert.ok(maze.canOccupy(point.x, point.z, 0.00001), `${label}: torso intersects wall`);
          });
        }
        const hingeYaw = localYaw(hinge);
        assert.ok(Math.abs(localYaw(view.suit.helmet) - 0.4 * hingeYaw) < 1e-9, `${label}: hood yaw ratio`);
        return {
          ...measurement,
          torsoDepth: hinge.getWorldPosition(new Vector3()).dot(away),
          authoredDepth: frame.pose.torso.depth,
          yaw: hingeYaw,
          strikeSide: frame.strike?.side,
        };
      }

      try {
        const lunge = sample(capture.windupStartMs);
        const rising = sample(capture.windupStartMs + 100);
        const enteringCoil = sample(capture.strikeStartMs - 2);
        const cocked = sample(capture.strikeStartMs);
        const leavingCoil = sample(capture.strikeStartMs + 2);
        const shoulderLed = sample(capture.strikeStartMs + 32);
        const sweep = sample(capture.strikeReadMs);
        const nearContact = sample(capture.durationMs - 1);
        const contact = sample(capture.durationMs);

        assert.ok(rising.depth > lunge.depth && rising.depth < cocked.depth, label);
        assert.ok(cocked.depth - lunge.depth >= 0.08, `${label}: visor retreat ${cocked.depth - lunge.depth} m`);
        assert.ok(sweep.depth < cocked.depth && nearContact.depth < sweep.depth, label);
        assert.ok(cocked.depth - nearContact.depth >= 0.08, `${label}: visor return ${cocked.depth - nearContact.depth} m`);
        assert.ok(cocked.width <= 0.75 * lunge.width, `${label}: visor only shrank from ${lunge.width} to ${cocked.width}`);
        assert.ok(sweep.width > cocked.width && nearContact.width >= 0.90 * lunge.width, label);
        const shift = Math.abs(cocked.centerX - lunge.centerX);
        assert.ok(shift >= 0.10 && shift <= 0.35, `${label}: visor center shifted ${shift} NDC`);
        assert.ok(cocked.torsoDepth - lunge.torsoDepth >= 0.03, `${label}: torso retreat`);
        assert.ok(nearContact.torsoDepth < lunge.torsoDepth, `${label}: torso finishes forward of the lunge`);
        const arrival = cocked.torsoDepth - enteringCoil.torsoDepth;
        const departure = cocked.torsoDepth - leavingCoil.torsoDepth;
        assert.ok(arrival > 0 && arrival < 0.001, `${label}: torso arrival at full windup`);
        assert.ok(departure > 0 && departure < 0.001, `${label}: torso initially drives forward`);
        assert.ok(cocked.torsoDepth - shoulderLed.torsoDepth > 0.01, `${label}: shoulder leads the forward drive`);
        assert.ok(Math.abs(lunge.authoredDepth) < 1e-9, label);
        assert.ok(Math.abs(cocked.authoredDepth + 0.14) < 1e-9, `${label}: pullback endpoint`);
        assert.ok(Math.abs(contact.authoredDepth - 0.02) < 1e-9, `${label}: drive endpoint`);
        assert.ok(Math.abs(cocked.yaw - cocked.strikeSide * 0.36) < 1e-9, `${label}: loaded shoulder yaw`);
        assert.ok(Math.abs(contact.yaw + contact.strikeSide * 0.14) < 1e-9, `${label}: shoulder yaw past neutral`);
      } finally {
        capture.dispose();
        view.dispose();
      }
    }
  }
});

test('front, rear wall and compact corner captures wind up and strike visibly before blackout', () => {
  const cases = [
    { snapshot: snapshotFor(0), rear: false },
    { snapshot: snapshotFor(Math.PI, { x: 0.755 }), rear: true },
    { snapshot: snapshotFor(-2.8, { x: 0.755 }), rear: true },
    { snapshot: snapshotFor(Math.PI, { x: 1.75, z: 2.75, yaw: 2 * Math.PI / 3, distance: 0.88 }), rear: true },
  ];

  for (const { snapshot, rear } of cases) {
    const view = makeView();
    const camera = new PerspectiveCamera(75, 16 / 9, 0.05, 120);
    const strike = createCaptureStrike(view.suit, camera, view.captureTorso);
    const away = new Vector3(snapshot.mimicX - snapshot.playerX, 0, snapshot.mimicZ - snapshot.playerZ).normalize();
    const overlay = { hidden: true, style: {}, remove() {} };
    const projections = [];
    let impacts = 0;
    const transition = createCaptureTransition({
      overlay,
      canvas: { style: {} },
      punch: {
        play() {
          assert.equal(overlay.hidden, false);
          assert.equal(overlay.style.opacity, '1');
          impacts++;
        },
        stop() {},
      },
      onPrepare() {},
      onReveal() {},
      schedule() {},
      cancel() {},
    });
    const draw = view.render;
    view.render = frame => {
      assert.equal(overlay.hidden, true);
      aimCamera(camera, frame);
      strike.pose(frame.strike);
      assert.equal(strike.fist.visible, Boolean(frame.strike));
      assert.equal(strike.sleeve.visible, Boolean(frame.strike));
      if (strike.fist.visible) {
        let torsoVisible = false;
        view.suit.root.traverseVisible(part => { torsoVisible ||= part.name === 'Torso'; });
        assert.equal(torsoVisible, true);
        let left = Infinity;
        let right = -Infinity;
        let visible = false;
        meshPositions(strike.fist, point => {
          point.applyMatrix4(camera.matrixWorldInverse);
          assert.ok(point.z < -camera.near);
          point.applyMatrix4(camera.projectionMatrix);
          left = Math.min(left, point.x);
          right = Math.max(right, point.x);
          visible ||= Math.abs(point.x) < 1 && Math.abs(point.y) < 1;
        });
        meshPositions(strike.sleeve, point => {
          assert.ok(camera.worldToLocal(point).z < -camera.near);
        });
        const { side } = frame.strike;
        const sideName = side > 0 ? 'Left' : 'Right';
        const shoulder = view.captureTorso.shoulder(side);
        assert.equal(shoulder.name, `${sideName} sleeve`);
        const shoulderPoint = shoulder.getWorldPosition(new Vector3());
        const shoulderAnchor = camera.worldToLocal(shoulderPoint.clone());
        const elbow = sleeveRingCenter(strike.sleeve, 3, camera);
        const chest = camera.worldToLocal(view.suit.root.getObjectByName('Torso').getWorldPosition(new Vector3()));
        const cuff = strike.fist.getObjectByName(`${sideName} cuff`);
        const wristAnchor = camera.worldToLocal(cuff.getWorldPosition(new Vector3()));
        assert.ok(sleeveRingCenter(strike.sleeve, 0, camera).distanceTo(shoulderAnchor) < 0.005);
        assert.ok(sleeveRingCenter(strike.sleeve, 8, camera).distanceTo(wristAnchor) < 0.005);
        projections.push({
          center: (left + right) / 2,
          width: right - left,
          visible,
          depth: -strike.fist.position.z,
          shoulderDepth: shoulderPoint.dot(away),
          elbowBehindShoulder: shoulderAnchor.z - elbow.z,
          elbowFurtherInward: Math.abs(shoulderAnchor.x - chest.x) - Math.abs(elbow.x - chest.x),
          elbowDepth: camera.localToWorld(elbow).dot(away),
        });
      }
      return draw(frame);
    };

    try {
      const capture = createCapturePresentation(view, maze, snapshot);
      const { windupStartMs, windupReadMs, strikeStartMs, strikeReadMs, durationMs } = capture;
      const windupMs = strikeStartMs - windupStartMs;
      const strikeMs = durationMs - strikeStartMs;
      assert.equal(windupMs, 420);
      assert.equal(strikeMs, 130);
      assert.equal(windupReadMs - windupStartMs, 357);
      assert.equal(strikeReadMs - strikeStartMs, 102);
      transition.start(capture);
      const frame = time => transition.frame(time, () => true);
      frame(0);
      frame(44);
      const grab = view.frames.at(-1).grab;
      assert.equal(grab.amount > 0, rear);
      frame(windupStartMs);
      assert.equal(projections.length, 0);
      const visorPeak = view.frames.at(-1);
      const peakShoulderDepth = new Map([-1, 1].map(side => [
        side,
        view.captureTorso.shoulder(side).getWorldPosition(new Vector3()).dot(away),
      ]));

      frame(windupStartMs + 50);
      const riseStart = view.frames.at(-1);
      frame(windupStartMs + 100);
      const rising = view.frames.at(-1);
      assert.ok(riseStart.strike.raise > 0 && rising.strike.raise < 1);
      assert.ok(rising.strike.raise > riseStart.strike.raise);
      assert.ok(Math.abs(rising.pose.torso.yaw) > Math.abs(riseStart.pose.torso.yaw));

      frame(windupStartMs + windupMs * 0.46);
      const raised = projections.at(-1);
      assert.equal(raised.visible, true);
      frame(windupReadMs);
      const ready = view.frames.at(-1);
      const readyProjection = projections.at(-1);
      assert.equal(readyProjection.visible, true);
      assert.equal(ready.strike.drive, 0);
      assert.equal(ready.grab.amount, 0);
      if (rear) assert.equal(ready.strike.side, -grab.side);

      frame(windupStartMs + 390);
      const lateWindup = projections.at(-1);
      assert.ok(lateWindup.shoulderDepth > readyProjection.shoulderDepth);
      assert.ok(lateWindup.elbowDepth > readyProjection.elbowDepth);

      frame(strikeStartMs);
      const cocked = projections.at(-1);
      const cockedFrame = view.frames.at(-1);
      assert.equal(cocked.visible, true);
      assert.equal(cockedFrame.strike.drive, 0);
      assert.ok(cocked.shoulderDepth > lateWindup.shoulderDepth);
      assert.ok(cocked.elbowDepth > lateWindup.elbowDepth);
      assert.ok(cocked.depth - raised.depth >= 0.025);
      assert.ok(Math.abs(cocked.center) > Math.abs(raised.center));
      assert.ok(cocked.shoulderDepth - peakShoulderDepth.get(cockedFrame.strike.side) >= 0.015);
      assert.ok(cockedFrame.focus.clone().sub(visorPeak.focus).dot(away) >= 0.01);
      assert.ok(cocked.elbowBehindShoulder >= 0.02);
      assert.ok(cocked.elbowFurtherInward > 0);
      assert.ok(cocked.elbowDepth - raised.elbowDepth >= 0.005,
        `elbow retreat at (${snapshot.playerX}, ${snapshot.playerZ}): ${cocked.elbowDepth - raised.elbowDepth} m`);

      frame(strikeStartMs + strikeMs * 0.25);
      const shoulderLead = projections.at(-1);
      frame(strikeStartMs + strikeMs * 0.5);
      const earlySweep = projections.at(-1);
      frame(strikeStartMs + strikeMs * 0.75);
      const lastQuarter = projections.at(-1);

      frame(strikeReadMs);
      const swing = projections.at(-1);
      const sweepFrame = view.frames.at(-1);
      assert.equal(swing.visible, true);
      assert.ok(swing.width >= 0.2);

      assert.ok(cocked.shoulderDepth - shoulderLead.shoulderDepth >= 0.01);
      assert.ok(shoulderLead.depth - earlySweep.depth > cocked.depth - shoulderLead.depth);
      assert.ok(Math.abs(cocked.center - earlySweep.center) >= 0.12);

      frame(durationMs - 2);
      const precedingFrame = view.frames.at(-1);
      frame(durationMs - 1);
      const beforeJolt = view.frames.at(-1);
      assert.ok(Math.abs(beforeJolt.yaw - precedingFrame.yaw) < 0.005);
      assert.equal(beforeJolt.roll, sweepFrame.roll);
      const background = new Vector3(0.15, 0.1, -2).applyMatrix4(camera.matrixWorld);
      const beforeProjection = background.clone().project(camera);

      frame(durationMs);
      const contact = projections.at(-1);
      const lastFrame = view.frames.at(-1);
      const afterProjection = background.project(camera);
      assert.equal(contact.visible, true);
      assert.equal(lastFrame.strike.drive, 1);
      assert.ok(contact.depth < swing.depth);
      assert.ok(cocked.shoulderDepth - contact.shoulderDepth >= 0.02);
      assert.ok(cockedFrame.focus.clone().sub(lastFrame.focus).dot(away) >= 0.01);
      const axialTravel = cocked.depth - contact.depth;
      assert.ok(cocked.depth - shoulderLead.depth <= axialTravel * 0.1);
      assert.ok(lastQuarter.depth - contact.depth > axialTravel * 0.5);
      assert.ok(cocked.elbowBehindShoulder - contact.elbowBehindShoulder >= 0.045);
      assert.ok(cocked.elbowDepth - contact.elbowDepth >= 0.03);
      assert.ok(contact.width > swing.width);
      assert.ok(Math.abs(contact.center) < 0.3 && Math.abs(cocked.center - contact.center) >= 0.35);
      assert.ok(Math.abs(swing.center) > Math.abs(contact.center) + 0.15);
      assert.ok(Math.abs(lastFrame.yaw - beforeJolt.yaw) >= 0.03);
      assert.ok(Math.abs(lastFrame.pitch - beforeJolt.pitch) >= 0.02);
      assert.ok(Math.abs(lastFrame.roll - beforeJolt.roll) >= 0.02);
      assert.ok(Math.hypot(afterProjection.x - beforeProjection.x, afterProjection.y - beforeProjection.y) >= 0.05);
      assert.equal(impacts, 0);
      assert.equal(overlay.hidden, true);

      frame(durationMs + 16);
      assert.equal(impacts, 1);
      assert.equal(overlay.style.opacity, '1');
      frame(durationMs + 136);
      frame(durationMs + 152);
      frame(durationMs + 952);
      assert.equal(overlay.hidden, true);
      assert.equal(impacts, 1);
    } finally {
      transition.dispose();
      strike.dispose();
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
