import { createSpatialOutput } from '../Game stuff/voice-clips.js';

export function createShotgunAudio(context, url) {
  const loading = new AbortController();
  const voices = new Set();
  const decoded = context && fetch(url, { signal: loading.signal })
    .then(response => response.ok ? response.arrayBuffer() : undefined)
    .then(bytes => bytes && context.decodeAudioData(bytes))
    .catch(() => undefined);

  return {
    async play(pose) {
      const started = performance.now();
      const buffer = await decoded;
      if (!buffer || loading.signal.aborted || context.state !== 'running' ||
          performance.now() - started > 250) return;

      const source = context.createBufferSource();
      const gain = context.createGain();
      const spatial = pose && createSpatialOutput(context);
      const release = stop => {
        voices.delete(release);
        source.onended = null;
        if (stop) source.stop();
        source.disconnect();
        gain.disconnect();
        spatial?.disconnect();
      };
      source.buffer = buffer;
      gain.gain.value = pose ? 0.65 : 0.55;
      spatial?.move(pose, false);
      source.connect(gain).connect(spatial?.input ?? context.destination);
      source.onended = () => release(false);
      voices.add(release);
      source.start();
    },
    dispose() {
      loading.abort();
      for (const release of voices) release(true);
    },
  };
}
