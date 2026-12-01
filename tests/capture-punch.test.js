import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCapturePunch } from '../client/src/capture-punch.js';

const url = '/audio/capture-punch.wav';
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { state = 'running', decode, owned = false } = {}) {
  const requests = [];
  const sources = [];
  const gains = [];
  const buffer = { duration: 0.967 };
  const bytes = new ArrayBuffer(1);
  const context = {
    state,
    currentTime: 3,
    destination: {},
    resumeCalls: 0,
    closeCalls: 0,
    async resume() {
      this.resumeCalls++;
      this.state = 'running';
    },
    async close() {
      this.closeCalls++;
      this.state = 'closed';
    },
    async decodeAudioData(data) {
      assert.equal(data, bytes);
      return decode ? decode() : buffer;
    },
    createBufferSource() {
      const source = {
        connect(gain) { this.output = gain; },
        disconnect() { this.disconnected = true; },
        start(...timing) { this.timing = timing; },
        stop() { this.stopped = true; },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      const events = [];
      const gain = {
        events,
        connect(destination) { this.destination = destination; },
        disconnect() { this.disconnected = true; },
        gain: {
          setValueAtTime: (...values) => events.push(['set', ...values]),
          linearRampToValueAtTime: (...values) => events.push(['ramp', ...values]),
        },
      };
      gains.push(gain);
      return gain;
    },
  };

  t.mock.method(globalThis, 'fetch', async (address, { signal }) => {
    requests.push({ address, signal });
    return { ok: true, async arrayBuffer() { return bytes; } };
  });
  if (owned) {
    globalThis.AudioContext = function AudioContext() { return context; };
    t.after(() => { delete globalThis.AudioContext; });
  }
  const punch = createCapturePunch({ url, audioContext: owned ? undefined : context });
  t.after(() => punch.dispose());
  return { punch, context, requests, sources, gains, buffer };
}

test('the preloaded punch starts once on the audio clock at the trimmed onset', async t => {
  const { punch, context, requests, sources, gains, buffer } = fixture(t);
  assert.deepEqual(requests.map(({ address }) => address), [url]);
  await punch.unlock();
  assert.equal(punch.play(), true);
  assert.equal(punch.play(), false);

  const [source] = sources;
  const [gain] = gains;
  assert.equal(source.buffer, buffer);
  assert.deepEqual(source.timing, [3, 0.178]);
  assert.equal(source.output, gain);
  assert.equal(gain.destination, context.destination);
  assert.deepEqual(gain.events, [['set', 0, 3], ['ramp', 0.65, 3.006]]);
  source.onended();
  assert.ok(source.disconnected && gain.disconnected);
  assert.equal(source.stopped, undefined);

  assert.equal(punch.play(), true);
  punch.stop();
  assert.equal(sources[1].stopped, true);
  assert.equal(gains[1].disconnected, true);
  punch.dispose();
  assert.equal(context.closeCalls, 0);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(punch.play(), false);
});

test('an unready punch never plays late and disposal closes only an owned context', async t => {
  const pending = Promise.withResolvers();
  const { punch, context, requests, sources, buffer } = fixture(t, {
    owned: true, state: 'suspended', decode: () => pending.promise,
  });
  assert.equal(requests.length, 1);
  const unlock = punch.unlock();
  assert.equal(context.resumeCalls, 1);
  assert.equal(punch.play(), false);
  pending.resolve(buffer);
  await unlock;
  await flush();
  assert.deepEqual(sources, []);

  assert.equal(punch.play(), true);
  punch.dispose();
  assert.equal(sources[0].stopped, true);
  assert.equal(context.closeCalls, 1);
});
