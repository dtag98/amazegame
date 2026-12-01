import { voiceDetection } from './microphone.js';
import { createVoiceReplay, voiceReplaySettings } from '../../shared/maze/voice-replay.js';

export const voiceClipSettings = Object.freeze({
  maximumSeconds: 3,
  limit: 4,
  range: 7,
  spatialRange: 11,
  ...voiceReplaySettings,
});

const acoustics = Object.freeze({
  clearCutoff: 18000,
  distantCutoff: 3200,
  wallCutoff: 1300,
  wallGain: 0.4,
  farEarReduction: 0.35,
  smoothingTime: 0.033, // About 95% of the change in 100 ms.
});

function scheduleStop(stop, milliseconds) {
  const timer = setTimeout(stop, milliseconds);
  return () => clearTimeout(timer);
}

function setPosition(node, x, z) {
  if (node.positionX && node.positionZ) {
    node.positionX.value = x;
    node.positionZ.value = z;
  } else {
    node.setPosition(x, 0, z);
  }
}

function setListenerDirection(listener, yaw, pitch) {
  const x = -Math.sin(yaw) * Math.cos(pitch);
  const y = Math.sin(pitch);
  const z = -Math.cos(yaw) * Math.cos(pitch);
  if (listener.forwardX && listener.forwardY && listener.forwardZ) {
    listener.forwardX.value = x;
    listener.forwardY.value = y;
    listener.forwardZ.value = z;
  } else {
    listener.setOrientation(x, y, z, 0, 1, 0);
  }
}

export function createSpatialOutput(context) {
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass';
  const wall = context.createGain();
  const panner = context.createPanner();
  panner.channelCount = 1;
  panner.channelCountMode = 'explicit';
  panner.channelInterpretation = 'speakers';
  try {
    panner.panningModel = 'HRTF';
  } catch {
    panner.panningModel = 'equalpower';
  }
  panner.distanceModel = 'linear';
  panner.refDistance = 1;
  panner.maxDistance = voiceClipSettings.spatialRange;

  const splitter = context.createChannelSplitter(2);
  const left = context.createGain();
  const right = context.createGain();
  const merger = context.createChannelMerger(2);
  filter.connect(wall).connect(panner).connect(splitter);
  splitter.connect(left, 0);
  splitter.connect(right, 1);
  left.connect(merger, 0, 0);
  right.connect(merger, 0, 1);
  merger.connect(context.destination);
  const targets = new Map();

  function setTarget(param, value, smooth) {
    if (targets.get(param) === value) return;
    targets.set(param, value);
    if (smooth) param.setTargetAtTime(value, context.currentTime, acoustics.smoothingTime);
    else param.value = value;
  }

  return {
    input: filter,
    move({ player, enemy, yaw, pitch, occluded, range = voiceClipSettings.spatialRange }, smooth) {
      setPosition(context.listener, player.x, player.z);
      setListenerDirection(context.listener, yaw, pitch);
      setPosition(panner, enemy.x, enemy.z);
      panner.maxDistance = range;

      const dx = enemy.x - player.x;
      const dz = enemy.z - player.z;
      const distance = Math.hypot(dx, dz);
      const progress = Math.max(0, Math.min(1, (distance - panner.refDistance) /
        (panner.maxDistance - panner.refDistance)));
      const cutoff = acoustics.clearCutoff * (acoustics.distantCutoff / acoustics.clearCutoff) ** progress;
      setTarget(filter.frequency, occluded ? Math.min(cutoff, acoustics.wallCutoff) : cutoff, smooth);
      setTarget(wall.gain, occluded ? acoustics.wallGain : 1, smooth);
      const side = distance > 0 ? (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / distance : 0;
      setTarget(left.gain, 1 - Math.max(0, side) * acoustics.farEarReduction, smooth);
      setTarget(right.gain, 1 + Math.min(0, side) * acoustics.farEarReduction, smooth);
    },
    disconnect() {
      for (const node of [filter, wall, panner, splitter, left, right, merger]) node.disconnect();
    },
  };
}

async function loadPlayback(context, clip, maximumSeconds, spatial) {
  const buffer = await context.decodeAudioData(await clip.arrayBuffer());
  return createVoicePlayback(context, buffer, maximumSeconds, spatial);
}

export function createVoicePlayback(context, buffer, maximumSeconds, spatial) {
  const source = context.createBufferSource();
  const space = spatial ? createSpatialOutput(context) : null;
  const output = space?.input ?? context.createGain();
  source.buffer = buffer;
  if (!space) {
    output.gain.value = 0.8;
    output.connect(context.destination);
  }
  source.connect(output);
  let started = false;
  return {
    move(pose) {
      space?.move(pose, started);
    },
    start(onEnd) {
      source.onended = () => {
        started = false;
        onEnd();
      };
      source.start(0, 0, Math.min(maximumSeconds, buffer.duration));
      started = true;
    },
    stop() {
      source.onended = null;
      if (started) source.stop();
      source.disconnect();
      if (space) space.disconnect();
      else output.disconnect();
    },
  };
}

export function createVoiceClips({
  onClip,
  settings = voiceClipSettings,
  random = Math.random,
  makeRecorder = stream => new MediaRecorder(stream),
  load = loadPlayback,
  schedule = scheduleStop,
} = {}) {
  const clips = [];
  let generation = 0;
  let recording = null;
  let playback = null;
  let lastPlayed = null;
  const scheduleReplay = createVoiceReplay(settings, random);

  function stopPlayback() {
    const current = playback;
    playback = null;
    current?.node?.stop();
  }

  function finish() {
    const current = recording;
    if (!current) return;
    recording = null;
    current.cancelTimer();
    if (current.recorder.state !== 'inactive') current.recorder.stop();
  }

  function pause() {
    if (recording) recording.failed = true;
    finish();
    stopPlayback();
  }

  async function playClip(context, clip, pose, manual = false) {
    const current = { pose, manual, node: null };
    const spatial = pose !== null;
    playback = current;
    try {
      if (manual && context.state === 'suspended') await context.resume();
      if (playback !== current) return 'cancelled';
      const node = await load(context, clip, settings.maximumSeconds, spatial);
      if (playback !== current) {
        node.stop();
        return 'cancelled';
      }
      current.node = node;
      if (spatial) node.move(current.pose);
      node.start(() => {
        if (playback === current) stopPlayback();
      });
      if (!manual) lastPlayed = clips.includes(clip) ? clip : null;
      return 'played';
    } catch (error) {
      if (playback !== current) return 'cancelled';
      stopPlayback();
      console.warn(`Could not play ${spatial ? 'spatial' : 'fixed-volume'} voice clip.`, error);
      return 'failed';
    }
  }

  return {
    get count() { return clips.length; },
    get spatialPreview() { return Boolean(playback?.manual && playback.pose); },
    begin(stream) {
      stopPlayback();
      if (recording || !stream) return;
      try {
        const recorder = makeRecorder(stream);
        const startedIn = generation;
        const capture = { recorder, loudFor: 0, hasSound: false, failed: false };
        recorder.addEventListener('dataavailable', ({ data }) => {
          if (startedIn !== generation || !capture.hasSound || capture.failed || !data.size) return;
          clips.push(data);
          if (clips.length > settings.limit && clips.shift() === lastPlayed) lastPlayed = null;
          onClip?.(data);
        }, { once: true });
        recorder.addEventListener('error', () => {
          capture.failed = true;
          if (recording === capture) finish();
        }, { once: true });
        recorder.start();
        recording = capture;
        capture.cancelTimer = schedule(() => {
          if (recording === capture) finish();
        }, settings.maximumSeconds * 1000);
      } catch {
        // Hearing still works when the browser cannot record a clip.
      }
    },
    sample(elapsed, loud) {
      if (!recording || recording.hasSound) return;
      recording.loudFor = loud ? recording.loudFor + elapsed : 0;
      if (recording.loudFor >= voiceDetection.onset) recording.hasSound = true;
    },
    finish,
    pause,
    clear() {
      generation++;
      pause();
      clips.length = 0;
      lastPlayed = null;
      scheduleReplay.reset();
    },
    async playLatest(context, pose = null) {
      if (!clips.length) return 'empty';
      if (!context) return 'failed';
      stopPlayback();
      return playClip(context, clips.at(-1), pose, true);
    },
    update(elapsed, context, pose, allowAutomatic = Boolean(pose), disguised = Boolean(pose)) {
      if (!disguised || !clips.length) scheduleReplay.reset();
      if (playback?.manual && !playback.pose) return;
      if (!pose || !context || (!playback?.manual && context.state !== 'running')) {
        stopPlayback();
        return;
      }
      const shouldReplay = scheduleReplay.advance(elapsed, allowAutomatic && clips.length > 0 && !playback?.manual);
      if (playback) {
        playback.pose = pose;
        playback.node?.move(pose);
        return;
      }
      if (!shouldReplay) return;

      const options = clips.length > 1 ? clips.filter(clip => clip !== lastPlayed) : clips;
      const chosen = options[Math.floor(random() * options.length)];
      void playClip(context, chosen, pose);
    },
  };
}

