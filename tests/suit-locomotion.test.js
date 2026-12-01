import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canOccupyEllipse, fitSuitToWalls } from '../client/src/maze-presentation.js';
import { createSuitLocomotion } from '../client/src/suit-locomotion.js';
import { layout } from '../shared/maze/layout.js';
import { createMaze, dimensions } from '../shared/maze/maze.js';
import { footstepCadence, stepModes } from '../shared/maze/movement-audio.js';

const open = { canOccupy: () => true, hasClearSegment: () => true };
const dt = 1 / 60;
const ankleHeight = 0.16;
const epsilon = 1e-7;
const forward = { x: 0, z: 1 };
const standing = { x: 0, z: 0, yaw: 0, scaleXZ: 1, stepMode: stepModes.idle, elapsed: dt, dx: 0, dz: 0 };
const walking = { ...standing, stepMode: stepModes.walk };

function walkFrames(animator, { speed, mode, count, last = standing, direction = forward }) {
  const dx = direction.x * speed * last.elapsed;
  const dz = direction.z * speed * last.elapsed;
  let frame = { ...last, stepMode: mode, dx, dz };
  return Array.from({ length: count }, () => {
    frame = { ...frame, x: frame.x + dx, z: frame.z + dz };
    return { frame, pose: animator.update(frame) };
  });
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function worldFoot(frame, { x, z }) {
  const cos = Math.cos(frame.yaw);
  const sin = Math.sin(frame.yaw);
  return {
    x: frame.x + (frame.scaleX ?? frame.scaleXZ) * (cos * x + sin * z),
    z: frame.z + (frame.scaleZ ?? frame.scaleXZ) * (cos * z - sin * x),
  };
}

function reachableAnchor(maze, frame, pose, point, side) {
  const scaleX = frame.scaleX ?? frame.scaleXZ;
  const scaleZ = frame.scaleZ ?? frame.scaleXZ;
  const cos = Math.cos(frame.yaw);
  const sin = Math.sin(frame.yaw);
  const dx = (point.x - frame.x) / scaleX;
  const dz = (point.z - frame.z) / scaleZ;
  const x = cos * dx - sin * dz;
  const z = sin * dx + cos * dz;
  const horizontal = Math.hypot(x - pose.hipX - side * 0.134, z);
  return horizontal <= 0.38 + epsilon && x * side >= 0.052 &&
    Math.hypot(horizontal, 0.855 + pose.hipY - ankleHeight) <= 0.695 + epsilon &&
    canOccupyEllipse(maze, point.x, point.z, 0.21 * scaleX + 0.002, 0.21 * scaleZ + 0.002);
}

function checkBootTrace(samples, maze, continuity) {
  let previous = [];
  let planted = 0;
  let corrected = 0;
  let lifted = 0;
  let plantedFrames = 0;
  for (const { frame, pose } of samples) {
    if (!pose) {
      previous = [];
      continue;
    }
    if (pose.feet.some(foot => foot.y === ankleHeight)) plantedFrames++;
    previous = pose.feet.map((foot, index) => {
      const side = index === 0 ? -1 : 1;
      const hipX = pose.hipX + side * 0.134;
      const reach = Math.hypot(foot.x - hipX, 0.855 + pose.hipY - foot.y, foot.z);
      assert.ok(reach <= 0.695 + epsilon, `ankle overextends the leg: ${reach}`);
      assert.ok(foot.y >= ankleHeight && foot.y <= 0.30);
      const point = worldFoot(frame, foot);
      const radiusX = 0.21 * (frame.scaleX ?? frame.scaleXZ);
      const radiusZ = 0.21 * (frame.scaleZ ?? frame.scaleXZ);
      assert.ok(canOccupyEllipse(maze, point.x, point.z, radiusX, radiusZ));
      if (foot.y > ankleHeight + 0.02) lifted++;
      if (previous[index]) {
        const move = distance(previous[index], point);
        assert.ok(move < continuity, `boot moved ${move} m in one frame`);
        if (previous[index].y === ankleHeight && foot.y === ankleHeight) {
          if (move < epsilon) planted++;
          else {
            assert.ok(!reachableAnchor(maze, frame, pose, previous[index], side), 'a reachable stance anchor slid');
            corrected++;
          }
        }
      }
      return { ...point, y: foot.y };
    });
  }
  return { planted, corrected, lifted, plantedFrames };
}

test('blocked, idle and unknown movement stay neutral, while a stop settles a previous stride', () => {
  const animator = createSuitLocomotion(open);
  for (let index = 0; index < 25; index++) {
    assert.equal(animator.update({ ...standing, stepMode: stepModes.fast }), undefined);
  }
  assert.equal(animator.update({ ...walking, stepMode: undefined, dx: 0.1 }), undefined);
  assert.equal(animator.update({ ...standing, z: 0.1, dz: 0.1 }), undefined);

  const moving = walkFrames(animator, { speed: 3.5, mode: stepModes.walk, count: 30 });
  const stop = { ...moving.at(-1).frame, dx: 0, dz: 0 };
  const quiet = Array.from({ length: 19 }, () => animator.update(stop));
  assert.ok(quiet[0], 'the active gait settles rather than resetting in one frame');
  assert.equal(quiet.at(-1), undefined);

  const restart = walkFrames(animator, { speed: 3.5, mode: stepModes.walk, count: 15, last: stop });
  const correction = { ...restart.at(-1).frame, z: 17, dz: 14, reposition: true };
  assert.equal(animator.update(correction), undefined);
  assert.equal(animator.update({ ...correction, reposition: false, dz: 0 }), undefined);
  const fresh = { ...correction, z: 17.05, dz: 0.05, reposition: false };
  assert.deepEqual(animator.update(fresh), createSuitLocomotion(open).update(fresh));
});

test('walk, sprint and stamina fallback blend with opposite arm pump and stable boot support', () => {
  const animator = createSuitLocomotion(open);
  const walk = walkFrames(animator, { speed: 3.5, mode: stepModes.walk, count: 90 });
  const fast = walkFrames(animator, { speed: 8, mode: stepModes.fast, count: 90, last: walk.at(-1).frame });
  const exhausted = walkFrames(animator, { speed: 3.5, mode: stepModes.walk, count: 10, last: fast.at(-1).frame });
  const walkLean = walk.at(-1).pose.lean;
  const fastLean = fast.at(-1).pose.lean;
  assert.ok(walkLean > 0 && fastLean >= 0.13);
  assert.ok(fast[0].pose.lean > walkLean && fast[0].pose.lean < fastLean);
  assert.ok(exhausted[0].pose.lean > walkLean && exhausted[0].pose.lean < fastLean);
  assert.equal(exhausted.at(-1).pose.lean, walkLean);
  const maxSwing = samples => Math.max(...samples.map(({ pose }) => Math.abs(pose.arms[0].pitch)));
  const maxLift = samples => Math.max(...samples.flatMap(({ pose }) => pose.feet.map(foot => foot.y)));
  assert.ok(maxSwing(fast) > maxSwing(walk) * 1.6);
  assert.ok(maxLift(fast) > maxLift(walk));
  for (const { pose } of [...walk, ...fast]) assert.equal(pose.arms[0].pitch, -pose.arms[1].pitch);
  const walkSupport = checkBootTrace(walk, open, 0.21);
  const fastSupport = checkBootTrace(fast, open, 0.43);
  assert.equal(walkSupport.plantedFrames, walk.length);
  assert.ok(walkSupport.planted > 12 && walkSupport.corrected > 12);
  assert.ok(fastSupport.plantedFrames >= fast.length - 6);
});

test('the fallback clock lands one alternating boot per walk, sprint and mimic beat', () => {
  const count = 290;
  for (const [mode, speed, mimic] of [
    [stepModes.walk, 3.5, false], [stepModes.fast, 8, false], [stepModes.fast, 6, true],
  ]) {
    const animator = createSuitLocomotion(open, { mimic });
    const samples = walkFrames(animator, { speed, mode, count });
    assert.equal(samples[0].pose.feet[0].y, ankleHeight);
    assert.ok(samples[0].pose.hipX < -0.01, 'the first right-boot strike transfers weight from standing');
    const interval = 1 / footstepCadence(mode, mimic);
    const strikes = [];
    for (let frame = 1; frame < samples.length; frame++) {
      const previous = samples[frame - 1].pose.feet;
      for (const [index, foot] of samples[frame].pose.feet.entries()) {
        if (foot.y === ankleHeight && previous[index].y > ankleHeight) strikes.push({ frame, index });
      }
    }
    assert.equal(strikes.length, Math.floor((count - 1) * dt / interval));
    for (const [number, strike] of strikes.entries()) {
      assert.equal(strike.index, (number + 1) % 2);
      assert.ok(Math.abs(strike.frame * dt - (number + 1) * interval) <= dt + epsilon);
    }
  }
});

test('an audible strike lands on a quiet interpolation frame and resyncs after silence', () => {
  const animator = createSuitLocomotion(open);
  let z = 0;
  function tick(stepBeat, dz = 0.043) {
    z += dz;
    return animator.update({ ...walking, z, dz, stepBeat });
  }
  const right = tick({ index: 0, phase: 0, strike: true });
  assert.equal(right.feet[0].y, ankleHeight);
  assert.ok(right.hipX < -0.01);
  assert.ok(tick({ index: 0, phase: 0.56, strike: false }).feet[1].y > ankleHeight);
  const left = tick({ index: 1, phase: 0, strike: true }, 0);
  assert.equal(left.feet[1].y, ankleHeight);
  assert.ok(left.hipX > 0);
  tick({ index: 1, phase: 0.94, strike: false });
  let silent;
  for (let frame = 0; frame < 10; frame++) silent = tick(undefined);
  assert.equal(silent.feet[0].y, ankleHeight);
  assert.ok(silent.feet[1].y > ankleHeight);

  const stale = tick({ index: 1, phase: 0.98, strike: false });
  assert.equal(stale.feet[0].y, ankleHeight);
  assert.ok(stale.feet[1].y > ankleHeight);
  const resumed = tick({ index: 1, phase: 0, strike: true });
  assert.equal(resumed.feet[1].y, ankleHeight);
  assert.ok(resumed.hipX > 0);
});

test('stopping redirects an airborne boot without lifting both boots or jumping on resume', () => {
  for (const [stepMode, speed] of [[stepModes.walk, 3.5], [stepModes.fast, 8]]) {
    for (let count = 19; count <= 55; count += 3) {
      const animator = createSuitLocomotion(open);
      const { frame, pose } = walkFrames(animator, { speed, mode: stepMode, count }).at(-1);
      const still = { ...frame, dz: 0, stepMode: stepModes.idle };
      let prior = pose;
      let descending = prior.feet.findIndex(foot => foot.y > ankleHeight);
      for (let elapsed = 0; elapsed < 18; elapsed++) {
        const stopped = animator.update(still);
        if (!stopped) {
          prior = stopped;
          break;
        }
        assert.ok(stopped.feet.some(foot => foot.y === ankleHeight));
        if (descending >= 0) {
          const { y } = stopped.feet[descending];
          assert.ok(y <= prior.feet[descending].y, 'an already airborne ankle rises again at stop');
          if (y === ankleHeight) descending = -1;
        }
        prior = stopped;
      }
      assert.equal(prior, undefined);

      const interrupted = walkFrames(animator, { speed, mode: stepMode, count, last: still }).at(-1);
      const quietFrame = { ...interrupted.frame, dz: 0, stepMode: stepModes.idle };
      const quietPose = animator.update(quietFrame);
      const resumedFrame = { ...interrupted.frame, z: interrupted.frame.z + interrupted.frame.dz };
      const resumedPose = animator.update(resumedFrame);
      assert.ok(resumedPose.feet.some(foot => foot.y === ankleHeight));
      for (const [index, foot] of resumedPose.feet.entries()) {
        const pre = worldFoot(quietFrame, quietPose.feet[index]);
        assert.ok(distance(pre, worldFoot(resumedFrame, foot)) < 0.23);
      }
    }
  }
});

test('backpedal and strafe drive the gait in the movement direction without turning the root', () => {
  const backward = walkFrames(createSuitLocomotion(open), {
    speed: 3.5, mode: stepModes.walk, count: 45, direction: { x: 0, z: -1 },
  });
  const side = walkFrames(createSuitLocomotion(open), {
    speed: 3.5, mode: stepModes.walk, count: 45, direction: { x: 1, z: 0 },
  });
  assert.ok(backward.at(-1).pose.lean < -0.03);
  assert.ok(backward.some(({ pose }) => pose.feet.some(foot => foot.y === ankleHeight && foot.z < -0.1)));
  assert.equal(side.at(-1).pose.lean, 0);
  assert.ok(side.at(-1).pose.roll < -0.02);
  assert.ok(side.some(({ pose }) => pose.feet[1].x > 0.2));
  for (const { pose } of side) assert.ok(pose.feet[0].x < 0 && pose.feet[1].x > 0);
  assert.equal(checkBootTrace(side, open, 0.21).plantedFrames, side.length);
});

test('wall-parallel travel retains planted boots and lifts the other boot to replant', () => {
  const maze = createMaze(layout);
  const walk = walkFrames(createSuitLocomotion(maze), {
    speed: 2.4, mode: stepModes.walk, count: 51, last: { ...standing, x: 0.755, z: 2.75, scaleXZ: 0.289 },
  });
  const trace = checkBootTrace(walk, maze, 0.14);
  assert.equal(trace.plantedFrames, walk.length);
  assert.ok(trace.planted > 2 && trace.corrected > 15 && trace.lifted > 12);
  let boots;
  for (const { frame, pose } of walk) {
    const next = pose.feet.map(foot => worldFoot(frame, foot));
    if (boots) assert.ok(next.every((foot, index) => Math.abs(foot.x - boots[index].x) < 0.005));
    boots = next;
  }
  const lowFrameRate = walkFrames(createSuitLocomotion(maze), {
    speed: 2.2, mode: stepModes.walk, count: 18,
    last: { ...standing, x: 0.755, z: 2.75, scaleXZ: 0.289, elapsed: 0.05 },
  });
  assert.ok(checkBootTrace(lowFrameRate, maze, 0.25).lifted > 6);
});

test('directional clearance preserves uncompressed stride and replants beside a wall at an oblique yaw', () => {
  const maze = createMaze(layout);
  const animator = createSuitLocomotion(maze);
  let last = { x: 1.38, z: 2.75 };
  const samples = Array.from({ length: 56 }, (_, index) => {
    const x = Math.max(0.755, last.x - 0.026);
    const z = last.z + 0.035;
    const { scaleX, scaleZ } = fitSuitToWalls(maze, x, z, 0.88);
    const yaw = Math.max(0, 0.49 - Math.max(0, index - 22) * 0.035);
    const frame = { ...walking, x, z, yaw, scaleXZ: undefined, scaleX, scaleZ, dx: x - last.x, dz: z - last.z };
    last = frame;
    return { frame, pose: animator.update(frame) };
  });

  const trace = checkBootTrace(samples, maze, 0.17);
  assert.equal(trace.plantedFrames, samples.length);
  assert.ok(trace.planted > 5 && trace.lifted > 15);
  const parallel = samples.filter(({ frame }) => frame.scaleZ > frame.scaleX * 2.5);
  assert.ok(parallel.length > 15, 'the wall compresses width while retaining depth');
  assert.ok(parallel.some(({ frame, pose }) =>
    pose.feet.some(foot => Math.abs(worldFoot(frame, foot).z - frame.z) > 0.17)));
});

function fitScale(maze, x, z) {
  const radius = 0.88;
  let min = 0;
  let max = radius;
  for (let index = 0; index < 8; index++) {
    const mid = (min + max) / 2;
    if (maze.canOccupy(x, z, mid)) min = mid;
    else max = mid;
  }
  return min / radius;
}

test('a maze corner and a stationary fit shrink release ankles within the actual chain reach', () => {
  const maze = createMaze(layout);
  const animator = createSuitLocomotion(maze);
  const path = [[1.5, 3.2], [2.2, 3.2], [2.2, 2.2], [3.8, 2.2]];
  const samples = [];
  let yaw = Math.PI / 2;
  for (let segment = 1; segment < path.length; segment++) {
    const [x0, z0] = path[segment - 1];
    const [x1, z1] = path[segment];
    const count = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.04);
    const dx = (x1 - x0) / count;
    const dz = (z1 - z0) / count;
    for (let index = 1; index <= count; index++) {
      const x = x0 + dx * index;
      const z = z0 + dz * index;
      const angle = Math.atan2(dx, dz) - yaw;
      yaw += Math.atan2(Math.sin(angle), Math.cos(angle)) * 0.29;
      assert.ok(maze.canOccupy(x, z, dimensions.playerRadius));
      const frame = { ...walking, x, z, yaw, dx, dz, scaleXZ: fitScale(maze, x, z) };
      samples.push({ frame, pose: animator.update(frame) });
    }
  }
  const corner = checkBootTrace(samples, maze, 0.15);
  assert.equal(corner.plantedFrames, samples.length);
  assert.ok(corner.planted > 5 && corner.lifted > 15);

  const still = createSuitLocomotion(open);
  const approach = walkFrames(still, { speed: 3.5, mode: stepModes.walk, count: 30 });
  const last = approach.at(-1).frame;
  const shrinking = Array.from({ length: 28 }, (_, index) => {
    const frame = { ...last, dz: 0, scaleXZ: Math.max(0.29, 0.9 - index * 0.1), yaw: Math.min(index, 12) * 0.05 };
    return { frame, pose: still.update(frame) };
  });
  checkBootTrace([approach.at(-1), ...shrinking], open, 0.1);
  assert.ok(shrinking.some(({ pose }) => pose?.feet.some(foot => foot.y > ankleHeight + 0.006)));
  assert.equal(shrinking.at(-1).pose, undefined);
});
