import { createSpatialOutput, voiceClipSettings } from '../Game stuff/voice-clips.js';
import { footstepCadence, footstepGain } from '../../shared/maze/movement-audio.js';

// Leave about 7 ms before each strike for the 6 ms attack.
const impactOffsets = [1.677, 2.477, 4.198, 5.906, 7.665, 10.529, 13.453];
const impactDuration = 0.24;
const attack = 0.006;
const release = 0.035;

export function createMatchFootsteps({ url = '/audio/footsteps.wav', audioContext } = {}) {
  const actors = new Map();
  const loadingController = new AbortController();
  let context;
  let loading;
  let buffer;
  let offsets;
  let nextVariant = 0;
  let loadWarningGiven = false;
  let disposed = false;

  async function load() {
    try {
      const response = await fetch(url, { signal: loadingController.signal });
      if (disposed) return;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.arrayBuffer();
      if (disposed) return;
      const decoded = await context.decodeAudioData(data);
      if (disposed) return;
      const available = impactOffsets.filter(offset => offset + impactDuration <= decoded.duration);
      if (!available.length) throw new Error('The source is too short for a footstep impact.');
      buffer = decoded;
      offsets = available;
    } catch (error) {
      if (disposed || loadingController.signal.aborted || loadWarningGiven) return;
      loadWarningGiven = true;
      console.warn(`Could not load footstep audio ${url}.`, error);
    }
  }

  async function unlock() {
    if (disposed || !globalThis.AudioContext) return;
    try {
      context ??= audioContext ?? new AudioContext();
      const resumed = context.state === 'running' ? undefined : context.resume();
      if (!buffer) loading ??= load().finally(() => { loading = undefined; });
      await Promise.all([resumed, loading]);
    } catch {
      // Play continues if the browser cannot start audio.
    }
  }

  function clearImpact(actor, impact, stop) {
    actor.impacts.delete(impact);
    impact.source.onended = null;
    if (stop) impact.source.stop();
    impact.source.disconnect();
    impact.gain.disconnect();
  }

  function playImpact(actor, pose, level) {
    if (pose && !actor.spatial) {
      actor.spatial = createSpatialOutput(context);
      actor.spatial.move(pose, false);
    }
    const source = context.createBufferSource();
    const gain = context.createGain();
    gain.channelCount = 1;
    gain.channelCountMode = 'explicit';
    gain.channelInterpretation = 'speakers';
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(actor.spatial?.input ?? context.destination);

    const start = context.currentTime;
    const end = start + impactDuration;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + attack);
    gain.gain.setValueAtTime(level, end - release);
    gain.gain.linearRampToValueAtTime(0, end);

    const impact = { source, gain, start, releaseAt: end - release };
    actor.impacts.add(impact);
    source.onended = () => clearImpact(actor, impact, false);
    source.start(start, offsets[actor.variant], impactDuration);
    actor.variant = (actor.variant + 1) % offsets.length;
  }

  function releaseImpacts(actor) {
    const now = context.currentTime;
    for (const impact of actor.impacts) {
      if (now >= impact.releaseAt) continue;
      impact.releaseAt = now;
      const volume = impact.gain.gain;
      if (typeof volume.cancelAndHoldAtTime === 'function') {
        volume.cancelAndHoldAtTime(now);
      } else {
        volume.cancelScheduledValues(now);
        volume.setValueAtTime(Math.min(1, Math.max(0, (now - impact.start) / attack)), now);
      }
      const end = now + release;
      volume.linearRampToValueAtTime(0, end);
      impact.source.stop(end);
    }
  }

  function update(actorId, elapsed, mode, { pose, mimic = false, speed, peakGain = 1 } = {}) {
    if (!buffer || context.state !== 'running') return;
    let actor = actors.get(actorId);
    if (pose) actor?.spatial?.move(pose, true);
    const cadence = footstepCadence(mode, mimic, speed);
    if (!cadence) {
      if (actor?.phase !== undefined) {
        actor.phase = undefined;
        actor.beatIndex = -1;
        releaseImpacts(actor);
      }
      return;
    }
    if (!actor) {
      actor = { variant: nextVariant++ % offsets.length, impacts: new Set(), beatIndex: -1 };
      actors.set(actorId, actor);
    }
    const phase = actor.phase === undefined ? 1 : actor.phase + Math.max(0, elapsed) * cadence;
    actor.phase = phase % 1;
    const strike = phase >= 1;
    if (strike) {
      actor.beatIndex++;
      const distance = pose ? Math.hypot(pose.enemy.x - pose.player.x, pose.enemy.z - pose.player.z) : 0;
      if (!pose || distance < (pose.range ?? voiceClipSettings.spatialRange)) {
        playImpact(actor, pose, footstepGain(distance, peakGain, pose?.range));
      }
    }
    return { index: actor.beatIndex, phase: actor.phase, strike };
  }

  function remove(actorId) {
    const actor = actors.get(actorId);
    if (!actor) return;
    actors.delete(actorId);
    for (const impact of actor.impacts) clearImpact(actor, impact, true);
    actor.spatial?.disconnect();
  }

  function reset() {
    for (const actorId of actors.keys()) remove(actorId);
  }

  return {
    unlock,
    update,
    remove,
    reset,
    dispose() {
      if (disposed) return;
      disposed = true;
      loadingController.abort();
      reset();
      buffer = undefined;
      if (!audioContext && context && context.state !== 'closed') void context.close().catch(() => {});
    },
  };
}
