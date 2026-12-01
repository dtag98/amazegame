export const voiceReplaySettings = Object.freeze({
  firstDelay: [1, 2],
  repeatDelay: [5, 8],
  chance: 0.75,
});

export function createVoiceReplay(settings = voiceReplaySettings, random = Math.random) {
  let remaining;
  let first = true;
  const sample = ([min, max]) => min + random() * (max - min);
  return {
    reset() {
      remaining = undefined;
      first = true;
    },
    advance(elapsed, eligible) {
      if (!eligible) return false;
      remaining ??= sample(settings.firstDelay);
      remaining -= elapsed;
      if (remaining > 0) return false;
      const play = first || random() < settings.chance;
      first = false;
      remaining = sample(settings.repeatDelay);
      return play;
    },
  };
}
