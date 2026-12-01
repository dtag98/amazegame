import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMultiplayerVoice } from '../client/src/mimic-voice.js';

function voiceFixture(t, getUserMedia) {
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
    createAnalyser() { return { fftSize: 0 }; }
    createMediaStreamSource() { return { connect() {} }; }
  };
  t.after(() => { delete globalThis.AudioContext; });
  const sent = [];
  const button = Object.assign(new EventTarget(), { setAttribute() {} });
  const status = { textContent: '' };
  const room = { onMessage: () => () => {}, send: (...message) => sent.push(message) };
  const voice = createMultiplayerVoice(room, button, status);
  t.after(() => voice.dispose());
  return { voice, sent, status };
}

test('the match mic requires a toggle, pauses outside play, and releases its input when turned off', async t => {
  let permissionRequests = 0;
  const track = Object.assign(new EventTarget(), {
    enabled: false, readyState: 'live', stop() { this.readyState = 'ended'; },
  });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const { voice, sent } = voiceFixture(t, async () => {
    permissionRequests++;
    return stream;
  });

  voice.setPlaying(true);
  assert.equal(permissionRequests, 0);
  await voice.toggle();
  assert.equal(track.enabled, true);
  assert.deepEqual(sent, [['voice:mic', true]]);
  voice.setPlaying(false);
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
