import { keepsSeparation, sampleRange, selectAction } from './mimic-actions.js';
import { distanceBetween } from './navigation.js';

export const socialSettings = Object.freeze({
  enabled: true,
  range: 5, near: 3, personal: 1, personalHysteresis: 0.2,
  midChance: 0.35, nearChance: 0.75, reactionChance: 0.4,
  history: 1.6, sampleInterval: 0.08, copyTime: 1,
  minMotion: 0.035, reversals: 2, approachDistance: 0.65,
  stopTime: 0.3, circleAngle: 0.75, circleRadiusVariation: 0.85,
  cooldown: 0.5,
  repetitions: [2, 4], step: [0.25, 0.65], pause: [0.08, 0.22],
  retreat: [0.9, 1.7], sprintRetreat: [2.8, 4.6], arc: [0.6, 1.25], angle: [0.13, 0.28],
  peekRange: 3, peekSteps: [0.6, 0.9, 1.2],
  actions: {
    'w-s-spam': { weight: 10, duration: [0.9, 2] },
    'a-d-spam': { weight: 10, duration: [0.9, 2] },
    circling: { weight: 7, duration: [1, 2.2] },
    spinning: { weight: 5, duration: [0.65, 1.1] },
    nodding: { weight: 10, duration: [0.7, 1.4] },
    'head-shaking': { weight: 10, duration: [0.7, 1.4] },
    copying: { weight: 8, duration: [0.75, 1.5] },
    'backing-away': { weight: 10, duration: [0.7, 1.4] },
    'fake-departure': { weight: 6, duration: [1.3, 2.5] },
    'startled-sprint': { weight: 5, duration: [0.6, 1] },
    staring: { weight: 14, duration: [0.6, 1.6] },
    peeking: { weight: 5, duration: [1.3, 2.5] },
  },
});

const reactions = {
  approaching: 'backing-away', strafing: 'a-d-spam', 'forward/backward': 'w-s-spam',
  circling: 'circling', stopped: 'staring',
};

export function createMotionHistory(settings) {
  let time = 0;
  let origin;
  const samples = [];

  return {
    record(elapsed, player, yaw) {
      time += elapsed;
      if (!origin) origin = { ...player, time, yaw };
      if (time - origin.time < settings.sampleInterval) return;
      const dx = player.x - origin.x;
      const dz = player.z - origin.z;
      samples.push({
        ...player, time, duration: time - origin.time,
        forward: -Math.sin(origin.yaw) * dx - Math.cos(origin.yaw) * dz,
        side: Math.cos(origin.yaw) * dx - Math.sin(origin.yaw) * dz,
      });
      origin = { ...player, time, yaw };
      while (samples[0]?.time < time - settings.history) samples.shift();
    },
    detect(center) {
      const patterns = [];
      const countReversals = axis => {
        let previous = 0;
        let count = 0;
        for (const sample of samples) {
          if (Math.abs(sample[axis]) < settings.minMotion) continue;
          const sign = Math.sign(sample[axis]);
          if (previous && previous !== sign) count++;
          previous = sign;
        }
        return count;
      };
      if (countReversals('side') >= settings.reversals) patterns.push('strafing');
      if (countReversals('forward') >= settings.reversals) patterns.push('forward/backward');
      const first = samples[0];
      const last = samples.at(-1);
      if (!first || first === last) return { patterns, copy: [] };

      const radii = samples.map(point => distanceBetween(point, center));
      if (radii[0] - radii.at(-1) >= settings.approachDistance) patterns.push('approaching');
      if (Math.min(...radii) >= settings.personal &&
          Math.max(...radii) - Math.min(...radii) <= settings.circleRadiusVariation) {
        let turn = 0;
        let travel = 0;
        for (let i = 1; i < samples.length; i++) {
          const previous = samples[i - 1];
          const point = samples[i];
          const a = Math.atan2(previous.z - center.z, previous.x - center.x);
          const b = Math.atan2(point.z - center.z, point.x - center.x);
          const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a));
          turn += delta;
          travel += Math.abs(delta);
        }
        if (Math.abs(turn) >= settings.circleAngle && Math.abs(turn) >= travel * 0.8) patterns.push('circling');
      }
      const moving = sample => Math.hypot(sample.forward, sample.side) >= settings.minMotion;
      const lastMovement = samples.findLast(moving);
      if (lastMovement && last.time - lastMovement.time >= settings.stopTime) patterns.push('stopped');
      const recent = samples.filter(sample => sample.time > last.time - settings.copyTime);
      return { patterns, copy: recent.some(moving) ? recent : [] };
    },
  };
}

export function chooseSocial(settings, distance, patterns, previous, random) {
  if (distance > settings.range) return null;
  if (distance < settings.personal) {
    return { name: previous === 'backing-away' ? 'staring' : 'backing-away', reason: 'Player entered personal space' };
  }
  const signal = Object.keys(reactions).find(pattern => patterns.includes(pattern) && reactions[pattern] !== previous);
  if (signal && random() < settings.reactionChance) return { name: reactions[signal], reason: `Reacted to ${signal}` };
  if (random() >= (distance <= settings.near ? settings.nearChance : settings.midChance)) return null;
  return { name: selectAction(settings.actions, previous, random), reason: 'Initiated a social interaction' };
}

export function createSocialAction({ name, maze, navigation, position, player, copy, settings, random }) {
  const social = settings.social;
  const duration = sampleRange(social.actions[name].duration, random);
  const repetitions = Math.floor(sampleRange([social.repetitions[0], social.repetitions[1] + 1], random));
  const amplitude = sampleRange(social.angle, random);
  const direction = random() < 0.5 ? -1 : 1;
  const length = distanceBetween(position, player);
  const forward = length > 0 ? { x: (player.x - position.x) / length, z: (player.z - position.z) / length } :
    { x: 0, z: 1 };
  const offset = (point, f, s) => ({
    x: point.x + forward.x * f - forward.z * s,
    z: point.z + forward.z * f + forward.x * s,
  });
  const pause = () => sampleRange(social.pause, random);
  const clear = (from, to) => maze.hasClearSegment(from, to, settings.radius) &&
    keepsSeparation(from, to, player, settings.separation);
  const isClear = points => points.every((point, i) => clear(points[i - 1] ?? position, point));
  let points = [];
  let speed = settings.walkSpeed;
  let oscillating = false;

  switch (name) {
    case 'w-s-spam':
    case 'a-d-spam': {
      const axial = name === 'w-s-spam';
      for (let i = 0; i < repetitions * 2; i++) {
        const distance = sampleRange(social.step, random) * (i % 2 === 0 ? direction : -direction);
        const point = offset(points.at(-1) ?? position, axial ? distance : 0, axial ? 0 : distance);
        points.push(point);
      }
      oscillating = true;
      break;
    }
    case 'circling': {
      const arc = sampleRange(social.arc, random);
      const start = Math.atan2(position.z - player.z, position.x - player.x);
      for (const sign of [direction, -direction]) {
        points = Array.from({ length: repetitions }, (_, index) => {
          const angle = start + sign * arc * (index + 1) / repetitions;
          return { x: player.x + Math.cos(angle) * length, z: player.z + Math.sin(angle) * length };
        });
        if (isClear(points)) break;
      }
      break;
    }
    case 'copying':
      for (const sample of copy) {
        const limit = social.step[1];
        const clamp = value => Math.max(-limit, Math.min(limit, value));
        points.push(offset(points.at(-1) ?? position, clamp(sample.forward), clamp(sample.side)));
      }
      if (!points.length) return null;
      break;
    case 'backing-away':
    case 'fake-departure':
    case 'startled-sprint': {
      const distance = sampleRange(name === 'startled-sprint' ? social.sprintRetreat : social.retreat, random);
      const alternatives = [offset(position, -distance, 0), offset(position, -distance / 2, distance / 2),
        offset(position, -distance / 2, -distance / 2)];
      const destination = alternatives.find(point => clear(position, point));
      if (!destination) return null;
      points = name === 'fake-departure' ? [destination, { ...position }] : [destination];
      if (name === 'startled-sprint') speed = settings.sprintSpeed;
      break;
    }
    case 'peeking': {
      const start = navigation.cellAt(position, settings.radius);
      const routes = navigation.search(start);
      for (const cell of routes.cells()) {
        if (routes.distanceTo(cell) > social.peekRange) break;
        const center = navigation.center(cell);
        if (distanceBetween(center, position) > social.peekRange || !maze.hasClearSegment(center, player)) continue;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const neighbor = navigation.center({ row: cell.row + dr, column: cell.column + dc });
          if (maze.hasClearSegment(neighbor, player) || !clear(center, neighbor)) continue;
          const cover = social.peekSteps
            .filter(step => step < maze.spacing)
            .map(step => ({ x: center.x + dc * step, z: center.z + dr * step }))
            .find(point => !maze.hasClearSegment(point, player)) ?? neighbor;
          const approach = routes.routeTo(cell).map(navigation.center);
          points = [...approach, cover, center, cover];
          if (isClear(points)) break;
          points = [];
        }
        if (points.length) break;
      }
      if (!points.length) return null;
      break;
    }
    case 'spinning':
    case 'nodding':
    case 'head-shaking':
    case 'staring':
      break;
    default:
      return null;
  }
  if (!isClear(points)) return null;
  const route = points.map((point, index) => ({
    point,
    pause: name === 'copying'
      ? Math.max(0, copy[index].duration - distanceBetween(points[index - 1] ?? position, point) / speed)
      : oscillating || name === 'fake-departure' || name === 'peeking' ? pause() : 0,
  }));
  // Give collision-checked beats time to finish and preserve the returning leg.
  let previous = position;
  const travel = route.reduce((total, beat) => {
    const time = distanceBetween(previous, beat.point) / speed + beat.pause;
    previous = beat.point;
    return total + time;
  }, 0);
  if (route.length && duration > travel) {
    const rest = name === 'fake-departure' ? route[0] : route.at(-1);
    rest.pause += duration - travel;
  }
  return {
    name, route, social: true, remaining: Math.max(duration, travel), duration,
    repetitions, amplitude, direction, speed, wait: 0, elapsed: 0, baseYaw: null,
  };
}
