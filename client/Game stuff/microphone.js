export const voiceDetection = Object.freeze({
  threshold: 0.025,
  onset: 0.06,
  quiet: 0.18,
  cooldown: 1.2,
});

export function createVoiceDetector(settings = voiceDetection) {
  let loudFor = 0;
  let quietFor = 0;
  let cooldown = 0;
  let armed = true;

  function release() {
    loudFor = quietFor = 0;
    armed = true;
  }

  return {
    release,
    update(elapsed, listening, volume) {
      cooldown = Math.max(0, cooldown - elapsed);
      if (!listening) {
        release();
        return false;
      }
      if (volume < settings.threshold) {
        loudFor = 0;
        quietFor += elapsed;
        if (quietFor >= settings.quiet) armed = true;
        return false;
      }
      quietFor = 0;
      loudFor += elapsed;
      if (!armed || loudFor < settings.onset) return false;
      armed = false;
      if (cooldown > 1e-7) return false;
      cooldown = settings.cooldown;
      return true;
    },
  };
}

export function createMicrophone(onStatus) {
  const detector = createVoiceDetector();
  let audio = null;
  let listening = false;
  let status = 'off';

  function report(next) {
    if (next === status) return;
    status = next;
    onStatus(status);
  }

  function disable(next = 'off') {
    const current = audio;
    audio = null;
    listening = false;
    detector.release();
    current?.stream?.getTracks().forEach(track => track.stop());
    if (current && current.context.state !== 'closed') {
      void current.context.close().catch(() => {});
    }
    report(next);
  }

  return {
    get listening() { return listening; },
    get active() { return Boolean(audio); },
    get stream() { return audio?.stream; },
    get context() { return audio?.context; },
    async enable() {
      if (audio) return;
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext) {
        report('unavailable');
        return;
      }
      let current;
      try {
        const context = new AudioContext();
        current = { context };
        audio = current;
        report('requesting');
        void context.resume().catch(() => {});
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (audio !== current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        current.stream = stream;
        current.track = stream.getAudioTracks()[0];
        if (!current.track || current.track.readyState === 'ended') {
          disable('unavailable');
          return;
        }
        current.track.enabled = false;
        current.track.addEventListener('ended', () => {
          if (audio === current) disable('unavailable');
        }, { once: true });
        current.analyser = context.createAnalyser();
        current.analyser.fftSize = 1024;
        current.samples = new Float32Array(current.analyser.fftSize);
        context.createMediaStreamSource(stream).connect(current.analyser);
        report('ready');
      } catch (error) {
        if (audio === current || !current) {
          disable(error.name === 'NotAllowedError' ? 'denied' : 'unavailable');
        }
      }
    },
    disable,
    listen(held) {
      const track = audio?.track;
      listening = Boolean(held && track?.readyState === 'live');
      if (track) track.enabled = listening;
      if (!listening) detector.release();
      else if (audio.context.state === 'suspended') void audio.context.resume().catch(() => {});
    },
    update(elapsed) {
      let volume = 0;
      if (listening && audio.context.state === 'running') {
        audio.analyser.getFloatTimeDomainData(audio.samples);
        let power = 0;
        for (const sample of audio.samples) power += sample * sample;
        volume = Math.sqrt(power / audio.samples.length);
      }
      const detected = detector.update(elapsed, listening, volume);
      return { loud: listening && volume >= voiceDetection.threshold, detected };
    },
  };
}
