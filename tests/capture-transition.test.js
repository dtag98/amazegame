import assert from 'node:assert/strict';
import test from 'node:test';
import { createCaptureTransition } from '../client/src/capture-transition.js';

const watchdogMs = 2150;
const blackHoldMs = 120;
const fadeMs = 800;
const fadeCleanupGraceMs = 120;

function scene() {
  let time = 0;
  let soundtrackAvailable = true;
  const timers = new Map();
  const calls = [];
  const overlay = { hidden: true, style: {}, remove() { this.removed = true; } };
  const canvas = { style: {} };
  const transition = createCaptureTransition({
    overlay, canvas,
    punch: {
      play() {
        assert.equal(overlay.hidden, false);
        assert.equal(overlay.style.opacity, '1');
        if (soundtrackAvailable) calls.push('punch');
      },
      stop() { calls.push('stop punch'); },
    },
    onPrepare() { calls.push('prepare'); },
    onReveal() { calls.push('reveal'); },
    schedule(callback, delay) {
      const handle = Symbol();
      timers.set(handle, { callback, deadline: time + delay });
      return handle;
    },
    cancel(handle) { timers.delete(handle); },
  });
  const film = {
    durationMs: 180,
    render(elapsed) { calls.push(elapsed); return true; },
    dispose() { calls.push('dispose suit'); },
  };
  function advance(nextTime) {
    time = nextTime;
    for (const [handle, timer] of timers) {
      if (time >= timer.deadline) {
        timers.delete(handle);
        timer.callback();
      }
    }
  }
  function frame(nextTime, drawn = true) {
    advance(nextTime);
    transition.frame(time, () => {
      if (drawn) calls.push('destination frame');
      return drawn;
    });
  }
  return { advance, frame, calls, overlay, canvas, transition, film, timers,
    removeSound() { soundtrackAvailable = false; } };
}

function withStrike(approach, { windup = 420, windupRead = 357, strike = 130, strikeRead = 102 } = {}) {
  const windupStartMs = approach.durationMs;
  const strikeStartMs = windupStartMs + windup;
  return {
    ...approach,
    windupStartMs,
    windupReadMs: windupStartMs + windupRead,
    strikeStartMs,
    strikeReadMs: strikeStartMs + strikeRead,
    durationMs: strikeStartMs + strike,
  };
}

test('impact cuts and punches once, then fades on the first eligible destination frame', () => {
  const { transition, film, frame, overlay, calls } = scene();
  transition.start(film);
  frame(20);
  frame(200);
  assert.equal(overlay.hidden, true);
  frame(216);
  assert.deepEqual(calls, [0, 180, 'punch', 'dispose suit', 'prepare']);
  assert.equal(transition.blocksControls, true);
  frame(240);
  frame(335);
  assert.equal(transition.blocksControls, true);
  assert.equal(overlay.style.opacity, '1');
  frame(349);
  assert.equal(transition.blocksControls, false);
  assert.equal(Number(overlay.style.opacity), 1 - 13 / fadeMs);
  assert.deepEqual(calls.slice(-2), ['destination frame', 'reveal']);
  frame(1135);
  assert.equal(overlay.hidden, false);
  frame(1136);
  assert.equal(overlay.hidden, true);
  assert.equal(calls.filter(call => call === 'punch').length, 1);
  assert.equal(calls.filter(call => call === 'prepare').length, 1);
});

test('doubling the finishing beat adds 275 ms to front and rear contact within one frame at 60 Hz', () => {
  const frameMs = 1000 / 60;
  const priorTiming = { windup: 165, windupRead: 132, strike: 110, strikeRead: 86 };

  function contactTime(approachMs, timing) {
    const { transition, film, frame, overlay, calls } = scene();
    const capture = withStrike({ ...film, durationMs: approachMs }, timing);
    const contactFrame = Math.ceil(capture.durationMs / frameMs);
    transition.start(capture);
    for (let index = 0; index <= contactFrame; index++) {
      const time = index * frameMs;
      frame(time);
      assert.equal(calls.at(-1), Math.min(time, capture.durationMs));
      assert.equal(overlay.hidden, true);
    }
    frame((contactFrame + 1) * frameMs);
    assert.equal(overlay.style.opacity, '1');
    assert.deepEqual(calls.slice(-3), ['punch', 'dispose suit', 'prepare']);
    return contactFrame * frameMs;
  }

  for (const approachMs of [180, 400]) {
    const extension = contactTime(approachMs) - contactTime(approachMs, priorTiming);
    assert.ok(Math.abs(extension - 275) < frameMs);
  }
});

test('a long dropped frame shows windup, strike and contact on separate frames before one impact', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  transition.start(capture);
  frame(0);
  frame(capture.windupStartMs);
  const resumedAt = capture.durationMs + 30;
  frame(resumedAt);
  assert.deepEqual(calls, [0, capture.windupStartMs, capture.windupReadMs]);
  assert.equal(overlay.hidden, true);
  frame(resumedAt + 16);
  assert.equal(calls.at(-1), capture.strikeReadMs);
  assert.equal(overlay.hidden, true);
  frame(resumedAt + 32);
  assert.equal(calls.at(-1), capture.durationMs);
  assert.equal(overlay.hidden, true);
  const cutAt = resumedAt + 48;
  frame(cutAt);
  assert.equal(overlay.style.opacity, '1');
  assert.deepEqual(calls.slice(-3), ['punch', 'dispose suit', 'prepare']);
  frame(cutAt + 119);
  assert.equal(overlay.style.opacity, '1');
  frame(cutAt + 120);
  assert.equal(overlay.style.opacity, '1');
  assert.equal(transition.blocksControls, true);
  frame(cutAt + 121);
  assert.equal(Number(overlay.style.opacity), 1 - 1 / 800);
  assert.equal(transition.blocksControls, false);
  frame(cutAt + 919);
  assert.equal(overlay.hidden, false);
  frame(cutAt + 920);
  assert.equal(overlay.hidden, true);
  assert.equal(calls.filter(call => call === 'punch').length, 1);
});

test('the final cocked pose and a near-contact sweep are both within their read windows', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  transition.start(capture);
  frame(0);
  frame(capture.windupReadMs - 1);
  assert.equal(calls.at(-1), capture.windupReadMs - 1);
  frame(capture.strikeStartMs);
  assert.equal(calls.at(-1), capture.strikeStartMs);
  frame(capture.durationMs - 1);
  assert.equal(calls.at(-1), capture.durationMs - 1);
  frame(capture.durationMs);
  assert.equal(calls.at(-1), capture.durationMs);
  assert.equal(overlay.hidden, true);
  frame(capture.durationMs + 16);
  assert.deepEqual(calls.slice(-3), ['punch', 'dispose suit', 'prepare']);
});

test('a draw before the cocked window does not prevent recovery after the window passes', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  transition.start(capture);
  frame(0);
  frame(capture.windupReadMs - 1);
  assert.equal(calls.at(-1), capture.windupReadMs - 1);
  frame(capture.strikeStartMs + 1);
  assert.equal(calls.at(-1), capture.windupReadMs);
  frame(capture.strikeReadMs);
  assert.equal(calls.at(-1), capture.strikeReadMs);
  frame(capture.durationMs);
  assert.equal(calls.at(-1), capture.durationMs);
  assert.equal(overlay.hidden, true);
  frame(capture.durationMs + 16);
  assert.deepEqual(calls.slice(-3), ['punch', 'dispose suit', 'prepare']);
});

test('a frame before the sweep window and the contact frame cannot substitute for the sweep', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  transition.start(capture);
  frame(0);
  frame(capture.windupReadMs);
  frame(capture.strikeReadMs - 1);
  frame(capture.durationMs);
  assert.equal(calls.at(-1), capture.strikeReadMs);
  assert.equal(overlay.hidden, true);
  frame(capture.durationMs + 16);
  assert.equal(calls.at(-1), capture.durationMs);
  assert.equal(overlay.hidden, true);
  frame(capture.durationMs + 32);
  assert.deepEqual(calls.slice(-3), ['punch', 'dispose suit', 'prepare']);
});

test('the longest rear capture and fade finish before the watchdog at 30 Hz', () => {
  const { transition, film, frame, overlay, calls, timers } = scene();
  transition.start(withStrike({ ...film, durationMs: 400 }));
  for (let index = 1; index * (1000 / 30) < watchdogMs; index++) {
    frame(index * (1000 / 30));
  }
  assert.equal(overlay.hidden, true);
  assert.equal(timers.size, 0);
  assert.equal(calls.filter(call => call === 'punch').length, 1);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
  assert.equal(calls.includes('stop punch'), false);
});

test('a destination first drawn just before the watchdog receives the full fade', () => {
  const { transition, film, frame, advance, overlay, calls, timers } = scene();
  const cutAt = 196;
  const readyAt = watchdogMs - 1;
  transition.start(film);
  frame(0);
  frame(180);
  frame(cutAt);
  frame(cutAt + blackHoldMs, false);
  frame(readyAt - 1, false);
  assert.equal(overlay.style.opacity, '1');
  frame(readyAt);
  assert.equal(overlay.style.opacity, '1');
  advance(watchdogMs);
  assert.equal(overlay.hidden, false);
  assert.equal(transition.blocksControls, true);
  frame(readyAt + fadeMs / 2);
  assert.equal(Number(overlay.style.opacity), 0.5);
  assert.equal(transition.blocksControls, false);
  frame(readyAt + fadeMs - 1);
  assert.equal(overlay.hidden, false);
  frame(readyAt + fadeMs);
  assert.equal(overlay.hidden, true);
  assert.equal(timers.size, 0);
  assert.equal(calls.filter(call => call === 'punch').length, 1);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
  assert.equal(calls.includes('stop punch'), false);
});

test('the fade watchdog cleans up when destination rendering stalls after the fade starts', () => {
  for (const revealed of [false, true]) {
    const { transition, film, frame, advance, overlay, calls, timers } = scene();
    const cutAt = 196;
    const fadeAt = cutAt + blackHoldMs;
    transition.start(film);
    frame(0);
    frame(180);
    frame(cutAt);
    frame(fadeAt);
    if (revealed) frame(fadeAt + 16);
    assert.equal(transition.blocksControls, !revealed);
    frame(fadeAt + fadeMs, false);
    assert.equal(overlay.hidden, false);
    advance(fadeAt + fadeMs + fadeCleanupGraceMs);
    assert.equal(overlay.hidden, true);
    assert.equal(transition.blocksControls, false);
    assert.equal(timers.size, 0);
    assert.equal(calls.filter(call => call === 'punch').length, 1);
    assert.equal(calls.filter(call => call === 'reveal').length, 1);
  }
});

test('leaving, changing rounds or hiding the view cancels the capture before impact', () => {
  const cancellations = [
    ['dispose', ['windupReadMs', 'strikeReadMs', 'durationMs']],
    ['roundChanged', ['windupReadMs']],
    ['skip', ['windupReadMs', 'strikeReadMs']],
  ];
  for (const [endCapture, poses] of cancellations) {
    const { transition, film, frame, overlay, calls, timers } = scene();
    const capture = withStrike(film);
    transition.start(capture);
    frame(0);
    frame(capture.windupStartMs + 250);
    for (const pose of poses) frame(capture[pose]);
    const lastPose = capture[poses.at(-1)];
    assert.equal(calls.at(-1), lastPose);

    transition[endCapture]();
    frame(capture.durationMs + 16);
    frame(watchdogMs + 50);
    assert.equal(overlay.hidden, true);
    assert.equal(transition.blocksControls, false);
    assert.equal(timers.size, 0);
    assert.equal(calls.filter(call => typeof call === 'number').at(-1), lastPose);
    assert.equal(calls.includes('punch'), false);
    assert.equal(calls.filter(call => call === 'dispose suit').length, 1);
  }
});

test('a lost renderer after the contact pose skips the impact', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  let contextAvailable = true;
  capture.contextAvailable = () => contextAvailable;
  transition.start(capture);
  frame(0);
  frame(capture.windupReadMs);
  frame(capture.strikeReadMs);
  frame(capture.durationMs);
  contextAvailable = false;
  frame(capture.durationMs + 16);
  assert.equal(overlay.hidden, true);
  assert.equal(transition.blocksControls, false);
  assert.equal(calls.includes('punch'), false);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
});

test('an error drawing the windup skips the impact and reveals the destination', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  capture.render = elapsed => {
    if (elapsed > capture.windupStartMs) throw new Error('windup failed to render');
    return film.render(elapsed);
  };
  transition.start(capture);
  frame(0);
  frame(capture.windupReadMs);
  frame(capture.durationMs + 16);
  assert.equal(overlay.hidden, true);
  assert.equal(transition.blocksControls, false);
  assert.equal(calls.includes('punch'), false);
  assert.deepEqual(calls.slice(-4), ['dispose suit', 'prepare', 'reveal', 'destination frame']);
});

test('an error drawing the approach still cuts to black without an impact', () => {
  const { transition, film, frame, overlay, calls } = scene();
  const capture = withStrike(film);
  capture.render = () => false;
  transition.start(capture);
  frame(0);
  assert.equal(overlay.hidden, false);
  assert.equal(overlay.style.opacity, '1');
  assert.deepEqual(calls, ['dispose suit', 'prepare']);
});

test('a late first draw starts at zero without moving the watchdog deadline', () => {
  const { transition, film, frame, advance, overlay, calls } = scene();
  transition.start(withStrike(film));
  frame(325);
  frame(341);
  assert.deepEqual(calls, [0, 16]);
  assert.equal(overlay.hidden, true);
  advance(watchdogMs);
  assert.equal(transition.blocksControls, false);
  assert.deepEqual(calls.slice(2), ['stop punch', 'dispose suit', 'prepare', 'reveal']);
});

test('a missing punch leaves the blackout and fade on their normal schedule', () => {
  const { transition, film, frame, overlay, calls, removeSound } = scene();
  removeSound();
  transition.start(film);
  frame(0);
  frame(180);
  frame(196);
  assert.equal(overlay.style.opacity, '1');
  assert.equal(calls.includes('punch'), false);
  frame(316);
  frame(1116);
  assert.equal(overlay.hidden, true);
  assert.equal(transition.blocksControls, false);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
});

test('a new round during the fade can reveal its respawn or start a replacement capture', () => {
  const { transition, film, frame, overlay, canvas, calls, timers } = scene();
  transition.start(film);
  frame(0);
  frame(180);
  frame(196);
  frame(316);
  frame(400);
  transition.roundChanged();
  assert.equal(canvas.style.visibility, 'hidden');
  frame(430);
  assert.equal(canvas.style.visibility, '');
  assert.equal(transition.blocksControls, false);
  transition.start(film);
  assert.equal(overlay.hidden, true);
  assert.equal(timers.size, 1);
  frame(430);
  frame(610);
  frame(626);
  assert.equal(calls.filter(call => call === 'punch').length, 2);
  assert.equal(transition.blocksControls, true);
});

test('dispose during the fade stops impact audio and clears the overlay and watchdog', () => {
  const { transition, film, frame, overlay, calls, timers } = scene();
  transition.start(film);
  frame(0);
  frame(180);
  frame(196);
  frame(316);
  frame(416);
  transition.dispose();
  frame(watchdogMs + 50);
  assert.equal(overlay.removed, true);
  assert.equal(timers.size, 0);
  assert.equal(calls.filter(call => call === 'stop punch').length, 1);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
});

test('a stalled or hidden renderer cannot leave controls under an opaque overlay', () => {
  const { transition, advance, frame, overlay, canvas, calls } = scene();
  transition.start(undefined);
  frame(16);
  frame(136, false);
  advance(watchdogMs);
  assert.equal(overlay.hidden, true);
  assert.equal(transition.blocksControls, false);
  assert.equal(canvas.style.visibility, 'hidden');
  frame(watchdogMs + 16);
  assert.equal(canvas.style.visibility, '');
  assert.equal(calls.includes('punch'), false);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
  transition.start(undefined);
  transition.skip();
  assert.equal(transition.blocksControls, false);
  assert.equal(overlay.hidden, true);
});
