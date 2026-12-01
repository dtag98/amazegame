import { footstepCadence, stepModes } from '../../shared/maze/movement-audio.js';
import { canOccupyEllipse } from './maze-presentation.js';

const hipOffset = 0.134;
const hipHeight = 0.855;
const ankleHeight = 0.16;
const legLength = 0.695;
const bootRadius = 0.21;
const laneHalfWidth = 0.052;
const settleDuration = 0.075;
const settleLift = 0.021;
const settleTolerance = 0.001;

const mix = (from, to, fraction) => from + (to - from) * fraction;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const ease = t => t * t * (3 - 2 * t);
const approach = (value, target, step) => value + clamp(target - value, -step, step);

function toWorld({ x, z, cosine, sine, scaleX, scaleZ }, localX, localZ) {
  return {
    x: x + scaleX * (cosine * localX + sine * localZ),
    z: z + scaleZ * (cosine * localZ - sine * localX),
  };
}

function inverseDirection({ cosine, sine, scaleX, scaleZ }, dx, dz) {
  return { x: cosine * dx / scaleX - sine * dz / scaleZ, z: sine * dx / scaleX + cosine * dz / scaleZ };
}

function toLocal(frame, point) {
  return inverseDirection(frame, point.x - frame.x, point.z - frame.z);
}

function horizontalReach(hipY, ankleY) {
  const height = hipHeight + hipY - ankleY;
  return Math.sqrt(Math.max(0, legLength ** 2 - height ** 2));
}

function limitReach(frame, side, point, y) {
  const local = toLocal(frame, point);
  const hip = side * hipOffset + frame.hipX;
  const dx = side * Math.max(laneHalfWidth, side * local.x) - hip;
  const limit = Math.min(0.38, horizontalReach(frame.hipY, y));
  const fraction = Math.min(1, limit / Math.max(1e-9, Math.hypot(dx, local.z)));
  return toWorld(frame, hip + dx * fraction, local.z * fraction);
}

function canOccupyFoot(maze, { radiusX, radiusZ }, { x, z }, margin = 0) {
  return canOccupyEllipse(maze, x, z, radiusX + margin, radiusZ + margin);
}

function limitWall(maze, frame, from, to) {
  if (frame.radiusX === frame.radiusZ && maze.hasClearSegment(from, to, frame.radiusX)) return to;
  // Check the scaled boot outline along short intervals at corners and when
  // the model has different clearance across the two world axes.
  const distance = Math.hypot(to.x - from.x, to.z - from.z);
  const steps = Math.max(1, Math.ceil(distance / 0.012));
  let last = from;
  for (let index = 1; index <= steps; index++) {
    const point = { x: mix(from.x, to.x, index / steps), z: mix(from.z, to.z, index / steps) };
    if (!canOccupyFoot(maze, frame, point, 0.006)) break;
    last = point;
  }
  return last;
}

function fitSwingPoint(maze, frame, foot, desired, y) {
  const target = limitReach(frame, foot.side, desired, y);
  const origin = toWorld(frame, foot.side * hipOffset + frame.hipX, 0);
  const previous = limitReach(frame, foot.side, foot, y);
  const start = canOccupyFoot(maze, frame, previous) ? previous : limitWall(maze, frame, origin, previous);
  return limitWall(maze, frame, start, target);
}

function groundFoot(maze, frame, foot) {
  const current = toLocal(frame, foot);
  const hip = foot.side * hipOffset + frame.hipX;
  const limit = Math.min(0.38, horizontalReach(frame.hipY, ankleHeight));
  // Keep a valid world anchor exactly. Once it leaves the reachable region,
  // move it only back onto that region while keeping the sole on the floor.
  if (Math.hypot(current.x - hip, current.z) > limit + 1e-9 || foot.side * current.x < laneHalfWidth ||
      !canOccupyFoot(maze, frame, foot)) {
    Object.assign(foot, fitSwingPoint(maze, frame, foot, foot, ankleHeight));
  }
  foot.y = ankleHeight;
  foot.pitch = 0;
}

function placeSwingFoot(maze, frame, foot, start, target, progress, lift, pitch) {
  const fraction = ease(progress);
  const point = { x: mix(start.x, target.x, fraction), z: mix(start.z, target.z, fraction) };
  const y = progress === 1 ? ankleHeight :
    Math.min(0.30, mix(start.y, ankleHeight, fraction) + lift * Math.sin(Math.PI * progress));
  Object.assign(foot, fitSwingPoint(maze, frame, foot, point, y), { y, pitch });
}

function stancePoint(frame, foot) {
  return toWorld(frame, foot.side * hipOffset, 0);
}

function chooseSettleFoot(frame, feet) {
  const airborne = feet.find(foot => foot.y > ankleHeight);
  if (airborne) return airborne;
  const offsets = feet.map(foot => {
    const target = stancePoint(frame, foot);
    return Math.hypot(target.x - foot.x, target.z - foot.z);
  });
  if (Math.max(...offsets) <= settleTolerance) return;
  return offsets[0] >= offsets[1] ? feet[0] : feet[1];
}

function keepSupportReach(frame, foot) {
  const local = toLocal(frame, foot);
  const horizontal = Math.hypot(local.x - foot.side * hipOffset - frame.hipX, local.z);
  if (horizontal > 0.38) return;
  const allowedHip = ankleHeight + Math.sqrt(legLength ** 2 - horizontal ** 2) - hipHeight;
  frame.hipY = Math.min(frame.hipY, allowedHip);
}

function leadFoot(frame, side, { x, z }, speed, fast, travelScale) {
  const reach = horizontalReach(frame.hipY, ankleHeight);
  const lead = Math.min(reach * 0.92, speed * mix(0.1, 0.075, fast) / travelScale);
  return toWorld(frame, side * Math.max(0.092, hipOffset + side * x * lead), z * lead);
}

function validBeat(beat) {
  return Number.isSafeInteger(beat?.index) && beat.index >= 0 &&
    Number.isFinite(beat.phase) && beat.phase >= 0 && beat.phase < 1;
}

export function createSuitLocomotion(maze, { mimic = false } = {}) {
  let weight = 0;
  let fast = 0;
  let quiet = 0;
  let speed = 0;
  let travelX = 0;
  let travelZ = 0;
  let feet;
  let beat;
  let usingAudio = false;
  let swing;
  let stopping = false;
  let closing;

  function reset() {
    weight = fast = quiet = speed = travelX = travelZ = 0;
    usingAudio = stopping = false;
    feet = beat = swing = closing = undefined;
  }

  function advanceClock(supplied, mode, dt) {
    if (validBeat(supplied) && (usingAudio || !beat || supplied.strike)) {
      usingAudio = true;
      return { index: supplied.index, phase: supplied.phase, strike: Boolean(supplied.strike) };
    }
    usingAudio = false;
    if (!beat) return { index: 0, phase: 0, strike: true };
    const phase = beat.phase + dt * footstepCadence(mode, mimic);
    const beats = Math.floor(phase);
    return { index: beat.index + beats, phase: phase - beats, strike: beats > 0 };
  }

  function moveFeet(frame, direction, leadScale) {
    const supportIndex = beat.index % 2;
    const support = feet[supportIndex];
    const stepping = feet[1 - supportIndex];
    groundFoot(maze, frame, support);
    if (!swing) {
      swing = { ...stepping, phase: Math.max(beat.phase, mix(0.055, 0.025, fast)) };
    }
    const progress = clamp((beat.phase - swing.phase) / Math.max(0.001, 1 - swing.phase), 0, 1);
    if (progress === 0 && swing.y === ankleHeight) {
      groundFoot(maze, frame, stepping);
      swing.x = stepping.x;
      swing.z = stepping.z;
      return;
    }
    const lift = Math.max(0, mix(0.071, 0.115, fast) - (swing.y - ankleHeight));
    const pitch = mix(swing.pitch, 0, ease(progress)) - 0.19 * Math.sin(2 * Math.PI * progress);
    const target = leadFoot(frame, stepping.side, direction, speed, fast, leadScale);
    placeSwingFoot(maze, frame, stepping, swing, target, progress, lift, pitch);
  }

  function settleFeet(frame, dt) {
    if (!closing) {
      const foot = chooseSettleFoot(frame, feet);
      if (foot) {
        const start = { ...foot };
        closing = { foot, start, time: 0, lift: foot.y === ankleHeight ? settleLift : 0 };
      }
    }
    for (const foot of feet) {
      if (foot === closing?.foot) continue;
      keepSupportReach(frame, foot);
      groundFoot(maze, frame, foot);
    }
    if (!closing) return;
    const { foot, start, lift } = closing;
    const advance = closing.time ? dt : Math.min(dt, settleDuration * 0.55);
    const progress = clamp((closing.time += advance) / settleDuration, 0, 1);
    const pitch = mix(start.pitch, 0, ease(progress));
    placeSwingFoot(maze, frame, foot, start, stancePoint(frame, foot), progress, lift, pitch);
    if (progress === 1) closing = undefined;
  }

  function update({ x, z, yaw, scaleXZ, scaleX = scaleXZ, scaleZ = scaleXZ, stepMode, stepBeat, elapsed, dx, dz, reposition }) {
    if (reposition || !(scaleX > 0 && scaleZ > 0) || ![x, z, yaw, scaleX, scaleZ, dx, dz, elapsed].every(Number.isFinite)) {
      reset();
      return;
    }
    const dt = clamp(elapsed, 0, 0.05);
    const distance = Math.hypot(dx, dz);
    const hasGait = stepMode === stepModes.walk || stepMode === stepModes.fast;
    const moving = hasGait && distance > 0.0002 && dt > 0;
    quiet = moving ? 0 : quiet + dt;
    const settling = !hasGait || quiet > 0.045;
    if (!feet && !moving) return;

    weight = approach(weight, settling ? 0 : 1, dt / (settling ? 0.16 : 0.12));
    if (moving || settling) fast = approach(fast, moving && stepMode === stepModes.fast ? 1 : 0, dt / 0.12);
    if (moving) {
      speed = Math.min(10, distance / dt);
      const turnBlend = feet ? Math.min(1, dt / 0.07) : 1;
      travelX = mix(travelX, dx / distance, turnBlend);
      travelZ = mix(travelZ, dz / distance, turnBlend);
    }
    if (moving || (!settling && feet && validBeat(stepBeat))) {
      const next = advanceClock(stepBeat, stepMode, moving ? dt : 0);
      if (stopping || next.index !== beat?.index || (next.strike && next.phase < beat.phase)) swing = undefined;
      beat = next;
      closing = undefined;
      stopping = false;
    } else if (!hasGait) {
      usingAudio = false;
    }
    const frame = {
      x, z, scaleX, scaleZ, cosine: Math.cos(yaw), sine: Math.sin(yaw),
      radiusX: bootRadius * scaleX + 0.002, radiusZ: bootRadius * scaleZ + 0.002,
    };
    const localDirection = inverseDirection(frame, travelX, travelZ);
    const localLength = Math.hypot(localDirection.x, localDirection.z);
    const leadScale = localLength > 1e-9 ? Math.hypot(travelX, travelZ) / localLength : Math.min(scaleX, scaleZ);
    const direction = { x: localDirection.x * leadScale, z: localDirection.z * leadScale };
    const angle = Math.PI * ((beat.index % 2) + beat.phase);
    const transfer = Math.cos(angle);
    const rise = -Math.cos(2 * angle);
    const strikeWeight = settling ? 0 : 1 - ease(Math.min(1, beat.phase / 0.22));
    frame.hipX = weight * (-0.023 * transfer + 0.014 * direction.x) - 0.012 * transfer * strikeWeight;
    frame.hipY = weight * (mix(-0.049, -0.085, fast) + 0.010 * rise) - 0.012 * strikeWeight;
    feet ??= [-1, 1].map(side => ({
      ...toWorld(frame, side * hipOffset, 0),
      y: ankleHeight,
      side,
      pitch: 0,
    }));
    if (settling) {
      stopping = true;
      settleFeet(frame, dt);
    } else {
      moveFeet(frame, direction, leadScale);
    }
    if (!weight && settling && !closing && !chooseSettleFoot(frame, feet)) {
      reset();
      return;
    }
    const pump = weight * transfer * mix(0.29, 0.58, fast) * (direction.z + 0.32 * direction.x);
    return {
      hipX: frame.hipX,
      hipY: frame.hipY,
      lean: weight * direction.z * mix(0.043, 0.14, fast),
      roll: weight * (-0.021 * transfer - 0.056 * direction.x),
      feet: feet.map(foot => ({ ...toLocal(frame, foot), y: foot.y, pitch: foot.pitch })),
      arms: [pump, -pump].map(pitch => ({ pitch, elbow: weight * mix(0.17, 0.72, fast) - Math.min(0, pitch) * 0.31 })),
    };
  }

  return { update, reset };
}
