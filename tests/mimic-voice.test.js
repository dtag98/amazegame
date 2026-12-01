import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installMimicVoice } from '../server/game/mimic-voice.js';
import { createVoiceReceiver, sendVoiceClip, voiceChunkBytes, voiceClipBytes } from '../shared/maze/voice-wire.js';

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
    send('voice:mic', false);
    voice.update(enemy, now + 20000);
    assert.equal(listener.heard.length, 1);
  } finally {
    Math.random = random;
  }
});
