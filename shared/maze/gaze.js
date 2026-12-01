import { sampleRange } from './mimic-actions.js';
import { distanceBetween } from './navigation.js';

export const gazeSettings = Object.freeze({
  range: 5,
  hold: [0.45, 1.1],
  interval: [0.35, 1.25],
  yaw: 1.2,
  lookBackYaw: 1.75,
  pitch: 0.14,
  turnSpeed: [1.5, 3],
  reactionChance: 0.5,
  reactionHold: [0.3, 0.7],
  cooldown: 1.2,
  closingWindow: 0.3,
  closingDistance: 0.6,
  corridorGlanceAngle: 0.25,
  glanceOffset: [0.055, 0.16],
  glanceClearance: 1.3,
});

const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
const angleTo = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);

export const trackingSettings = Object.freeze({
  interval: [0.12, 0.24],
  error: Math.PI / 90,
  overshoot: Math.PI / 90,
  settleFraction: 0.5,
  accuracyChance: 0.5,
  stationaryTime: 0.35,
  stationaryTolerance: 0.025,
});

export function createTrackingAim(settings, random) {
  let sampledYaw;
  let bias = 0;
  let correction = 0;
  let interval = 0;
  let remaining = 0;
  let anchor;
  let stillTime = 0;
  return (elapsed, position, player, bodyYaw) => {
    if (!anchor || distanceBetween(anchor, player) > settings.stationaryTolerance) {
      anchor = { x: player.x, z: player.z };
      stillTime = 0;
    } else {
      stillTime += elapsed;
    }
    if (stillTime >= settings.stationaryTime) {
      sampledYaw = angleTo(position, player);
      bias = correction = 0;
      remaining = interval;
      return sampledYaw;
    }
    remaining -= elapsed;
    if (remaining <= 0) {
      const nextYaw = angleTo(position, player);
      const change = wrap(nextYaw - (sampledYaw ?? bodyYaw));
      sampledYaw = nextYaw;
      interval = sampleRange(settings.interval, random);
      remaining = interval;
      const imperfect = random() >= settings.accuracyChance;
      bias = imperfect ? sampleRange([-settings.error, settings.error], random) : 0;
      correction = imperfect ? clamp(change * 0.2, settings.overshoot) : 0;
    }
    const settling = Math.min(1, (interval - remaining) / (interval * settings.settleFraction));
    return wrap(sampledYaw + bias + correction * (1 - settling));
  };
}

export function createGaze(settings, random) {
  let elapsed = 0;
  let until = 0;
  let readyAt = 0;
  let lastSprint = false;
  let wasClosing = false;
  let mode = 'rest';
  let focus = null;
  let targetYaw = 0;
  let targetPitch = 0;
  let turnSpeed = settings.turnSpeed[0];
  let yaw = 0;
  let pitch = 0;
  let reason = null;
  let glanceOffset = 0;
  const history = [];

  return {
    get yaw() { return yaw; },
    get pitch() { return pitch; },
    get reason() { return reason; },
    update(dt, { position, player, bodyYaw, visible, sprinted, candidates, canLook, deliberate, tracking, trackingBearing }) {
      elapsed += dt;
      const nearby = visible && distanceBetween(position, player) <= settings.range;
      if (nearby) {
        history.push({ ...player, time: elapsed });
        while (history[1]?.time <= elapsed - settings.closingWindow) history.shift();
      } else {
        history.length = 0;
      }
      let old = history[0];
      const next = history[1];
      if (old && next && old.time < elapsed - settings.closingWindow) {
        const fraction = (elapsed - settings.closingWindow - old.time) / (next.time - old.time);
        old = { x: old.x + (next.x - old.x) * fraction, z: old.z + (next.z - old.z) * fraction };
      }
      const closing = Boolean(old && distanceBetween(position, old) - distanceBetween(position, player) >= settings.closingDistance);
      const sprintOnset = sprinted && !lastSprint;
      const approachOnset = closing && !wasClosing;
      lastSprint = sprinted;
      wasClosing = closing;

      if (deliberate) {
        until = elapsed;
        mode = 'rest';
        focus = null;
        yaw += clamp(-yaw, turnSpeed * dt);
        pitch += clamp(-pitch, turnSpeed * dt);
        return;
      }
      if (nearby && mode === 'glance' && elapsed < until && elapsed >= readyAt && (sprintOnset || approachOnset)) {
        readyAt = elapsed + settings.cooldown;
        if (random() < settings.reactionChance) {
          mode = 'reaction';
          until = elapsed + sampleRange(settings.reactionHold, random);
          turnSpeed = sampleRange(settings.turnSpeed, random);
          reason = sprintOnset ? 'Player started sprinting nearby' : 'Player approached quickly';
          targetPitch = 0;
        }
      }
      if (mode === 'reaction' && !nearby) until = elapsed;
      if (elapsed >= until) {
        turnSpeed = sampleRange(settings.turnSpeed, random);
        if (mode === 'rest') {
          mode = 'glance';
          until = elapsed + sampleRange(settings.hold, random);
          const choices = candidates();
          if (tracking && visible) {
            const playerBearing = angleTo(position, player);
            const corridors = choices.filter(point =>
              Math.abs(wrap(angleTo(position, point) - playerBearing)) >= settings.corridorGlanceAngle);
            focus = corridors.length ? corridors[Math.floor(random() * corridors.length)] : null;
          } else {
            const options = nearby ? [...choices, { ...player }] : choices;
            focus = options.length ? options[Math.floor(random() * options.length)] : null;
          }
          targetYaw = focus ? 0 : sampleRange([-settings.yaw, settings.yaw], random);
          if (canLook) {
            const [min, max] = settings.glanceOffset;
            const roll = random() * 2 - 1;
            glanceOffset = (roll < 0 ? -1 : 1) * (min + Math.abs(roll) * (max - min));
          }
          targetPitch = sampleRange([-settings.pitch, settings.pitch], random);
        } else {
          mode = 'rest';
          until = elapsed + sampleRange(settings.interval, random);
          focus = null;
          targetYaw = 0;
          targetPitch = 0;
        }
      }
      const limit = mode === 'reaction' ? settings.lookBackYaw : settings.yaw;
      const point = mode === 'reaction' ? player : focus;
      const bearing = mode === 'rest' && tracking && visible ? trackingBearing ?? angleTo(position, player) :
        point && angleTo(position, point);
      let desired = bearing == null ? targetYaw : clamp(wrap(bearing - bodyYaw), limit);
      if (mode === 'glance' && canLook) {
        const alternatives = focus ? [desired + glanceOffset, desired - glanceOffset, desired] : [desired];
        if (visible) alternatives.push(wrap(angleTo(position, player) - bodyYaw));
        alternatives.push(0, -limit / 2, limit / 2, -limit, limit);
        desired = alternatives.map(angle => clamp(angle, limit)).find(angle => canLook(bodyYaw + angle))
          ?? [Math.PI / 2, -Math.PI / 2, Math.PI * 0.75, -Math.PI * 0.75, Math.PI]
            .find(angle => canLook(bodyYaw + angle)) ?? 0;
      }
      yaw += clamp(desired - yaw, turnSpeed * dt);
      pitch += clamp(targetPitch - pitch, turnSpeed * dt * 0.4);
    },
  };
}
