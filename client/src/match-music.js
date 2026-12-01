const fadeSeconds = 0.18;

export function prepareMusicLoop(buffer, { loopStart = 0, loopEnd, loopCrossfade = 0 } = {}) {
  const { sampleRate, length } = buffer;
  const start = Math.round(loopStart * sampleRate);
  const end = loopEnd === undefined ? length : Math.round(loopEnd * sampleRate);
  if (!Number.isFinite(loopStart) || !Number.isFinite(end) || !Number.isFinite(loopCrossfade) ||
      loopStart < 0 || loopCrossfade < 0 || start >= end || end > length) {
    throw new RangeError(`Invalid music loop for ${length / sampleRate} seconds of audio.`);
  }

  const overlap = Math.min(Math.round(loopCrossfade * sampleRate), start, end - start - 1);
  if (overlap > 0) {
    // The tail ends on the original sample immediately before the next loop entry.
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let index = 0; index < overlap; index++) {
        const mix = overlap === 1 ? 1 : (1 - Math.cos(Math.PI * index / (overlap - 1))) / 2;
        const tail = end - overlap + index;
        const preroll = start - overlap + index;
        samples[tail] += (samples[preroll] - samples[tail]) * mix;
      }
    }
  }
  return { buffer, loopStart: start / sampleRate, loopEnd: end / sampleRate };
}

export function createMatchMusic({ ambient, chase, volume = 0.2, audioContext }) {
  const tracks = { ambient, chase };
  const loaded = new Map();
  const loading = new AbortController();
  let desired = 'ambient';
  let transition = fadeSeconds;
  let context;
  let current;
  let pending;
  let paused = false;
  let disposed = false;

  function warn(cue, error) {
    if (!disposed) console.warn(`Could not play match music ${tracks[cue].url}.`, error);
  }

  function loadTrack(cue) {
    if (loaded.has(cue)) return loaded.get(cue);
    const track = tracks[cue];
    const load = (async () => {
      const response = await fetch(track.url, { signal: loading.signal });
      if (!response.ok) throw new Error(`Audio request failed with HTTP ${response.status}.`);
      const bytes = await response.arrayBuffer();
      if (disposed) return undefined;
      const buffer = await context.decodeAudioData(bytes);
      if (!disposed) return prepareMusicLoop(buffer, track);
    })().catch(error => {
      warn(cue, error);
      return undefined;
    });
    loaded.set(cue, load);
    return load;
  }

  function disconnect(source, gain) {
    if (source) {
      source.onended = null;
      source.disconnect();
    }
    gain?.disconnect();
  }

  function stopPlayback() {
    pending = undefined;
    if (!current) return;
    const { source, gain } = current;
    current = undefined;
    disconnect(source, gain);
    source.stop();
  }

  function start(cue, track) {
    let source;
    let gain;
    try {
      source = context.createBufferSource();
      gain = context.createGain();
      source.connect(gain);
      gain.connect(context.destination);
      source.buffer = track.buffer;
      source.loop = true;
      source.loopStart = track.loopStart;
      source.loopEnd = track.loopEnd;

      const startTime = context.currentTime;
      gain.gain.setValueAtTime(0, startTime);
      gain.gain.linearRampToValueAtTime(volume, startTime + fadeSeconds);
      const playback = { cue, source, gain, startTime, fading: false };
      source.onended = () => {
        if (current !== playback) return;
        current = undefined;
        disconnect(source, gain);
        update();
      };
      source.start(startTime, track.loopStart);
      current = playback;
    } catch (error) {
      disconnect(source, gain);
      warn(cue, error);
    }
  }

  function fadeOut(playback) {
    playback.fading = true;
    const now = context.currentTime;
    const end = now + transition;
    const gain = playback.gain.gain;
    const level = volume * Math.min(1, (now - playback.startTime) / fadeSeconds);
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(level, now);
    gain.linearRampToValueAtTime(0, end);
    // The ended event gates the next source on the audio clock, even in a throttled tab.
    playback.source.stop(end);
  }

  function update() {
    if (disposed || paused || context?.state !== 'running') return;
    if (current) {
      if (!current.fading && current.cue !== desired) fadeOut(current);
      return;
    }
    if (pending?.cue === desired) return;

    const request = { cue: desired };
    pending = request;
    void loadTrack(request.cue).then(track => {
      if (disposed || pending !== request) return;
      pending = undefined;
      if (desired !== request.cue) update();
      else if (track && context.state === 'running') start(request.cue, track);
    });
  }

  return {
    async unlock() {
      if (disposed || typeof globalThis.AudioContext !== 'function') return;
      // The caller invokes unlock from the Enter Maze gesture, before requesting pointer lock.
      try {
        if (!context) {
          context = audioContext ?? new AudioContext();
          context.onstatechange = update;
        }
        if (context.state !== 'running') await context.resume();
        if (disposed || context.state !== 'running') return;
        void loadTrack('ambient');
        void loadTrack('chase');
        update();
      } catch (error) {
        if (context?.state !== 'running') warn(desired, error);
      }
    },
    setChasing(chasing, immediate = false) {
      const cue = chasing ? 'chase' : 'ambient';
      if (cue === desired) return;
      desired = cue;
      transition = immediate && chasing ? 0.04 : fadeSeconds;
      update();
    },
    setPaused(value) {
      if (disposed || paused === value) return;
      paused = value;
      if (paused) stopPlayback();
      else update();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loading.abort();
      loaded.clear();
      stopPlayback();
      if (context) {
        context.onstatechange = null;
        if (!audioContext && context.state !== 'closed') void context.close().catch(() => {});
      }
    },
  };
}
