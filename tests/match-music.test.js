import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatchMusic, prepareMusicLoop } from '../client/src/match-music.js';

const ambient = { url: '/audio/quiet-loop.mp3', loopStart: 0.2, loopEnd: 11.8 };
const chase = { url: '/audio/pursuit-loop.mp3', loopStart: 0.3, loopEnd: 11.5 };
const flush = () => new Promise(resolve => setImmediate(resolve));
const decoded = url => ({ url, sampleRate: 100, length: 1200 });

test('loop boundaries snap to samples and blend the outgoing tail into the preroll', () => {
  const left = Float32Array.of(1, 2, 3, 4, 5, 6, 20, 20, 20, 9);
  const right = Float32Array.from(left, value => -value);
  const buffer = { sampleRate: 10, length: left.length, numberOfChannels: 2, getChannelData: channel => [left, right][channel] };
  const loop = prepareMusicLoop(buffer, { loopStart: 0.31, loopEnd: 0.91, loopCrossfade: 0.4 });
  assert.deepEqual(loop, { buffer, loopStart: 0.3, loopEnd: 0.9 });
  assert.deepEqual([...left], [1, 2, 3, 4, 5, 6, 20, 11, 3, 9]);
  assert.deepEqual([...right], [...left].map(value => -value));
});

test('a seam fit preserves the first loop sample and is optional', () => {
  const samples = Float32Array.of(1, 2, 3, 4, 5, 6, 7);
  const buffer = { sampleRate: 10, length: samples.length, numberOfChannels: 1, getChannelData: () => samples };
  assert.deepEqual(prepareMusicLoop(buffer), { buffer, loopStart: 0, loopEnd: 0.7 });
  assert.deepEqual([...samples], [1, 2, 3, 4, 5, 6, 7]);
  prepareMusicLoop(buffer, { loopStart: 0.4, loopEnd: 0.6, loopCrossfade: 2 });
  assert.deepEqual([...samples], [1, 2, 3, 4, 5, 4, 7]);
});

function fixture(t, options = {}) {
  const originalContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const requests = [];
  const warnings = [];
  const starts = [];
  const playing = new Set();
  let context;

  globalThis.AudioContext = class {
    state = 'suspended';
    currentTime = 0;
    resumeCalls = 0;
    closeCalls = 0;
    destination = {};

    constructor() { context = this; }

    async resume() {
      this.resumeCalls++;
      await options.resume?.(this.resumeCalls);
      this.state = 'running';
    }

    async close() {
      this.closeCalls++;
      this.state = 'closed';
    }

    createGain() {
      const events = [];
      return {
        events,
        connect() {},
        disconnect() { this.disconnected = true; },
        gain: {
          setValueAtTime: (value, time) => events.push(['set', value, time]),
          linearRampToValueAtTime: (value, time) => events.push(['ramp', value, time]),
          cancelScheduledValues: time => events.push(['cancel', time]),
        },
      };
    }

    createBufferSource() {
      return {
        connect(gain) { this.output = gain; },
        disconnect() { this.disconnected = true; },
        start(time, offset) {
          assert.equal(playing.size, 0, 'music sources must never overlap');
          this.started = { time, offset };
          starts.push(this);
          playing.add(this);
        },
        stop(time = context.currentTime) {
          this.endTime = time;
          if (time <= context.currentTime) playing.delete(this);
        },
      };
    }

    async decodeAudioData(url) {
      return options.decode ? options.decode(url) : decoded(url);
    }
  };

  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    requests.push({ url, signal });
    return options.fetch ? options.fetch(url) : { ok: true, async arrayBuffer() { return url; } };
  });
  t.mock.method(console, 'warn', (...details) => warnings.push(details));

  const music = createMatchMusic({ ambient, chase });
  t.after(() => {
    music.dispose();
    if (originalContext) Object.defineProperty(globalThis, 'AudioContext', originalContext);
    else delete globalThis.AudioContext;
  });
  return {
    music, requests, warnings, starts, playing,
    get context() { return context; },
    advance(time) {
      context.currentTime = time;
      for (const source of [...playing]) {
        if (source.endTime > time || source.endTime === undefined) continue;
        playing.delete(source);
        source.onended?.();
      }
    },
  };
}

test('unlock uses the latest cue and starts its configured loop only once', async t => {
  const audio = fixture(t);
  audio.music.setChasing(true);
  assert.equal(audio.context, undefined);
  assert.deepEqual(audio.requests, []);

  const unlocked = audio.music.unlock();
  assert.equal(audio.context.resumeCalls, 1);
  await unlocked;
  await flush();
  const [source] = audio.starts;
  assert.equal(source.buffer.url, chase.url);
  assert.deepEqual(audio.requests.map(request => request.url).sort(), [ambient.url, chase.url].sort());
  assert.equal(source.loop, true);
  assert.equal(source.loopStart, chase.loopStart);
  assert.equal(source.loopEnd, chase.loopEnd);
  assert.equal(source.started.offset, chase.loopStart);
  assert.deepEqual(source.output.events, [['set', 0, 0], ['ramp', 0.2, 0.18]]);
  audio.music.setChasing(true);
  await audio.music.unlock();
  await flush();
  assert.equal(audio.starts.length, 1);
  assert.equal(audio.requests.length, 2);
});

test('a switch fades out for 180 ms on the audio clock before starting the new loop', async t => {
  const audio = fixture(t);
  await audio.music.unlock();
  await flush();
  const [first] = audio.starts;
  audio.advance(0.09);
  audio.music.setChasing(true);
  assert.deepEqual(first.output.events.slice(-3), [['cancel', 0.09], ['set', 0.1, 0.09], ['ramp', 0, 0.27]]);
  assert.equal(first.endTime, 0.27);
  audio.advance(0.269);
  await flush();
  assert.deepEqual(audio.starts, [first]);

  audio.advance(0.27);
  await flush();
  assert.equal(first.disconnected, true);
  assert.equal(first.output.disconnected, true);
  const second = audio.starts[1];
  assert.equal(second.buffer.url, chase.url);
  assert.equal(second.started.time, 0.27);
  assert.deepEqual(second.output.events, [['set', 0, 0.27], ['ramp', 0.2, 0.45]]);
});

test('LMS starts the preloaded chase theme after a short transition', async t => {
  const audio = fixture(t);
  await audio.music.unlock();
  await flush();
  const [ambientSource] = audio.starts;
  audio.music.setChasing(true, true);
  assert.equal(ambientSource.endTime, 0.04);
  audio.advance(0.04);
  await flush();
  assert.equal(audio.starts[1].buffer.url, chase.url);
});

test('only the latest cue starts after changing direction during a fade', async t => {
  const audio = fixture(t);
  await audio.music.unlock();
  await flush();
  audio.music.setChasing(true);
  audio.advance(0.09);
  audio.music.setChasing(false);
  audio.advance(0.18);
  await flush();
  assert.deepEqual(audio.starts.map(source => source.buffer.url), [ambient.url, ambient.url]);
});

test('capture pause stops music immediately and resumes the newest decoded cue', async t => {
  const audio = fixture(t);
  await audio.music.unlock();
  await flush();
  const [first] = audio.starts;
  audio.advance(0.1);
  audio.music.setPaused(true);
  assert.equal(first.endTime, 0.1);
  assert.equal(first.disconnected, true);

  audio.music.setChasing(true);
  await flush();
  assert.equal(audio.playing.size, 0);
  audio.music.setPaused(false);
  await flush();
  assert.deepEqual(audio.starts.map(source => source.buffer.url), [ambient.url, chase.url]);
  assert.equal(audio.requests.length, 2);
});

test('decoding may finish during capture pause without starting audio', async t => {
  const pending = Promise.withResolvers();
  const audio = fixture(t, { decode: url => url === ambient.url ? pending.promise : decoded(url) });
  await audio.music.unlock();
  audio.music.setPaused(true);
  pending.resolve(decoded(ambient.url));
  await flush();
  assert.equal(audio.starts.length, 0);

  audio.music.setPaused(false);
  await flush();
  assert.deepEqual(audio.starts.map(source => source.buffer.url), [ambient.url]);
  assert.equal(audio.requests.length, 2);
});

test('a cue changed during an audio interruption takes effect when the context recovers', async t => {
  const audio = fixture(t);
  await audio.music.unlock();
  await flush();
  const [first] = audio.starts;
  audio.context.state = 'interrupted';
  audio.music.setChasing(true);
  assert.equal(first.endTime, undefined);

  audio.context.state = 'running';
  audio.context.onstatechange();
  assert.equal(first.endTime, 0.18);
  audio.advance(0.18);
  await flush();
  assert.equal(audio.starts[1].buffer.url, chase.url);
});

test('late decoding cannot start an obsolete cue and disposal stops audio immediately', async t => {
  const quiet = Promise.withResolvers();
  const audio = fixture(t, { decode: url => url === ambient.url ? quiet.promise : decoded(url) });
  await audio.music.unlock();
  audio.music.setChasing(true);
  await flush();
  assert.deepEqual(audio.starts.map(source => source.buffer.url), [chase.url]);

  quiet.resolve(decoded(ambient.url));
  await flush();
  assert.deepEqual(audio.starts.map(source => source.buffer.url), [chase.url]);
  audio.music.setChasing(false);
  audio.music.dispose();
  audio.advance(1);
  await flush();
  assert.equal(audio.playing.size, 0);
  assert.equal(audio.starts.length, 1);
  assert.equal(audio.context.closeCalls, 1);
  assert.ok(audio.requests.every(request => request.signal.aborted));
});

test('disposing before decode resolves prevents playback or a late warning', async t => {
  const decode = Promise.withResolvers();
  const audio = fixture(t, { decode: () => decode.promise });
  await audio.music.unlock();
  await flush();
  audio.music.dispose();
  decode.reject(new Error('Decoder closed'));
  await flush();
  assert.deepEqual(audio.starts, []);
  assert.deepEqual(audio.warnings, []);
});

test('a pending autoplay attempt allows a later gesture to resume playback', async t => {
  const first = Promise.withResolvers();
  const audio = fixture(t, { resume: count => count === 1 ? first.promise : undefined });
  const pending = audio.music.unlock();
  await audio.music.unlock();
  await flush();
  first.reject(new Error('Original attempt was denied'));
  await pending;
  assert.equal(audio.context.resumeCalls, 2);
  assert.equal(audio.starts.length, 1);
  assert.deepEqual(audio.warnings, []);
});

test('a rejected unlock can be retried and an unavailable file is named in the warning', async t => {
  const audio = fixture(t, {
    resume(count) { if (count === 1) throw new Error('Autoplay denied'); },
    fetch: url => url === chase.url ? { ok: false, status: 404 } : { ok: true, async arrayBuffer() { return url; } },
  });
  await audio.music.unlock();
  assert.deepEqual(audio.requests, []);
  assert.deepEqual(audio.starts, []);
  assert.ok(audio.warnings[0][0].includes(ambient.url));

  await audio.music.unlock();
  await flush();
  assert.equal(audio.starts[0].buffer.url, ambient.url);
  assert.ok(audio.warnings[1][0].includes(chase.url));
  audio.music.setChasing(true);
  audio.advance(0.18);
  await flush();
  assert.equal(audio.playing.size, 0);
  assert.equal(audio.starts.length, 1);
});
