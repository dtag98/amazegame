// Skip the quiet lead-in. The main transient starts around 0.185 seconds.
const impactOffset = 0.178;
const attackSeconds = 0.006;
const volume = 0.65;

export function createCapturePunch({ url, audioContext }) {
  const loading = new AbortController();
  let context = audioContext;
  let decoding;
  let buffer;
  let playback;
  let disposed = false;

  const download = (async () => {
    const response = await fetch(url, { signal: loading.signal });
    if (response.ok) return response.arrayBuffer();
  })().catch(() => undefined);

  function preload() {
    decoding ??= (async () => {
      const bytes = await download;
      if (disposed || !bytes) return;
      const decoded = await context.decodeAudioData(bytes);
      if (!disposed && decoded.duration > impactOffset) buffer = decoded;
    })().catch(() => undefined);
    return decoding;
  }

  if (context) void preload();

  function clearPlayback(stopSource) {
    if (!playback) return;
    const { source, gain } = playback;
    playback = undefined;
    if (source) {
      source.onended = null;
      source.disconnect();
      if (stopSource) source.stop();
    }
    gain?.disconnect();
  }

  return {
    async unlock() {
      if (disposed) return;
      try {
        context ??= new AudioContext();
        const resume = context.state === 'suspended' ? context.resume() : undefined;
        await Promise.all([resume, preload()]);
      } catch {
        // The capture can play silently if audio is unavailable.
      }
    },
    play() {
      if (disposed || playback || !buffer || context.state !== 'running') return false;
      const impact = {};
      playback = impact;
      try {
        const source = impact.source = context.createBufferSource();
        const gain = impact.gain = context.createGain();
        const now = context.currentTime;
        source.buffer = buffer;
        source.connect(gain);
        gain.connect(context.destination);
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(volume, now + attackSeconds);
        source.onended = () => {
          if (playback === impact) clearPlayback(false);
        };
        source.start(now, impactOffset);
        return true;
      } catch {
        clearPlayback(false);
        return false;
      }
    },
    stop() {
      clearPlayback(true);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loading.abort();
      clearPlayback(true);
      buffer = undefined;
      if (!audioContext && context && context.state !== 'closed') void context.close().catch(() => {});
    },
  };
}
