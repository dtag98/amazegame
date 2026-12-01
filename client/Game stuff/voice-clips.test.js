import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceClips, voiceClipSettings } from './voice-clips.js';

const context = { state: 'running' };
const pose = { player: { x: 0, z: 0 }, enemy: { x: 1, z: 0 }, yaw: 0, pitch: 0 };

function audioGraph() {
  const gains = [];
  const frequency = audioParam();
  function audioParam() {
    const targets = [];
    return { value: 0, targets, setTargetAtTime(...args) { targets.push(args); } };
  }
  const makeNode = () => ({ connect(destination) { return destination; }, disconnect() {} });
  return {
    gains, frequency, makeNode,
    context: {
      currentTime: 1,
      createGain() {
        const gain = audioParam();
        gains.push(gain);
        return { ...makeNode(), gain };
      },
      createBiquadFilter: () => ({ ...makeNode(), frequency }),
      createChannelSplitter: makeNode,
      createChannelMerger: makeNode,
    },
  };
}

function setup(options = {}) {
  const deadlines = [];
  const played = [];
  const clips = createVoiceClips({
    settings: { ...voiceClipSettings, firstDelay: [0, 0], repeatDelay: [0, 0], chance: 1 },
    random: () => 0,
    makeRecorder: () => {
      const recorder = new EventTarget();
      recorder.start = () => { recorder.state = 'recording'; };
      recorder.stop = () => { recorder.state = 'inactive'; };
      deadlines.push({ recorder });
      return recorder;
    },
    schedule: (stop, ms) => {
      const deadline = deadlines.at(-1);
      Object.assign(deadline, { stop, ms, cancelled: false });
      return () => { deadline.cancelled = true; };
    },
    async load(_, blob, maximum, spatial) {
      const playback = { blob, maximum, spatial, stopped: false, poses: [] };
      return {
        move(nextPose) { playback.poses.push(nextPose); },
        start(onEnd) { played.push({ ...playback, end: onEnd, playback }); },
        stop() { playback.stopped = true; },
      };
    },
    ...options,
  });
  const begin = () => {
    clips.begin({});
    return deadlines.at(-1);
  };
  const submit = (capture, label) => {
    const blob = new Blob([label]);
    capture.recorder.dispatchEvent(new MessageEvent('dataavailable', { data: blob }));
    return blob;
  };
  const record = (label, loud = true) => {
    const capture = begin();
    if (loud) clips.sample(0.06, true);
    clips.finish();
    return submit(capture, label);
  };
  const update = (elapsed = 0, eligible = true) => clips.update(elapsed, context, eligible ? pose : null);
  return { clips, begin, submit, record, update, played };
}

test('recordings stop at three seconds and only the four most recent clips with sound are eligible', async () => {
  const { clips, begin, submit, record, update, played } = setup();
  record('not heard', false);
  update();
  await Promise.resolve();
  assert.equal(played.length, 0);
  const expired = begin();
  clips.sample(0.06, true);
  assert.equal(expired.ms, 3000);
  expired.stop();
  assert.equal(expired.recorder.state, 'inactive');
  assert.ok(expired.cancelled);
  submit(expired, 'oldest');
  const oldestKept = record('second');
  const next = record('third');
  record('fourth');
  record('fifth');
  update();
  await Promise.resolve();
  assert.equal(played[0].blob, oldestKept);
  assert.equal(played[0].maximum, 3);
  update();
  await Promise.resolve();
  assert.equal(played.length, 1);
  played[0].end();
  update();
  await Promise.resolve();
  assert.equal(played[1].blob, next);
});

test('playback waits for eligibility, rolls on a schedule, and stops on pause', async () => {
  const draws = [0.5, 0.5, 0.9, 0.5, 0.2, 0.6];
  const { clips, record, update, played } = setup({ settings: voiceClipSettings, random: () => draws.shift() });
  record('first choice');
  const selected = record('second choice');
  update(100, false);
  update(2.9);
  await Promise.resolve();
  assert.equal(played.length, 0);
  update(0.2);
  await Promise.resolve();
  assert.equal(played.length, 0);
  update(13.9);
  await Promise.resolve();
  assert.equal(played.length, 0);
  update(0.2);
  await Promise.resolve();
  assert.equal(played[0].blob, selected);
  clips.pause();
  assert.equal(played[0].playback.stopped, true);
});

test('pause preserves completed clips, and clear prevents late data from restoring a clip', async () => {
  const { clips, begin, submit, record, update, played } = setup();
  const completed = record('completed');
  const unfinished = begin();
  clips.sample(0.06, true);
  clips.pause();
  submit(unfinished, 'paused');
  update();
  await Promise.resolve();
  assert.equal(played[0].blob, completed);
  const pending = begin();
  clips.sample(0.06, true);
  clips.finish();
  clips.clear();
  submit(pending, 'late data');
  update();
  await Promise.resolve();
  assert.equal(played.length, 1);
  const fresh = record('new recording');
  update();
  await Promise.resolve();
  assert.equal(played[1].blob, fresh);
});

test('a playback that finishes loading after session cleanup is stopped before it starts', async () => {
  let resolve;
  let stopped = false;
  const { clips, record, update } = setup({ load: () => new Promise(done => { resolve = done; }) });
  record('pending playback');
  update();
  clips.clear();
  resolve({ start() { assert.fail('Playback should have been cancelled'); }, stop() { stopped = true; } });
  await Promise.resolve();
  assert.ok(stopped);
});

test('a released press is saved through pause and the test button plays the latest clip without spatial audio', async () => {
  const { clips, begin, submit, record, update, played } = setup();
  assert.equal(await clips.playLatest(context), 'empty');
  record('earlier');
  const silence = begin();
  clips.sample(0.04, true);
  clips.sample(0.01, false);
  clips.sample(0.04, true);
  clips.finish();
  submit(silence, 'too little sustained sound');
  assert.equal(clips.count, 1);
  const press = begin();
  clips.sample(0.03, true);
  clips.sample(0.03, true);
  clips.finish();
  clips.pause();
  const latest = submit(press, 'audible from anywhere');
  assert.equal(clips.count, 2);
  assert.equal(await clips.playLatest(null), 'failed');
  assert.equal(await clips.playLatest(context), 'played');
  assert.equal(played[0].blob, latest);
  assert.equal(played[0].spatial, false);
  update(1, false);
  assert.equal(played[0].playback.stopped, false);
  clips.clear();
  assert.equal(clips.count, 0);
  assert.equal(played[0].playback.stopped, true);
});

test('a spatial preview uses the latest clip and keeps tracking both positions without automatic eligibility', async () => {
  const { clips, record, played } = setup();
  record('earlier recording');
  const latest = record('latest recording');
  assert.equal(await clips.playLatest(context, pose), 'played');
  assert.equal(clips.spatialPreview, true);
  assert.equal(played[0].blob, latest);
  assert.equal(played[0].spatial, true);
  const moved = { ...pose, player: { x: 2, z: 1 }, enemy: { x: 4, z: 3 }, yaw: Math.PI / 2 };
  clips.update(1, context, moved, false);
  assert.deepEqual(played[0].poses, [pose, moved]);
  assert.equal(played.length, 1);
  clips.pause();
  assert.equal(clips.spatialPreview, false);
  assert.equal(played[0].playback.stopped, true);
  assert.equal(clips.count, 2);
});

test('spatial playback supports a method-only listener and panner', async () => {
  const { clips, record } = setup({ load: undefined });
  const listenerPositions = [];
  const listenerDirections = [];
  const sourcePositions = [];
  let starts = 0;
  const { context: graph, makeNode } = audioGraph();
  const panner = { ...makeNode(), setPosition(...position) { sourcePositions.push(position); } };
  const firefox = {
    ...context,
    ...graph,
    listener: {
      setPosition(...position) { listenerPositions.push(position); },
      setOrientation(...direction) { listenerDirections.push(direction); },
    },
    async decodeAudioData() { return { duration: 1 }; },
    createBufferSource: () => ({ ...makeNode(), start() { starts++; }, stop() {} }),
    createPanner: () => panner,
  };
  record('voice');
  assert.equal(await clips.playLatest(firefox, pose), 'played');
  assert.equal(panner.channelCount, 1);
  assert.equal(panner.channelCountMode, 'explicit');
  assert.equal(panner.panningModel, 'HRTF');
  const moved = { ...pose, player: { x: 2, z: 3 }, enemy: { x: 4, z: 5 }, yaw: Math.PI / 2, pitch: Math.PI / 6 };
  clips.update(0.01, firefox, moved, false);
  assert.equal(starts, 1);
  assert.deepEqual(listenerPositions, [[0, 0, 0], [2, 0, 3]]);
  assert.deepEqual(sourcePositions, [[1, 0, 0], [4, 0, 5]]);
  const [x, y, z, ...up] = listenerDirections.at(-1);
  assert.ok(Math.abs(x + Math.sqrt(3) / 2) < 1e-12 && Math.abs(y - 0.5) < 1e-12 && Math.abs(z) < 1e-12);
  assert.deepEqual(up, [0, 1, 0]);
  clips.pause();
});

test('spatial playback falls back to equal-power stereo when HRTF is unavailable', async () => {
  const { clips, record } = setup({ load: undefined });
  const { context: graph, makeNode } = audioGraph();
  let mode;
  const panner = {
    ...makeNode(),
    set panningModel(value) {
      if (value === 'HRTF') throw new Error('HRTF unavailable');
      mode = value;
    },
    setPosition() {},
  };
  const compatible = {
    ...context,
    ...graph,
    listener: { setPosition() {}, setOrientation() {} },
    async decodeAudioData() { return { duration: 1 }; },
    createBufferSource: () => ({ connect() {}, disconnect() {}, start() {}, stop() {} }),
    createPanner: () => panner,
  };
  record('voice');
  assert.equal(await clips.playLatest(compatible, pose), 'played');
  assert.equal(mode, 'equalpower');
  clips.pause();
});

test('a spatial clip combines distance filtering, smoothed wall suppression, and the camera-relative far ear', async () => {
  const { clips, record } = setup({ load: undefined });
  const { context: graph, makeNode, gains, frequency } = audioGraph();
  const panner = { ...makeNode(), setPosition() {} };
  const ac = {
    ...context,
    ...graph,
    listener: { setPosition() {}, setOrientation() {} },
    async decodeAudioData() { return { duration: 1 }; },
    createBufferSource: () => ({ ...makeNode(), start() {}, stop() {} }),
    createPanner: () => panner,
  };
  record('voice');
  assert.equal(await clips.playLatest(ac, pose), 'played');
  assert.equal(panner.maxDistance, 11);
  assert.equal(frequency.value, 18000);
  const [wall, left, right] = gains;
  assert.equal(wall.value, 1);
  assert.equal(left.value, 0.65);
  assert.equal(right.value, 1);

  clips.update(0.01, ac, { ...pose, occluded: true, yaw: Math.PI }, false);
  assert.deepEqual(frequency.targets.at(-1), [1300, 1, 0.033]);
  assert.deepEqual(wall.targets.at(-1), [0.4, 1, 0.033]);
  assert.deepEqual(left.targets.at(-1), [1, 1, 0.033]);
  assert.deepEqual(right.targets.at(-1), [0.65, 1, 0.033]);
  clips.update(0.01, ac, { ...pose, enemy: { x: 6, z: 0 } }, false);
  const [cutoff] = frequency.targets.at(-1);
  assert.ok(cutoff > 3200 && cutoff < 18000);
  assert.deepEqual(wall.targets.at(-1), [1, 1, 0.033]);
});

test('an automatic reply keeps playing as it crosses the automatic start range', async () => {
  const { clips, played, record } = setup();
  record('voice');
  clips.update(0.1, context, pose, true);
  await Promise.resolve();
  clips.update(0.1, context, { ...pose, enemy: { x: 9, z: 0 } }, false);
  assert.equal(played[0].playback.stopped, false);
  clips.pause();
});
