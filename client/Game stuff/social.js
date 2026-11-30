import { keepsSeparation, sampleRange, selectAction } from './mimic-actions.js';
import { distanceBetween } from './navigation.js';
import { approximateJiggle, createKeyboardGesture, hasReversals, keyboardSettings, movementVector } from './keyboard-motion.js';

export const socialSettings = Object.freeze({
  enabled: true,
  range: 5, near: 3, personal: 1,
  midChance: 0.06, nearChance: 0.14, reactionChance: 0.15,
  greetingChance: 0.65, probeChance: 0.03, echoChance: 0.75, echoCooldown: 4,
  history: 1.6, sampleInterval: 0.08, copyTime: 1,
  minMotion: 0.035, reversals: 2, approachDistance: 0.65,
  stopTime: 0.3, circleAngle: 0.75, circleRadiusVariation: 0.85,
  cooldown: 0.5,
  repetitions: [2, 4], pause: [0.08, 0.22],
  keyboard: keyboardSettings,
  circle: { angleVariation: 0.18, radiusVariation: 0.2, correctionChance: 0.35, correctionSpeed: 0.65 },
  retreat: [0.9, 1.7], sprintRetreat: [2.8, 4.6], arc: [0.6, 1.25], angle: [0.13, 0.28],
  peekRange: 3, peekSteps: [0.6, 0.9, 1.2],
  actions: {
    'w-s-spam': { weight: 0, duration: [0.9, 2] },
    'a-d-spam': { weight: 0, duration: [0.9, 2] },
    'wasd-spam': { weight: 0, duration: [0.9, 2] },
    circling: { weight: 7, duration: [1, 2.2] },
    spinning: { weight: 5, duration: [0.65, 1.1] },
    nodding: { weight: 10, duration: [0.7, 1.4] },
    'head-shaking': { weight: 10, duration: [0.7, 1.4] },
    copying: { weight: 0, duration: [0.75, 1.5] },
    'backing-away': { weight: 0, duration: [0.7, 1.4] },
    'fake-departure': { weight: 6, duration: [1.3, 2.5] },
    'startled-sprint': { weight: 5, duration: [0.6, 1] },
    staring: { weight: 14, duration: [0.6, 1.6] },
    peeking: { weight: 5, duration: [1.3, 2.5] },
  },
});

const reactions = {
  circling: 'circling', stopped: 'staring',
};

const keyProbes = ['w-s-spam', 'a-d-spam', 'wasd-spam'];

export function createEncounterGestures(settings, random) {
  let greeted = false;
  let probed = false;
  let echoIn = 0;
  let burstActive = false;
  return {
    opening() {
      if (!greeted) {
        greeted = true;
        if (random() < settings.greetingChance) {
          return { name: 'backing-away', reason: 'Gave the player space at first sight' };
        }
        return null;
      }
      if (probed) return null;
      probed = true;
      if (random() >= settings.probeChance) return null;
      const index = Math.min(keyProbes.length - 1, Math.floor(random() * keyProbes.length));
      return { name: keyProbes[index], reason: 'Tested the player with a short gesture', probe: true };
    },
    echo(elapsed, patterns, input, eligible) {
      echoIn = Math.max(0, echoIn - elapsed);
      const strafe = patterns.includes('strafing') && hasReversals(input, 'strafe', settings.reversals);
      const forward = patterns.includes('forward/backward') && hasReversals(input, 'forward', settings.reversals);
      const inBurst = strafe || forward;
      const fresh = inBurst && !burstActive;
      burstActive = inBurst;
      if (!fresh || !eligible || echoIn > 0) return null;
      echoIn = settings.echoCooldown;
      if (random() >= settings.echoChance) return null;
      const axis = strafe ? 'strafe' : 'forward';
      return { name: 'copying', reason: 'Echoed the player’s key taps',
        copy: approximateJiggle(input, axis, settings.keyboard, random) };
    },
  };
}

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
      if (!first || first === last) return { patterns };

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
      return { patterns };
    },
  };
}

export function chooseSocial(settings, distance, patterns, previous, random) {
  if (distance > settings.range || distance < settings.personal) return null;
  const signal = Object.keys(reactions).find(pattern => patterns.includes(pattern) && reactions[pattern] !== previous);
  if (signal && random() < settings.reactionChance) return { name: reactions[signal], reason: `Reacted to ${signal}` };
  if (random() >= (distance <= settings.near ? settings.nearChance : settings.midChance)) return null;
  const name = selectAction(settings.actions, previous, random);
  return Object.hasOwn(settings.actions, name) ? { name, reason: 'Initiated a social interaction' } : null;
}

export function socialTravelTime(position, route, speed) {
  return route.reduce((time, beat, index) =>
    time + distanceBetween(route[index - 1]?.point ?? position, beat.point) / (beat.speed ?? speed) + beat.pause, 0);
}

export function createSocialAction({ name, maze, navigation, position, player, copy, settings, random, probe = false }) {
  const social = settings.social;
  const duration = sampleRange(social.actions[name].duration, random);
  const repetitions = probe ? social.repetitions[0] :
    Math.floor(sampleRange([social.repetitions[0], social.repetitions[1] + 1], random));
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
  if (['w-s-spam', 'a-d-spam', 'wasd-spam', 'copying'].includes(name)) {
    const keyboard = createKeyboardGesture(name, copy, Math.atan2(-forward.x, -forward.z),
      direction, repetitions, settings.walkSpeed, social.keyboard, random);
    if (!keyboard) return null;
    let previous = position;
    let hasMotion = false;
    const route = keyboard.steps.map(({ forward, strafe, duration }) => {
      const vector = movementVector(forward, strafe, keyboard.yaw);
      const distance = (forward || strafe) ? keyboard.speed * duration : 0;
      const endpoint = amount => ({ x: previous.x + vector.x * amount, z: previous.z + vector.z * amount });
      let safeDistance = distance;
      if (distance && !clear(previous, endpoint(distance))) {
        let low = 0;
        let high = distance;
        while (high - low > 0.001) {
          const step = (high + low) / 2;
          if (clear(previous, endpoint(step))) low = step;
          else high = step;
        }
        safeDistance = low;
      }
      const point = endpoint(safeDistance);
      previous = point;
      hasMotion ||= safeDistance > 0.001;
      return { point, duration };
    });
    if (!hasMotion) return null;
    return {
      name, social: true, keyboard: true, route, speed: keyboard.speed, bodyYaw: keyboard.yaw + Math.PI,
      remaining: route.reduce((total, beat) => total + beat.duration, 0),
    };
  }
  let points = [];
  let speed = settings.walkSpeed;
  let correctionLeg = -1;

  switch (name) {
    case 'circling': {
      const arc = sampleRange(social.arc, random);
      const start = Math.atan2(position.z - player.z, position.x - player.x);
      const { angleVariation, radiusVariation, correctionChance } = social.circle;
      const offsets = Array.from({ length: repetitions }, () => ({
        angle: sampleRange([-angleVariation, angleVariation], random),
        radius: sampleRange([-radiusVariation, radiusVariation], random),
      }));
      const circle = (sign, uneven) => offsets.map(({ angle, radius }, index) => {
        const bearing = start + sign * arc * (index + 1 + (uneven ? angle : 0)) / repetitions;
        const distance = uneven ? Math.max(settings.separation, length + radius) : length;
        return { x: player.x + Math.cos(bearing) * distance, z: player.z + Math.sin(bearing) * distance };
      });
      points = [circle(direction, true), circle(-direction, true), circle(direction, false), circle(-direction, false)]
        .find(isClear);
      if (!points) return null;
      if (random() < correctionChance) correctionLeg = Math.min(points.length - 1, Math.floor(random() * points.length));
      break;
    }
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
    pause: name === 'fake-departure' || name === 'peeking' ? pause() : 0,
    ...(index === correctionLeg ? { speed: speed * social.circle.correctionSpeed } : {}),
  }));
  // Give collision-checked beats time to finish and preserve the returning leg.
  const travel = socialTravelTime(position, route, speed);
  if (route.length && duration > travel) {
    const rest = name === 'fake-departure' ? route[0] : route.at(-1);
    rest.pause += duration - travel;
  }
  return {
    name, route, social: true, remaining: Math.max(duration, travel), duration,
    repetitions, amplitude, direction, speed, wait: 0, elapsed: 0, baseYaw: null,
  };
}
