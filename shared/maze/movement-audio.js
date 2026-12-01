export const stepModes = Object.freeze({ idle: 0, walk: 1, fast: 2 });

export function footstepCadence(mode, mimic = false) {
  if (mode === stepModes.walk) return 2.2;
  if (mode === stepModes.fast) return mimic ? 3.1 : 3.5;
  return 0;
}
