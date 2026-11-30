export const sprintSettings = Object.freeze({
  walkSpeed: 3.5,
  sprintSpeed: 8.0,
  sprintDuration: 4,
  recoveryDuration: 10,
  recoveryDelay: 1.5,
});

export function createSprint(settings = sprintSettings) {
  const { walkSpeed, sprintSpeed, sprintDuration, recoveryDuration, recoveryDelay } = settings;
  let remaining = sprintDuration;
  let recoveryWait = 0;
  let exhausted = false;

  return {
    get fraction() {
      return remaining / sprintDuration;
    },

    // Return whether sprint movement actually occurred.
    update(elapsed, sprintHeld, move) {
      const sprintTime = move && sprintHeld && !exhausted ? Math.min(elapsed, remaining) : 0;
      let recoveryTime = elapsed;
      const sprinted = sprintTime > 0 && move(sprintSpeed * sprintTime);
      if (sprinted) {
        remaining -= sprintTime;
        recoveryWait = recoveryDelay;
        recoveryTime -= sprintTime;
        if (remaining <= 1e-9) {
          remaining = 0;
          exhausted = true;
        }
        if (recoveryTime > 0) move(walkSpeed * recoveryTime);
      } else if (sprintTime === 0 && elapsed > 0) {
        move?.(walkSpeed * elapsed);
      }

      const regenerationTime = Math.max(0, recoveryTime - recoveryWait);
      recoveryWait = Math.max(0, recoveryWait - recoveryTime);
      remaining = Math.min(sprintDuration, remaining + regenerationTime * sprintDuration / recoveryDuration);
      if (!sprintHeld && remaining > 0) exhausted = false;
      return Boolean(sprinted);
    },
  };
}
