import { sampleRange } from './mimic-actions.js';

export const keyboardSettings = Object.freeze({
  speed: [0.95, 1.05],
  reactionDelay: [0.08, 0.25],
  holdScale: [0.88, 1.12],
  headingOffset: Math.PI / 36,
  tapDuration: [0.07, 0.18],
  tapPause: [0.015, 0.09],
  mistakeChance: 0.2,
  hesitation: [0.08, 0.16],
  replyMistakeChance: 0.30,
});

export function hasReversals(input, axis, minimum) {
  let previous = 0;
  let count = 0;
  for (const beat of input) {
    const sign = Math.sign(beat[axis]);
    if (!sign) continue;
    if (previous && sign !== previous && ++count >= minimum) return true;
    previous = sign;
  }
  return false;
}

function trimIdle(input) {
  const moving = step => step.forward || step.strafe;
  const first = input.findIndex(moving);
  return first < 0 ? [] : input.slice(first, input.findLastIndex(moving) + 1);
}

export function approximateJiggle(input, axis, settings, random) {
  const burst = trimIdle(input);
  if (random() >= settings.replyMistakeChance) return burst;
  const taps = burst.flatMap((step, index) => step[axis] ? [index] : []);
  const last = taps.at(-1);
  const choice = random();
  let reply;
  if (choice < 1 / 3) {
    const at = taps.findLastIndex((index, i) => i > 0 && burst[index][axis] !== burst[taps[i - 1]][axis]);
    if (at < 0) return burst;
    const reversal = taps[at];
    const previous = burst[taps[at - 1]];
    reply = burst.with(reversal, { ...burst[reversal], [axis]: previous[axis] });
  } else if (choice < 2 / 3) {
    reply = burst.filter((_, index) => index !== last);
  } else {
    if (last === undefined) return burst;
    const { forward, strafe, duration } = burst[last];
    reply = [...burst, { forward: 0, strafe: 0, duration: sampleRange(settings.tapPause, random) },
      { forward: -forward, strafe: -strafe, duration }];
  }
  return hasReversals(reply, axis, 1) ? trimIdle(reply) : burst;
}

export function movementVector(forward, strafe, yaw) {
  const magnitude = Math.hypot(forward, strafe);
  if (!magnitude) return { x: 0, z: 0 };
  return {
    x: (Math.cos(yaw) * strafe - Math.sin(yaw) * forward) / magnitude,
    z: (-Math.sin(yaw) * strafe - Math.cos(yaw) * forward) / magnitude,
  };
}

export function createInputHistory(window) {
  let time = 0;
  const runs = [];
  return {
    record(elapsed, { forward, strafe }) {
      if (elapsed <= 0) return;
      const last = runs.at(-1);
      if (last?.forward === forward && last.strafe === strafe) last.end += elapsed;
      else runs.push({ forward, strafe, start: time, end: time + elapsed });
      time += elapsed;
      while (runs[0]?.end <= time - window) runs.shift();
    },
    recent(seconds) {
      const cutoff = time - Math.min(window, seconds);
      return runs.filter(run => run.end > cutoff).map(({ start, end, forward, strafe }) => ({
        forward, strafe, duration: end - Math.max(start, cutoff),
      }));
    },
  };
}

export function createKeyboardGesture(name, input, yaw, sign, repetitions, walkSpeed, settings, random) {
  const speed = walkSpeed * sampleRange(settings.speed, random);
  const steps = [];
  if (name === 'copying') {
    if (!input.some(({ forward, strafe }) => forward || strafe)) return null;
    steps.push({ forward: 0, strafe: 0, duration: sampleRange(settings.reactionDelay, random) });
    for (const step of input) {
      steps.push({ ...step, duration: step.duration * sampleRange(settings.holdScale, random) });
    }
    yaw += sampleRange([-settings.headingOffset, settings.headingOffset], random);
  } else {
    if (name === 'wasd-spam') yaw += sampleRange([-settings.headingOffset, settings.headingOffset], random);
    const tapCount = repetitions * 2;
    const mistake = random() < settings.mistakeChance
      ? 1 + Math.min(tapCount - 2, Math.floor(random() * (tapCount - 1)))
      : -1;
    const repeatsDirection = mistake !== -1 && random() < 0.5;
    for (let index = 0; index < tapCount; index++) {
      const direction = index % 2 === 0 ? sign : -sign;
      const diagonal = name === 'wasd-spam' && index % 4 < 2;
      const repeated = index === mistake && repeatsDirection ? steps.at(-2) : null;
      steps.push({
        forward: repeated?.forward ?? (name === 'w-s-spam' || diagonal ? direction : 0),
        strafe: repeated?.strafe ?? (name === 'a-d-spam' || name === 'wasd-spam' ? direction : 0),
        duration: sampleRange(settings.tapDuration, random),
      });
      if (index < tapCount - 1) {
        const duration = sampleRange(settings.tapPause, random);
        const hesitation = index + 1 === mistake && !repeatsDirection ? sampleRange(settings.hesitation, random) : 0;
        steps.push({ forward: 0, strafe: 0, duration: duration + hesitation });
      }
    }
  }
  return { speed, yaw, steps };
}
