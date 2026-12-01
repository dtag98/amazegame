export const voiceSampleRate = 12000;
export const voiceClipBytes = voiceSampleRate * 3;
export const voiceChunkBytes = 4000;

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
