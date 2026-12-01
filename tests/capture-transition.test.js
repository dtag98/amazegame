import assert from 'node:assert/strict';
import test from 'node:test';
import { createCaptureTransition } from '../client/src/capture-transition.js';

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

test('impact cuts and punches once, then reveals only a newly drawn destination', () => {
  const { transition, film, frame, overlay, calls } = scene();
  transition.start(film);
  frame(20);
  frame(200);
  assert.equal(overlay.hidden, true);
  frame(216);
  assert.deepEqual(calls, [0, 180, 'punch', 'dispose suit', 'prepare']);
  assert.equal(transition.blocksControls, true);
  frame(336, false);
  frame(350);
  assert.equal(transition.blocksControls, true);
  assert.equal(overlay.style.opacity, '1');
  frame(366);
  assert.equal(transition.blocksControls, false);
  assert.ok(Number(overlay.style.opacity) < 1);
  assert.deepEqual(calls.slice(-2), ['destination frame', 'reveal']);
  frame(1150);
  assert.equal(overlay.hidden, true);
  assert.equal(calls.filter(call => call === 'punch').length, 1);
  assert.equal(calls.filter(call => call === 'prepare').length, 1);
});

test('a late first draw starts at zero without moving the watchdog deadline', () => {
  const { transition, film, frame, advance, overlay, calls } = scene();
  transition.start(film);
  frame(325);
  frame(341);
  assert.deepEqual(calls, [0, 16]);
  assert.equal(overlay.hidden, true);
  advance(1500);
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
  frame(1700);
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
  advance(1500);
  assert.equal(overlay.hidden, true);
  assert.equal(transition.blocksControls, false);
  assert.equal(canvas.style.visibility, 'hidden');
  frame(1520);
  assert.equal(canvas.style.visibility, '');
  assert.equal(calls.includes('punch'), false);
  assert.equal(calls.filter(call => call === 'reveal').length, 1);
  transition.start(undefined);
  transition.skip();
  assert.equal(transition.blocksControls, false);
  assert.equal(overlay.hidden, true);
});
