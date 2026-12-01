import { createSpatialOutput } from '../Game stuff/voice-clips.js';
import { liveFrameBytes, liveFrameSeconds, readLiveFrame, voiceRange, voiceSampleRate } from '../../shared/maze/voice-wire.js';

export async function startLiveCapture(context, stream, onFrame) {
  if (!context.audioWorklet || !globalThis.AudioWorkletNode) return;
  await context.audioWorklet.addModule(new URL('live-voice-worklet.js', document.baseURI));
  if (context.state === 'closed') return;
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, 'live-voice-capture', {
    channelCount: 1,
    channelCountMode: 'explicit',
    numberOfOutputs: 0,
    processorOptions: { rate: voiceSampleRate, size: liveFrameBytes },
  });
  node.port.onmessage = ({ data }) => {
    if (context.currentTime - data.time <= 0.12) onFrame(data.samples, data.time);
  };
  source.connect(node);
  return () => {
    node.port.close();
    source.disconnect();
    node.disconnect();
  };
}

export function createLivePlayback(room, getContext, spectator = false) {
  const speakers = new Map();
  let pose;
  let getSpeakerPose;
  let enabled = false;

  function remove(id, speaker) {
    for (const node of speaker.nodes) {
      node.onended = null;
      node.stop();
      node.disconnect();
    }
    speaker.output.disconnect();
    speakers.delete(id);
  }

  const unsubscribe = room.onMessage(spectator ? 'voice:dead' : 'voice:live', frame => {
    const voice = readLiveFrame(frame);
    const context = getContext();
    if (!voice || !enabled || context?.state !== 'running' || document.hidden) return;
    const position = spectator ? null : getSpeakerPose(voice.id);
    if (!spectator && (!position || Math.hypot(position.enemy.x - pose.player.x, position.enemy.z - pose.player.z) > voiceRange)) return;

    const now = context.currentTime;
    let speaker = speakers.get(voice.id);
    if (!speaker) {
      let output;
      if (spectator) {
        const gain = context.createGain();
        gain.gain.value = 0.8;
        gain.connect(context.destination);
        output = { input: gain, disconnect: () => gain.disconnect() };
      } else {
        output = createSpatialOutput(context);
        output.move({ ...pose, ...position }, false);
      }
      speaker = { output, nodes: new Set(), nextTime: 0 };
      speakers.set(voice.id, speaker);
    }
    if (speaker.nextTime > now + 0.12) return;
    const buffer = context.createBuffer(1, liveFrameBytes, voiceSampleRate);
    const samples = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index++) samples[index] = (voice.samples[index] - 128) / 128;
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(speaker.output.input);
    speaker.nodes.add(node);
    node.onended = () => {
      speaker.nodes.delete(node);
      node.disconnect();
    };
    const start = speaker.nextTime > now ? speaker.nextTime : now + 0.04;
    node.start(start);
    speaker.nextTime = start + liveFrameSeconds;
  });

  return {
    update(nextPose, lookup) {
      enabled = Boolean(nextPose);
      pose = nextPose;
      getSpeakerPose = lookup;
      for (const [id, speaker] of speakers) {
        const position = !spectator && pose && lookup(id);
        if (!enabled || document.hidden || (!spectator && (!position ||
            Math.hypot(position.enemy.x - pose.player.x, position.enemy.z - pose.player.z) > voiceRange))
            || speaker.nextTime + 0.2 < getContext().currentTime) remove(id, speaker);
        else if (!spectator) speaker.output.move({ ...pose, ...position }, true);
      }
    },
    dispose() {
      unsubscribe();
      for (const [id, speaker] of speakers) remove(id, speaker);
    },
  };
}
