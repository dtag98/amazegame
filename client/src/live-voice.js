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
    if (context.currentTime - data.time <= 0.12) onFrame(data.samples);
  };
  source.connect(node);
  return () => {
    node.port.close();
    source.disconnect();
    node.disconnect();
  };
}

export function createLivePlayback(room, getContext) {
  const speakers = new Map();
  let pose;
  let getSpeakerPose;

  function remove(id, speaker) {
    for (const node of speaker.nodes) {
      node.onended = null;
      node.stop();
      node.disconnect();
    }
    speaker.output.disconnect();
    speakers.delete(id);
  }

  const unsubscribe = room.onMessage('voice:live', frame => {
    const voice = readLiveFrame(frame);
    const context = getContext();
    if (!voice || !pose || context?.state !== 'running' || document.hidden) return;
    const position = getSpeakerPose(voice.id);
    if (!position || Math.hypot(position.enemy.x - pose.player.x, position.enemy.z - pose.player.z) > voiceRange) return;

    const now = context.currentTime;
    let speaker = speakers.get(voice.id);
    if (!speaker) {
      speaker = { output: createSpatialOutput(context), nodes: new Set(), nextTime: 0 };
      speaker.output.move({ ...pose, ...position }, false);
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
      pose = nextPose;
      getSpeakerPose = lookup;
      for (const [id, speaker] of speakers) {
        const position = pose && lookup(id);
        if (!position || document.hidden || Math.hypot(position.enemy.x - pose.player.x, position.enemy.z - pose.player.z) > voiceRange
            || speaker.nextTime + 0.2 < getContext().currentTime) remove(id, speaker);
        else speaker.output.move({ ...pose, ...position }, true);
      }
    },
    dispose() {
      unsubscribe();
      for (const [id, speaker] of speakers) remove(id, speaker);
    },
  };
}
