export const stepModes = Object.freeze({ idle: 0, walk: 1, fast: 2 });
export const mimicFootstepRange = 11;

export function footstepCadence(mode, mimic = false, speed) {
  if (mode !== stepModes.idle && Number.isFinite(speed)) {
    if (speed <= 3.5) return Math.max(0, speed * 2.2 / 3.5);
    return Math.min(6, 2.2 + (speed - 3.5) * (mimic ? 0.4 : 0.29));
  }
  if (mode === stepModes.walk) return 2.2;
  if (mode === stepModes.fast) return mimic ? 3.1 : 3.5;
  return 0;
}

export function footstepGain(distance, peak, range = mimicFootstepRange) {
  const level = 1 + (peak - 1) * Math.max(0, Math.min(1, (distance - 2) / 4));
  const linearAttenuation = 1 - Math.max(0, (distance - 1) / (range - 1));
  return Math.min(level, 1 / Math.max(0.01, linearAttenuation));
}
