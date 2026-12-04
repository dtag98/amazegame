import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMultiplayerVoice } from '../client/src/mimic-voice.js';
import { labelLiveFrame, liveFrameBytes } from '../shared/maze/voice-wire.js';

function voiceFixture(t, getUserMedia) {
  let amplitude = 0;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia } } });
  t.after(() => {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
  });
  globalThis.AudioContext = class {
    state = 'running';
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData(samples) { samples.fill(amplitude); } }; }
    createMediaStreamSource() { return { connect() {} }; }
  };
  t.after(() => { delete globalThis.AudioContext; });
  const sent = [];
  const button = Object.assign(new EventTarget(), { setAttribute() {} });
  const status = { textContent: '' };
  const handlers = new Map();
  const send = (...message) => sent.push(message);
  const room = {
    onMessage(type, handler) {
      handlers.set(type, handler);
      return () => handlers.delete(type);
    },
    send,
    sendBytes: send,
  };
  const indicator = { dataset: { signal: 'muted' }, textContent: 'Mic muted' };
  const voice = createMultiplayerVoice(room, button, status, undefined, indicator);
  t.after(() => voice.dispose());
  return { voice, sent, status, button, indicator, setAmplitude: value => { amplitude = value; },
    receive: (type, payload) => handlers.get(type)?.(payload) };
}

test('the local mic indicator shows muted, quiet and sound in spectator chat', async t => {
  const track = Object.assign(new EventTarget(), { enabled: false, readyState: 'live', stop() {} });
  const { voice, indicator, status, setAmplitude } = voiceFixture(t, async () => ({
    getAudioTracks: () => [track], getTracks: () => [track],
  }));
  assert.equal(indicator.dataset.signal, 'muted');
  voice.setSpectating(true);
  assert.equal(status.textContent, 'Only spectators can hear you live.');
  await voice.toggle();
  assert.equal(indicator.dataset.signal, 'quiet');
  setAmplitude(0.2);
  voice.update(0.08, false);
  assert.equal(indicator.dataset.signal, 'sound');
  await voice.toggle();
  assert.equal(indicator.dataset.signal, 'muted');
});

test('the match mic requires a toggle, pauses outside play, and releases its input when turned off', async t => {
  let permissionRequests = 0;
  const track = Object.assign(new EventTarget(), {
    enabled: false, readyState: 'live', stop() { this.readyState = 'ended'; },
  });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const { voice, sent, status } = voiceFixture(t, async () => {
    permissionRequests++;
    return stream;
  });

  voice.setPlaying(true);
  assert.equal(status.textContent, '');
  assert.equal(permissionRequests, 0);
  await voice.toggle();
  assert.match(status.textContent, /Live voice unavailable/);
  assert.equal(track.enabled, true);
  assert.deepEqual(sent, [['voice:mic', true]]);
  voice.setPlaying(false);
  assert.match(status.textContent, /Mic paused/);
  assert.equal(track.enabled, false);
  voice.setPlaying(true);
  assert.equal(track.enabled, true);
  await voice.toggle();
  assert.equal(track.readyState, 'ended');
  assert.deepEqual(sent, [['voice:mic', true], ['voice:mic', false]]);
});

test('denied microphone permission sends no mic events and reports that play can continue', async t => {
  const { voice, sent, status } = voiceFixture(t, async () => {
    throw new DOMException('Denied', 'NotAllowedError');
  });
  await voice.toggle();
  assert.deepEqual(sent, []);
  assert.match(status.textContent, /permission was denied/);
});

test('capture and respawn preserve the mic toggle and do not reopen the device', async t => {
  let permissionRequests = 0;
  const track = Object.assign(new EventTarget(), {
    enabled: false, readyState: 'live', stop() { this.readyState = 'ended'; },
  });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const { voice, sent } = voiceFixture(t, async () => {
    permissionRequests++;
    return stream;
  });
  voice.setSpectating(true);
  voice.setSpectating(false);
  assert.equal(permissionRequests, 0);
  voice.setPlaying(true);
  await voice.toggle();
  voice.setSpectating(true);
  assert.equal(track.enabled, true);
  voice.setSpectating(false);
  assert.equal(track.enabled, false);
  voice.setPlaying(true);
  assert.equal(track.enabled, true);
  assert.equal(permissionRequests, 1);
  assert.deepEqual(sent, [['voice:mic', true]]);
});

test('cinematic mute blocks toggles and pauses an enabled mic until spectating begins', async t => {
  let permissionRequests = 0;
  const track = Object.assign(new EventTarget(), {
    enabled: false, readyState: 'live', stop() { this.readyState = 'ended'; },
  });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const { voice, sent, button } = voiceFixture(t, async () => {
    permissionRequests++;
    return stream;
  });

  voice.setCapturePaused(true);
  button.dispatchEvent(new Event('click'));
  await voice.toggle();
  assert.equal(permissionRequests, 0);
  voice.setCapturePaused(false);
  assert.equal(track.enabled, false);

  voice.setPlaying(true);
  await voice.toggle();
  assert.equal(track.enabled, true);
  voice.setCapturePaused(true);
  voice.setSpectating(true);
  voice.setPlaying(true);
  button.dispatchEvent(new Event('click'));
  assert.equal(button.disabled, true);
  assert.equal(track.enabled, false);
  assert.equal(track.readyState, 'live');
  assert.equal(await voice.playLatest(), 'cancelled');

  voice.setCapturePaused(false);
  assert.equal(button.disabled, false);
  assert.equal(track.enabled, true);
  assert.equal(permissionRequests, 1);
  assert.deepEqual(sent, [['voice:mic', true]]);
});

test('cinematic mute stops spectator playback and rejects queued mic audio', async t => {
  const track = Object.assign(new EventTarget(), {
    enabled: false, readyState: 'live', stop() { this.readyState = 'ended'; },
  });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const { voice, sent, receive } = voiceFixture(t, async () => stream);
  let now = 1;
  let worklet;
  const playback = [];
  Object.defineProperty(globalThis.AudioContext.prototype, 'currentTime', { get: () => now });
  Object.assign(globalThis.AudioContext.prototype, {
    audioWorklet: { async addModule() {} },
    createAnalyser: () => ({ fftSize: 0, getFloatTimeDomainData: samples => samples.fill(0.1) }),
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
    createBuffer: (_channels, length) => ({ getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => ({
      connect() {},
      start() { playback.push(this); },
      stop() { this.stopped = true; },
      disconnect() {},
    }),
  });
  globalThis.document = { baseURI: 'http://maze.test', hidden: false, hasFocus: () => true };
  globalThis.AudioWorkletNode = class {
    port = { close() {} };
    constructor() { worklet = this; }
    disconnect() {}
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.AudioWorkletNode;
  });
  const samples = new Uint8Array(liveFrameBytes);
  const frame = labelLiveFrame('peer', samples);
  const micFrame = time => worklet.port.onmessage({ data: { samples, time } });

  voice.setPlaying(true);
  await voice.toggle();
  voice.setCapturePaused(true);
  voice.setSpectating(true);
  voice.update(0.1, false);
  micFrame(now);
  receive('voice:dead', frame);
  assert.equal(playback.length, 0);
  assert.deepEqual(sent, [['voice:mic', true]]);

  voice.setCapturePaused(false);
  now += 0.05;
  voice.update(0.1, false);
  micFrame(now - 0.05);
  assert.deepEqual(sent, [['voice:mic', true]]);
  micFrame(now);
  receive('voice:dead', frame);
  assert.deepEqual(sent, [['voice:mic', true], ['voice:dead', samples]]);
  assert.equal(playback.length, 1);

  voice.setCapturePaused(true);
  assert.equal(playback[0].stopped, true);
  receive('voice:dead', frame);
  assert.equal(playback.length, 1);
});
