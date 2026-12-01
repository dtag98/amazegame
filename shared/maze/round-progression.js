export const progressionSettings = Object.freeze({
  grace: 60,
  catchUp: [[0, 0], [12, 3], [24, 6], [36, 8]],
  bloodlust: [
    { at: 0, bonus: 0, patience: 1, escapeDelay: 3 },
    { at: 25, bonus: 1.5, patience: 0.8, escapeDelay: 4.5 },
    { at: 55, bonus: 3.5, patience: 0.55, escapeDelay: 6 },
    { at: 90, bonus: 7, patience: 0, escapeDelay: Infinity },
  ],
  stage: [
    { multiplier: 1, stepRange: 1, stepGain: 1 },
    { multiplier: 1.1, stepRange: 1.5, stepGain: 1 },
    { multiplier: 1.2, stepRange: 2, stepGain: 1 },
    { multiplier: 1.3, stepRange: 4, stepGain: 1.5 },
  ],
  encounter: { isolated: [6, 11], group: [16, 25], groupRange: 8, groupHold: 2, graceRevealDelay: 2,
    cautiousFallback: 12, recovery: 1.5 },
  targeting: { improvement: 4, ratio: 0.6, chaseLost: 2, chaseOpportunity: 2 },
  music: { entry: 12, exit: 16 },
});

export function catchUpBonus(seconds) {
  const points = progressionSettings.catchUp;
  const next = points.findIndex(([time]) => time > seconds);
  if (next < 0) return points.at(-1)[1];
  if (next === 0) return 0;
  const [start, low] = points[next - 1];
  const [end, high] = points[next];
  return low + (high - low) * (seconds - start) / (end - start);
}

export function lmsBonus(seconds) {
  const extra = Math.max(0, seconds - 60);
  return Math.min(seconds, 60) * 0.1 + 3 * extra / (extra + 30);
}

export function createRoundProgression(startCount, startedAt, grace = progressionSettings.grace) {
  const graceEnds = startedAt + grace * 1000;
  let lastKill = graceEnds;
  let lmsStart;
  let winner;
  return {
    captured(now) { lastKill = Math.max(graceEnds, now); },
    update(now, living) {
      const graceRemaining = Math.max(0, graceEnds - now) / 1000;
      if (!winner && living.length === 1 && (startCount > 1 || !graceRemaining)) {
        winner = { id: living[0].id, name: living[0].username };
      }
      if (living.length === 1 && !graceRemaining) lmsStart ??= now;
      const lms = lmsStart !== undefined;
      const secondsInLms = lms ? (now - lmsStart) / 1000 : 0;
      const bloodlust = lms ? 0 : Math.max(0, now - lastKill) / 1000;
      const tier = progressionSettings.bloodlust.findLastIndex(rule => bloodlust >= rule.at);
      const stage = lms ? 3 : Math.min(2, Math.floor(3 * (startCount - living.length) / startCount));
      return { now, graceRemaining, winner, lms, secondsInLms, bloodlust, tier,
        aggression: progressionSettings.bloodlust[tier], ...progressionSettings.stage[stage] };
    },
  };
}

export function aggressiveSpeed(base, phase, state, secondsApproaching) {
  if (!phase) return { speed: base, bonus: 0, kind: 'none' };
  let bonus = 0;
  let kind = 'none';
  if (phase.lms && state === 'chasing') {
    bonus = lmsBonus(phase.secondsInLms);
    kind = 'LMS';
  } else if (state === 'chasing' || (state === 'approaching' && phase.tier === 3)) {
    bonus = phase.aggression.bonus;
    if (bonus) kind = 'Bloodlust';
  } else if (state === 'approaching') {
    bonus = catchUpBonus(secondsApproaching);
    kind = 'catch-up';
  }
  return { speed: (base + bonus) * phase.multiplier, bonus, kind };
}
