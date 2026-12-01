export const voiceSampleRate = 12000;
export const voiceClipBytes = voiceSampleRate * 3;
export const voiceChunkBytes = 4000;
export const liveFrameSeconds = 0.04;
export const liveFrameBytes = voiceSampleRate * liveFrameSeconds;
export const voiceRange = 11;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function labelLiveFrame(id, samples) {
  const name = encoder.encode(id);
  const frame = new Uint8Array(1 + name.length + samples.length);
  frame[0] = name.length;
  frame.set(name, 1);
  frame.set(samples, 1 + name.length);
  return frame;
}

export function readLiveFrame(frame) {
  if (!(frame instanceof Uint8Array) || !frame[0] || frame.length !== 1 + frame[0] + liveFrameBytes) return;
  const offset = 1 + frame[0];
  return { id: decoder.decode(frame.subarray(1, offset)), samples: frame.subarray(offset) };
}

export function sendVoiceClip(bytes, send) {
  for (let offset = 0; offset < bytes.length; offset += voiceChunkBytes) {
    const end = Math.min(offset + voiceChunkBytes, bytes.length);
    const chunk = new Uint8Array(end - offset + 1);
    chunk[0] = (offset === 0 ? 1 : 0) | (end === bytes.length ? 2 : 0);
    chunk.set(bytes.subarray(offset, end), 1);
    send(chunk);
  }
}

export function createVoiceReceiver() {
  let buffer;
  let length = 0;

  function clear() {
    buffer = undefined;
    length = 0;
  }

  return {
    clear,
    receive(chunk, acceptStart = () => true) {
      if (!(chunk instanceof Uint8Array) || chunk.length < 2 || chunk.length > voiceChunkBytes + 1 || chunk[0] > 3) {
        clear();
        return;
      }
      const flags = chunk[0];
      if (flags & 1) {
        clear();
        if (!acceptStart()) return;
        buffer = new Uint8Array(voiceClipBytes);
      }
      if (!buffer || length + chunk.length - 1 > buffer.length) {
        clear();
        return;
      }
      buffer.set(chunk.subarray(1), length);
      length += chunk.length - 1;
      if (flags & 2) {
        const clip = buffer.slice(0, length);
        clear();
        return clip;
      }
    },
  };
}
