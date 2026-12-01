import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createMatchFootsteps } from '../client/src/match-footsteps.js';
import { createSuitLocomotion } from '../client/src/suit-locomotion.js';
import { stepModes } from '../shared/maze/movement-audio.js';

function audioParam(value = 0) {
  return {
    value,
    events: [],
    setValueAtTime(value, time) { this.events.push(['set', value, time]); },
    linearRampToValueAtTime(value, time) { this.events.push(['ramp', value, time]); },
    cancelAndHoldAtTime(time) { this.events.push(['hold', time]); },
    setTargetAtTime(value) { this.value = value; },
  };
}

function connectedNode(properties = {}) {
  return {
    ...properties,
    connections: [],
    disconnects: 0,
    connect(destination) {
      this.connections.push(destination);
      return destination;
    },
    disconnect() { this.disconnects++; },
  };
}

function audioEnvironment(t, { decode, response } = {}) {
  const originalContext = globalThis.AudioContext;
  const requests = [];
  const sources = [];
  const panners = [];
  let context;
  globalThis.AudioContext = class {
    state = 'suspended';
    currentTime = 0;
    closes = 0;
    resumes = 0;
    destination = connectedNode();
    listener = {
      positionX: audioParam(), positionZ: audioParam(),
      forwardX: audioParam(), forwardY: audioParam(), forwardZ: audioParam(),
    };

    constructor() { context = this; }
    async resume() { this.resumes++; this.state = 'running'; }
    async close() { this.closes++; this.state = 'closed'; }
    decodeAudioData(data) { return decode ? decode(data) : Promise.resolve({ duration: 14.68 }); }
    createGain() { return connectedNode({ gain: audioParam(1) }); }
    createBiquadFilter() { return connectedNode({ frequency: audioParam() }); }
    createPanner() {
      const node = connectedNode({ positionX: audioParam(), positionZ: audioParam() });
      panners.push(node);
      return node;
    }
    createChannelSplitter() { return connectedNode(); }
    createChannelMerger() { return connectedNode(); }
    createBufferSource() {
      const source = connectedNode({
        playbackRate: audioParam(1), stops: 0, stopTimes: [],
        start(...args) { this.started = args; },
        stop(time) { this.stops++; this.stopTimes.push(time); },
      });
      sources.push(source);
      return source;
    }
  };
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    requests.push({ url, signal });
    return response ?? { ok: true, async arrayBuffer() { return new ArrayBuffer(8); } };
  });
  const footsteps = createMatchFootsteps();
  t.after(() => {
    footsteps.dispose();
    if (originalContext) globalThis.AudioContext = originalContext;
    else delete globalThis.AudioContext;
  });
  return { footsteps, sources, panners, requests, get context() { return context; } };
}

function pose(x, z = 0) {
  return { player: { x: 0, z: 0 }, enemy: { x, z }, yaw: 0, pitch: 0, occluded: false };
}

test('extended mimic footsteps play across corridors while ordinary footsteps keep their cutoff', async t => {
  const { footsteps, sources, panners } = audioEnvironment(t);
  await footsteps.unlock();
  const distant = { ...pose(20), occluded: true };
  footsteps.update('ordinary', 0, stepModes.walk, { pose: distant, speed: 3.5 });
  assert.equal(sources.length, 0);
  footsteps.update('mimic', 0, stepModes.fast, { pose: { ...distant, range: 44 },
    mimic: true, speed: 15.6, peakGain: 1.5 });
  assert.equal(sources.length, 1);
  assert.equal(panners[0].maxDistance, 44);
  assert.ok(sources[0].connections[0].gain.events.some(([type, value]) => type === 'ramp' && value === 1.5));
});

test('the rendered support boot lands on the audio beat through starts, stops and sprint exhaustion', async t => {
  const environment = audioEnvironment(t);
  const { footsteps, sources } = environment;
  await footsteps.unlock();
  const { context } = environment;
  const gait = createSuitLocomotion({ canOccupy: () => true, hasClearSegment: () => true });
  const ankleHeight = 0.16;
  const elapsed = 1 / 60;
  let z = 0;
  let previousBeat;
  let previousPose;
  let frameNumber = 0;
  const periods = [
    { mode: stepModes.walk, speed: 3.5, frames: 55, strikes: 2 },
    { mode: stepModes.idle, speed: 0, frames: 9, strikes: 0 },
    { mode: stepModes.fast, speed: 8, frames: 77, strikes: 5 },
    { mode: stepModes.walk, speed: 3.5, frames: 65, strikes: 2 },
    { mode: stepModes.idle, speed: 0, frames: 28, strikes: 0 },
  ];
  const onFloor = foot => Math.abs(foot.y - ankleHeight) < 1e-7 && Math.abs(foot.pitch) < 1e-7;

  for (const { mode, speed, frames, strikes } of periods) {
    const before = sources.length;
    for (let frame = 0; frame < frames; frame++) {
      const previousCount = sources.length;
      context.currentTime = frameNumber++ * elapsed;
      const stepBeat = footsteps.update('actor', elapsed, mode);
      const dz = speed * elapsed;
      z += dz;
      const rendered = gait.update({ x: 0, z, yaw: 0, scaleXZ: 1, stepMode: mode, elapsed, dx: 0, dz, stepBeat });
      assert.equal(sources.length - previousCount, stepBeat?.strike ? 1 : 0);

      if (stepBeat?.strike) {
        assert.equal(sources.at(-1).started[0], context.currentTime);
        assert.equal(stepBeat.index, (previousBeat?.index ?? -1) + 1);
        assert.ok(onFloor(rendered.feet[stepBeat.index % 2]));
        if (previousBeat && previousPose) {
          assert.ok(!onFloor(previousPose.feet[stepBeat.index % 2]), 'the visible boot touches down on the strike frame');
        }
      } else if (stepBeat && previousBeat && previousPose) {
        for (const [index, foot] of rendered.feet.entries()) {
          assert.ok(!onFloor(foot) || onFloor(previousPose.feet[index]), 'a moving boot cannot land between audible strikes');
        }
      }
      if (mode !== stepModes.fast && rendered) assert.ok(rendered.feet.some(onFloor));
      previousBeat = stepBeat;
      previousPose = rendered;
    }
    assert.equal(sources.length - before, strikes);
  }
  assert.equal(previousPose, undefined);
});

async function readFootstepSamples() {
  const wav = await readFile(new URL('../client/public/audio/footsteps.wav', import.meta.url));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  let format;
  let samples;
  for (let chunk = 12; chunk + 8 <= wav.length;) {
    const name = wav.toString('ascii', chunk, chunk + 4);
    const size = wav.readUInt32LE(chunk + 4);
    const data = wav.subarray(chunk + 8, chunk + 8 + size);
    if (name === 'fmt ') format = data;
    if (name === 'data') samples = data;
    chunk += 8 + size + size % 2;
  }
  assert.ok(format && samples, 'expected WAV format and sample chunks');
  assert.equal(format.readUInt16LE(2), 2, 'expected stereo PCM');
  assert.equal(format.readUInt16LE(14), 24, 'expected 24-bit PCM');
  return { samples, sampleRate: format.readUInt32LE(4) };
}

function findStrike({ samples, sampleRate }, offset, attack, idleAfter, stopAfter) {
  const startFrame = Math.round(offset * sampleRate);
  const hop = Math.round(sampleRate * 0.001);
  const window = hop * 2;
  const end = Math.floor(stopAfter * sampleRate);
  for (let frame = 0; frame + window <= end; frame += hop) {
    let squareSum = 0;
    for (let i = frame; i < frame + window; i++) {
      const byte = (startFrame + i) * 6;
      const mono = (samples.readIntLE(byte, 3) + samples.readIntLE(byte + 3, 3)) / (2 * 2 ** 23);
      const time = i / sampleRate;
      const gain = Math.min(time / attack, 1, (stopAfter - time) / (stopAfter - idleAfter));
      squareSum += (mono * gain) ** 2;
    }
    // A 2 ms window at this level distinguishes a strike from the earlier residual in the WAV.
    if (Math.sqrt(squareSum / window) >= 0.035) return frame / sampleRate;
  }
}

test('footsteps unlock once, use short fixed-pitch impacts, and leave idle actors silent', async t => {
  const environment = audioEnvironment(t);
  const { footsteps, sources, requests } = environment;
  footsteps.update('local', 1, stepModes.walk);
  assert.equal(requests.length, 0);
  assert.equal(sources.length, 0);

  await Promise.all([footsteps.unlock(), footsteps.unlock()]);
  footsteps.update('local', 1, stepModes.idle);
  assert.equal(sources.length, 0);
  assert.deepEqual(requests.map(request => request.url), ['/audio/footsteps.wav']);

  footsteps.update('local', 0, stepModes.walk);
  const [step] = sources;
  assert.deepEqual(step.started, [0, 1.677, 0.24]);
  assert.equal(step.playbackRate.value, 1);
  const [gain] = step.connections;
  assert.equal(gain.channelCount, 1);
  assert.equal(gain.connections[0], environment.context.destination);
  assert.deepEqual(gain.gain.events, [
    ['set', 0, 0], ['ramp', 1, 0.006], ['set', 1, 0.24 - 0.035], ['ramp', 0, 0.24],
  ]);
  environment.context.currentTime = 0.22;
  footsteps.update('local', 0.22, stepModes.idle);
  assert.equal(sources.length, 1);
  step.onended();
  assert.equal(step.disconnects, 1);
  assert.equal(gain.disconnects, 1);
  assert.equal(step.stops, 0);
});

test('a quick move to idle retains the WAV strike in every footstep slice', async t => {
  const wav = await readFootstepSamples();
  const environment = audioEnvironment(t);
  const { footsteps, sources } = environment;
  await footsteps.unlock();
  const { context } = environment;

  for (let variant = 0; variant < 7; variant++) {
    context.currentTime = variant;
    footsteps.update('local', 0, stepModes.walk);
    assert.equal(sources.length, variant + 1);
    const step = sources[variant];
    const [start, offset] = step.started;
    const { events } = step.connections[0].gain;
    const attack = events[1][2] - start;

    const idleAt = start + 0.008;
    context.currentTime = idleAt;
    footsteps.update('local', 0.008, stepModes.idle);
    const end = idleAt + 0.035;
    assert.deepEqual(events.slice(-2), [['hold', idleAt], ['ramp', 0, end]]);
    assert.deepEqual(step.stopTimes, [end]);
    const strike = findStrike(wav, offset, attack, idleAt - start, step.stopTimes[0] - start);
    assert.ok(strike >= attack - 1 / wav.sampleRate && strike <= 0.010,
      `expected variant ${variant + 1} to contain a WAV strike just after the attack, got ${strike ?? 'none'}`);

    context.currentTime = end;
    footsteps.update('local', 0.035, stepModes.idle);
    assert.deepEqual(step.stopTimes, [end]);
    assert.equal(sources.length, variant + 1);
    step.onended();
  }
});

test('going idle fades that actor’s current impact once without disturbing a peer', async t => {
  const environment = audioEnvironment(t);
  const { footsteps, sources } = environment;
  await footsteps.unlock();
  footsteps.update('local', 0, stepModes.walk);
  footsteps.update('remote', 0, stepModes.walk, { pose: pose(2) });
  const [local, remote] = sources;

  environment.context.currentTime = 0.08;
  footsteps.update('local', 0.08, stepModes.idle);
  const end = 0.08 + 0.035;
  assert.deepEqual(local.connections[0].gain.events.slice(-2), [['hold', 0.08], ['ramp', 0, end]]);
  assert.deepEqual(local.stopTimes, [end]);

  environment.context.currentTime = 0.1;
  footsteps.update('local', 0.02, stepModes.idle);
  assert.deepEqual(local.stopTimes, [end]);
  assert.deepEqual(remote.stopTimes, []);
  assert.equal(sources.length, 2);
});

test('walking, sprinting, and mimic chasing keep independent cadences and spatial poses', async t => {
  const environment = audioEnvironment(t);
  const { footsteps, sources, panners } = environment;
  await footsteps.unlock();
  const remotePose = pose(4, 1);
  const mimicPose = pose(-5, -2);
  const actors = [
    { id: 'local', mode: stepModes.walk },
    { id: 'remote', mode: stepModes.fast, options: { pose: remotePose } },
    { id: 'mimic', mode: stepModes.fast, options: { pose: mimicPose, mimic: true } },
  ];
  const impacts = [0, 0, 0];
  for (let frame = 0; frame < 600; frame++) {
    environment.context.currentTime = frame / 60;
    for (const [index, actor] of actors.entries()) {
      const before = sources.length;
      footsteps.update(actor.id, 1 / 60, actor.mode, actor.options);
      impacts[index] += sources.length - before;
    }
  }
  assert.deepEqual(impacts, [22, 35, 31]);
  assert.ok(sources.every(source => source.playbackRate.value === 1 && source.started[2] === 0.24));
  assert.deepEqual(panners.map(node => [node.positionX.value, node.positionZ.value, node.maxDistance]), [[4, 1, 11], [-5, -2, 11]]);

  remotePose.enemy.x = 7;
  footsteps.update('remote', 0, stepModes.idle, { pose: remotePose });
  assert.equal(panners[0].positionX.value, 7);
  const beforeFar = sources.length;
  footsteps.update('outside', 1, stepModes.walk, { pose: pose(11) });
  assert.equal(sources.length, beforeFar);
  assert.equal(panners.length, 2);
});

test('actor removal and reset stop their impacts without stopping the other actor', async t => {
  const { footsteps, sources, panners } = audioEnvironment(t);
  await footsteps.unlock();
  footsteps.update('remote', 0, stepModes.walk, { pose: pose(2) });
  footsteps.update('local', 0, stepModes.walk);
  const [remote, local] = sources;
  assert.notEqual(remote.started[1], local.started[1]);

  footsteps.remove('remote');
  assert.equal(remote.stops, 1);
  assert.equal(remote.disconnects, 1);
  assert.equal(panners[0].disconnects, 1);
  assert.equal(local.stops, 0);

  footsteps.reset();
  assert.equal(local.stops, 1);
  footsteps.update('local', 100, stepModes.fast);
  assert.equal(sources.length, 3);
  footsteps.update('local', 100, stepModes.fast);
  assert.equal(sources.length, 4, 'a stalled frame only plays one hit');
});

test('disposal aborts loading and never creates playback after a late decode', async t => {
  let allowDecode;
  const decode = () => new Promise(resolve => { allowDecode = resolve; });
  const environment = audioEnvironment(t, { decode });
  const { footsteps, sources, requests } = environment;
  const unlocking = footsteps.unlock();
  await settle();
  assert.equal(typeof allowDecode, 'function');
  footsteps.dispose();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(environment.context.closes, 1);

  allowDecode({ duration: 14.68 });
  await unlocking;
  await footsteps.unlock();
  footsteps.update('local', 1, stepModes.walk);
  footsteps.dispose();
  assert.equal(sources.length, 0);
  assert.equal(requests.length, 1);
  assert.equal(environment.context.closes, 1);
});

test('a failed footstep request warns once with its asset URL and stays silent', async t => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  const { footsteps, sources } = audioEnvironment(t, { response: { ok: false, status: 404 } });

  await footsteps.unlock();
  await footsteps.unlock();
  footsteps.update('local', 1, stepModes.walk);
  assert.equal(sources.length, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][0], /\/audio\/footsteps\.wav/);
});

test('a decode rejected after disposal does not warn', async t => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  let rejectDecode;
  const decode = () => new Promise((_, reject) => { rejectDecode = reject; });
  const { footsteps } = audioEnvironment(t, { decode });
  const unlocking = footsteps.unlock();
  await settle();
  footsteps.dispose();
  rejectDecode(new Error('Decode aborted.'));
  await unlocking;
  assert.deepEqual(warnings, []);
});
