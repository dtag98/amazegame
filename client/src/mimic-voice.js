import { createMicrophone } from '../Game stuff/microphone.js';
import { createVoiceClips, createVoicePlayback, voiceClipSettings } from '../Game stuff/voice-clips.js';
import { createVoiceReceiver, liveFrameSeconds, sendVoiceClip, voiceClipBytes, voiceSampleRate } from '../../shared/maze/voice-wire.js';
import { createLivePlayback, startLiveCapture } from './live-voice.js';

const micNotice = 'Nearby players can hear you live, and the mimic may replay your voice.';
const spectatorNotice = 'Only spectators can hear you live.';

export function createMultiplayerVoice(room, button, status, audioContext, indicator) {
  const receiver = createVoiceReceiver();
  let context;
  let playback;
  let pose;
  let attempt = 0;
  let clipGeneration = 0;
  let spectator = false;
  let capturePaused = false;
  let frameCutoff = 0;
  let enabled = false;
  let inControl = false;
  let listening = false;
  let recording = false;
  let disposed = false;
  let stopLiveCapture;
  let liveUnavailable = false;
  let sendSpeechUntil = 0;
  const livePlayback = createLivePlayback(room, () => context);
  const spectatorPlayback = createLivePlayback(room, () => context, true);
  const notice = () => spectator ? spectatorNotice : micNotice;

  function showSignal(signal) {
    if (!indicator || indicator.dataset.signal === signal) return;
    indicator.dataset.signal = signal;
    indicator.textContent = { muted: 'Mic muted', quiet: 'Mic quiet', sound: 'Mic picking up sound' }[signal];
  }

  const mic = createMicrophone(state => {
    button.textContent = state === 'ready' ? 'Turn mic off' : 'Turn mic on';
    button.setAttribute('aria-pressed', String(state === 'ready'));
    button.disabled = capturePaused || state === 'requesting';
    status.textContent = {
      off: notice(),
      requesting: 'Waiting for microphone permission…',
      ready: notice(),
      denied: 'Microphone permission was denied. You can still play.',
      unavailable: 'Microphone unavailable. You can still play.',
    }[state];
    if (state === 'unavailable' && enabled) turnOff(false);
  });

  const clips = createVoiceClips({
    async onClip(blob) {
      const generation = clipGeneration;
      const captureContext = mic.context;
      if (!enabled || spectator || capturePaused || !captureContext) return;
      try {
        const audio = await captureContext.decodeAudioData(await blob.arrayBuffer());
        if (!enabled || spectator || capturePaused || generation !== clipGeneration) return;
        const samples = audio.getChannelData(0);
        const step = audio.sampleRate / voiceSampleRate;
        const bytes = new Uint8Array(Math.min(voiceClipBytes, Math.floor(samples.length / step)));
        for (let index = 0; index < bytes.length; index++) {
          const start = Math.floor(index * step);
          const end = Math.floor((index + 1) * step);
          let sum = 0;
          for (let source = start; source < end; source++) sum += samples[source];
          bytes[index] = Math.round(128 + 127 * Math.max(-1, Math.min(1, sum / (end - start))));
        }
        sendVoiceClip(bytes, chunk => room.sendBytes('voice:clip', chunk));
      } catch {
        // Speech detection can continue if recording or decoding is unavailable.
      }
    },
  });

  async function unlock() {
    if (disposed || !globalThis.AudioContext) return false;
    try {
      context ??= audioContext ?? new AudioContext();
      if (context.state === 'suspended') await context.resume();
      return context.state === 'running';
    } catch {
      return false;
    }
  }

  function turnOff(releaseDevice = true) {
    attempt++;
    clipGeneration++;
    const wasEnabled = enabled;
    enabled = false;
    recording = false;
    clips.clear();
    stopLiveCapture?.();
    stopLiveCapture = undefined;
    liveUnavailable = false;
    sendSpeechUntil = 0;
    listening = false;
    showSignal('muted');
    if (releaseDevice) mic.disable();
    if (wasEnabled) room.send('voice:mic', false);
  }

  async function toggle() {
    if (disposed || capturePaused) return;
    unlock();
    if (mic.active) {
      turnOff();
      return;
    }
    const generation = ++attempt;
    await mic.enable();
    if (generation !== attempt || !mic.stream) return;
    enabled = true;
    room.send('voice:mic', true);
    setPlaying(inControl);
    const input = mic.context;
    let stop;
    try {
      stop = await startLiveCapture(input, mic.stream, (samples, time) => {
        if (generation !== attempt || capturePaused || !listening || time < frameCutoff ||
            performance.now() > sendSpeechUntil) return;
        if ((room.connection?.transport?.ws?.bufferedAmount ?? 0) > 4096) return;
        room.sendBytes(spectator ? 'voice:dead' : 'voice:live', samples);
      });
    } catch {
      // Keep mimic hearing and recording available if the live worklet fails.
    }
    if (mic.context !== input) {
      stop?.();
      return;
    }
    stopLiveCapture = stop;
    liveUnavailable = !stop;
    setPlaying(inControl);
  }

  function stopPlayback() {
    playback?.stop();
    playback = undefined;
  }

  function pauseRecording() {
    clipGeneration++;
    sendSpeechUntil = 0;
    recording = false;
    clips.pause();
  }

  function setPlaying(playing) {
    inControl = playing;
    const focused = !globalThis.document?.hidden && (globalThis.document?.hasFocus?.() ?? true);
    const next = enabled && !capturePaused && (spectator ? focused : playing);
    if (enabled) {
      const playingNotice = liveUnavailable
        ? (spectator ? 'Spectator voice unavailable.' : 'Live voice unavailable. The mimic can still hear your mic.')
        : notice();
      const pausedNotice = spectator ? 'Mic paused while the game is unfocused.' : 'Mic paused until you enter the maze.';
      const message = next ? playingNotice : capturePaused ? 'Mic paused.' : pausedNotice;
      if (status.textContent !== message) status.textContent = message;
    }
    if (next === listening) return;
    listening = next;
    mic.listen(next);
    showSignal(listening ? 'quiet' : 'muted');
    if (!next) pauseRecording();
  }

  const removePlayback = room.onMessage('voice:play', chunk => {
    if (capturePaused) return;
    const bytes = receiver.receive(chunk);
    if (!bytes || !pose || context?.state !== 'running' || document.hidden) return;
    stopPlayback();
    const audio = context.createBuffer(1, bytes.length, voiceSampleRate);
    const samples = audio.getChannelData(0);
    for (let index = 0; index < bytes.length; index++) samples[index] = (bytes[index] - 128) / 128;
    playback = createVoicePlayback(context, audio, voiceClipSettings.maximumSeconds, true);
    playback.move(pose);
    playback.start(stopPlayback);
  });

  button.addEventListener('click', toggle);
  button.textContent = 'Turn mic on';
  button.disabled = false;
  button.setAttribute('aria-pressed', 'false');
  status.textContent = micNotice;

  function setPlaybackPose(nextPose, listenerPose, lookupSpeaker) {
    if (capturePaused) return;
    livePlayback.update(listenerPose, lookupSpeaker);
    pose = nextPose;
    if (!pose || document.hidden) stopPlayback();
    else playback?.move(pose);
  }

  function resetPlayback() {
    pose = undefined;
    receiver.clear();
    stopPlayback();
    livePlayback.update(undefined);
  }

  return {
    unlock,
    setSpectating(value) {
      if (spectator === value) return;
      spectator = value;
      clipGeneration++;
      frameCutoff = (mic.context?.currentTime ?? 0) + liveFrameSeconds;
      recording = false;
      clips.clear();
      sendSpeechUntil = 0;
      spectatorPlayback.update(value && !capturePaused);
      setPlaying(false);
      if (!mic.active && !enabled) status.textContent = notice();
    },
    setCapturePaused(value) {
      if (disposed || capturePaused === value) return;
      capturePaused = value;
      button.disabled = value || (mic.active && !mic.stream);
      frameCutoff = (mic.context?.currentTime ?? 0) + liveFrameSeconds;
      spectatorPlayback.update(spectator && !value);
      if (value) {
        resetPlayback();
        if (!listening) pauseRecording();
      }
      setPlaying(inControl);
    },
    setPlaybackPose,
    resetPlayback,
    toggle,
    turnOff,
    get count() { return clips.count; },
    playLatest: () => capturePaused ? Promise.resolve('cancelled') : clips.playLatest(context),
    setPlaying,
    update(elapsed, playing, nextPose, listenerPose, lookupSpeaker) {
      setPlaying(playing);
      if (capturePaused) return;
      setPlaybackPose(nextPose, listenerPose, lookupSpeaker);
      spectatorPlayback.update(spectator);
      const { detected, loud } = mic.update(elapsed);
      showSignal(listening ? loud ? 'sound' : 'quiet' : 'muted');
      if (loud) sendSpeechUntil = performance.now() + 180;
      if (spectator) return;
      if (detected) {
        room.send('voice:onset');
        if (!recording) {
          recording = true;
          clips.begin(mic.stream);
        }
      }
      clips.sample(elapsed, loud);
      if (!loud && recording) {
        recording = false;
        clips.finish();
      }
    },
    dispose() {
      disposed = true;
      turnOff();
      removePlayback();
      livePlayback.dispose();
      spectatorPlayback.dispose();
      receiver.clear();
      stopPlayback();
      if (!audioContext && context && context.state !== 'closed') void context.close().catch(() => {});
      button.removeEventListener('click', toggle);
    },
  };
}
