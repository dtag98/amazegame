import { createMicrophone } from '../Game stuff/microphone.js';
import { createVoiceClips, createVoicePlayback, voiceClipSettings } from '../Game stuff/voice-clips.js';
import { createVoiceReceiver, sendVoiceClip, voiceClipBytes, voiceSampleRate } from '../../shared/maze/voice-wire.js';

export function createMultiplayerVoice(room, button, status) {
  const receiver = createVoiceReceiver();
  let context;
  let playback;
  let pose;
  let attempt = 0;
  let enabled = false;
  let inControl = false;
  let listening = false;
  let recording = false;
  let disposed = false;

  const mic = createMicrophone(state => {
    button.textContent = state === 'ready' ? 'Turn mic off' : 'Turn mic on';
    button.setAttribute('aria-pressed', String(state === 'ready'));
    button.disabled = state === 'requesting';
    status.textContent = {
      off: 'With your mic on, the mimic can replay short clips to nearby players.',
      requesting: 'Waiting for microphone permission…',
      ready: 'Mic on. The mimic can replay short clips to nearby players.',
      denied: 'Microphone permission was denied. You can still play.',
      unavailable: 'Microphone unavailable. You can still play.',
    }[state];
    if (state === 'unavailable' && enabled) turnOff(false);
  });

  const clips = createVoiceClips({
    async onClip(blob) {
      const generation = attempt;
      const captureContext = mic.context;
      if (!enabled || !captureContext) return;
      try {
        const audio = await captureContext.decodeAudioData(await blob.arrayBuffer());
        if (!enabled || generation !== attempt) return;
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

  function unlock() {
    if (disposed || !globalThis.AudioContext) return;
    try {
      context ??= new AudioContext();
      if (context.state === 'suspended') void context.resume().catch(() => {});
    } catch {
      // The maze remains playable without audio.
    }
  }

  function turnOff(releaseDevice = true) {
    attempt++;
    const wasEnabled = enabled;
    enabled = false;
    recording = false;
    clips.clear();
    listening = false;
    if (releaseDevice) mic.disable();
    if (wasEnabled) room.send('voice:mic', false);
  }

  async function toggle() {
    if (disposed) return;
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
  }

  function stopPlayback() {
    playback?.stop();
    playback = undefined;
  }

  function setPlaying(playing) {
    inControl = playing;
    const next = enabled && playing;
    if (enabled) {
      const message = next ? 'Mic on. The mimic can replay short clips to nearby players.'
        : 'Mic paused until you enter the maze.';
      if (status.textContent !== message) status.textContent = message;
    }
    if (next === listening) return;
    listening = next;
    mic.listen(next);
    if (!next) {
      attempt++;
      recording = false;
      clips.pause();
    }
  }

  const removePlayback = room.onMessage('voice:play', chunk => {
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
  status.textContent = 'With your mic on, the mimic can replay short clips to nearby players.';

  return {
    unlock,
    toggle,
    turnOff,
    get count() { return clips.count; },
    playLatest: () => clips.playLatest(context),
    setPlaying,
    update(elapsed, playing, nextPose) {
      setPlaying(playing);
      pose = nextPose;
      if (!pose || document.hidden) stopPlayback();
      else playback?.move(pose);
      const { detected, loud } = mic.update(elapsed);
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
      receiver.clear();
      stopPlayback();
      if (context && context.state !== 'closed') void context.close().catch(() => {});
      button.removeEventListener('click', toggle);
    },
  };
}
