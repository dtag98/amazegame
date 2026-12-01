import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installMimicVoice } from '../server/game/mimic-voice.js';
import { createVoiceReceiver, liveFrameBytes, readLiveFrame, sendVoiceClip, voiceChunkBytes, voiceClipBytes } from '../shared/maze/voice-wire.js';

test('voice clips are split below the socket limit and oversized clips are discarded', () => {
  const source = new Uint8Array(voiceClipBytes).map((_, index) => index % 256);
  const receiver = createVoiceReceiver();
  let result;
  sendVoiceClip(source, chunk => {
    assert.ok(chunk.length <= voiceChunkBytes + 1);
    result = receiver.receive(chunk);
  });
  assert.deepEqual(result, source);
  sendVoiceClip(new Uint8Array(voiceClipBytes + 1), chunk => { result = receiver.receive(chunk); });
  assert.equal(result, undefined);
  assert.equal(receiver.receive(Uint8Array.of(2, 120)), undefined);
});

test('live voice validates frames and excludes the speaker, distant listeners, and caught players', () => {
  const active = new Map();
  const handlers = new Map();
  const client = (sessionId, x, playing) => {
    const frames = [];
    if (playing) active.set(sessionId, { player: { x, z: 0 } });
    return { sessionId, frames, sendBytes: (_, frame) => frames.push(readLiveFrame(frame)) };
  };
  const speaker = client('speaker', 0, true);
  const guest = client('guest', 5, true);
  const distant = client('distant', 15, true);
  const caught = client('caught', 1, false);
  const voice = installMimicVoice({
    clients: [speaker, guest, distant, caught],
    matchPlayers: active,
    onMessage: (type, handler) => handlers.set(type, handler),
  });
  const send = (type, data) => handlers.get(type)(speaker, data);
  const frame = new Uint8Array(liveFrameBytes).fill(162);
  send('voice:live', frame);
  assert.deepEqual(guest.frames, []);
  send('voice:mic', true);
  send('voice:live', frame.subarray(1));
  send('voice:live', frame);
  assert.deepEqual(guest.frames, [{ id: 'speaker', samples: frame }]);
  for (const other of [speaker, distant, caught]) assert.deepEqual(other.frames, []);
  voice.clear(speaker.sessionId);
  send('voice:live', frame);
  assert.equal(guest.frames.length, 1);
});

test('spectators receive the watched player’s voice feed and lose it when they switch or the target dies', () => {
  const handlers = new Map();
  const active = new Map();
  const players = new Map();
  const makeClient = (id, x, caught = false) => {
    const player = { x, z: 0, caught };
    players.set(id, player);
    if (!caught) active.set(id, { player });
    const messages = [];
    const send = (type, data) => messages.push([type, data]);
    return { sessionId: id, messages, send, sendBytes: send };
  };
  const talker = makeClient('talker', 0);
  const target = makeClient('target', 4);
  const far = makeClient('far', 40);
  const spectator = makeClient('spectator', 80, true);
  const room = { clients: [talker, target, far, spectator], matchPlayers: active,
    state: { phase: 'started', players }, onMessage: (type, handler) => handlers.set(type, handler) };
  const voice = installMimicVoice(room);
  const send = (client, type, data) => handlers.get(type)(client, data);
  const watch = (client, target, request) => send(client, 'voice:watch', { request, target });
  const live = client => client.messages.filter(([type]) => type === 'voice:live').map(([, bytes]) => readLiveFrame(bytes).id);
  const samples = new Uint8Array(liveFrameBytes).fill(161);

  watch(target, 'talker', 1);
  assert.deepEqual(target.messages.at(-1), ['voice:watched', { request: 1, target: null }]);
  watch(spectator, 'missing', 1);
  assert.deepEqual(spectator.messages.at(-1), ['voice:watched', { request: 1, target: null }]);
  watch(spectator, 'target', 2);
  assert.deepEqual(spectator.messages.at(-1), ['voice:watched', { request: 2, target: 'target' }]);
  send(talker, 'voice:mic', true);
  send(talker, 'voice:live', samples);
  send(target, 'voice:mic', true);
  send(target, 'voice:live', samples);
  assert.deepEqual(live(spectator), ['talker']);

  send(talker, 'voice:onset');
  sendVoiceClip(samples, chunk => send(talker, 'voice:clip', chunk));
  assert.match(voice.replay({ position: { x: 1, z: 0 } }), /Forced/);
  assert.ok(spectator.messages.some(([type]) => type === 'voice:play'));
  watch(spectator, 'far', 3);
  send(talker, 'voice:live', samples);
  assert.deepEqual(live(spectator), ['talker']);
  watch(spectator, 'target', 4);
  active.delete('target');
  voice.retire('target');
  send(talker, 'voice:live', samples);
  assert.deepEqual(live(spectator), ['talker']);
});

test('a match uses authoritative sound positions and sends one mimic clip only to nearby players', () => {
  const handlers = new Map();
  const members = new Map();
  const client = (sessionId, x, active = true) => {
    const receiver = createVoiceReceiver();
    const heard = [];
    const player = { x, z: 0 };
    if (active) members.set(sessionId, { player });
    return {
      sessionId, heard, player,
      sendBytes(type, chunk) {
        assert.equal(type, 'voice:play');
        const clip = receiver.receive(chunk);
        if (clip) heard.push(clip);
      },
    };
  };
  const speaker = client('speaker', 4);
  const listener = client('listener', 10);
  const distant = client('distant', 12);
  const caught = client('caught', 1, false);
  const voice = installMimicVoice({
    matchPlayers: members,
    clients: [speaker, listener, distant, caught],
    onMessage: (type, handler) => handlers.set(type, handler),
  });
  const enemy = { position: { x: 0, z: 0 }, canHear: () => true, state: 'trusted' };
  const send = (type, data) => handlers.get(type)(speaker, data);
  send('voice:onset');
  assert.equal(voice.heard(enemy), null);
  send('voice:mic', true);
  send('voice:onset', { x: 0, z: 0 });
  assert.equal(voice.heard(enemy), speaker.player);
  send('voice:onset');
  assert.equal(voice.heard(enemy), null);
  const samples = new Uint8Array(voiceClipBytes).fill(140);
  sendVoiceClip(samples, chunk => send('voice:clip', chunk));

  const random = Math.random;
  const now = performance.now();
  try {
    Math.random = () => 0;
    voice.update(enemy, now);
    voice.update(enemy, now + 4000);
    assert.deepEqual(speaker.heard, [samples]);
    assert.deepEqual(listener.heard, [samples]);
    assert.deepEqual(distant.heard, []);
    assert.deepEqual(caught.heard, []);
    voice.retire(speaker.sessionId);
    members.delete(speaker.sessionId);
    send('voice:mic', false);
    assert.match(voice.replay(enemy, now + 5000), /Forced/);
    assert.deepEqual(listener.heard, [samples, samples]);
    assert.equal(speaker.heard.length, 1);
    voice.clear(speaker.sessionId);
    assert.match(voice.replay(enemy, now + 7000), /No saved/);
  } finally {
    Math.random = random;
  }
});
