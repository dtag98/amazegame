import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createGameFullscreen } from '../client/src/game-fullscreen.js';

function makeControls({ supported = true, active = true } = {}) {
  const document = Object.assign(new EventTarget(), { fullscreenEnabled: supported, fullscreenElement: null });
  const container = { ownerDocument: document };
  const button = Object.assign(new EventTarget(), {
    textContent: '',
    click() { if (!this.disabled && !this.hidden) this.dispatchEvent(new Event('click')); },
  });
  const status = { textContent: '' };
  const hint = { hidden: true };
  const room = {};
  let requests = 0;
  let exits = 0;

  function setFullscreen(element) {
    document.fullscreenElement = element;
    document.dispatchEvent(new Event('fullscreenchange'));
  }

  let request = async () => setFullscreen(container);
  let exit = async () => setFullscreen(null);
  if (supported) {
    container.requestFullscreen = () => {
      requests++;
      return request();
    };
    document.exitFullscreen = () => {
      exits++;
      return exit();
    };
  }

  const control = createGameFullscreen({ container, button, status, hint });
  if (active) control.activate(room);

  return {
    container, button, status, hint, room, control, setFullscreen,
    get fullscreenElement() { return document.fullscreenElement; },
    get requests() { return requests; },
    get exits() { return exits; },
    setRequest(handler) { request = handler; },
    setExit(handler) { exit = handler; },
    focus(element) { document.activeElement = element; },
    pressF({ target, ...options } = {}) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'f', ...options });
      if (target) Object.defineProperty(event, 'target', { value: target });
      document.dispatchEvent(event);
      return event;
    },
  };
}

test('the fullscreen control toggles the match and reflects browser-initiated exit', async () => {
  const h = makeControls();
  assert.equal(h.button.textContent, 'Fullscreen');

  h.button.click();
  await settle();
  assert.equal(h.requests, 1);
  assert.equal(h.fullscreenElement, h.container);
  assert.equal(h.button.textContent, 'Exit Fullscreen');

  h.setFullscreen(null);
  assert.equal(h.button.textContent, 'Fullscreen');
  assert.equal(h.exits, 0);

  h.button.click();
  await settle();
  h.button.click();
  await settle();
  assert.equal(h.requests, 2);
  assert.equal(h.exits, 1);
  assert.equal(h.fullscreenElement, null);
  assert.equal(h.button.textContent, 'Fullscreen');
});

test('unavailable fullscreen and denied requests give feedback without changing ownership', async () => {
  const unsupported = makeControls({ supported: false });
  unsupported.button.click();
  await settle();
  assert.match(unsupported.status.textContent, /fullscreen/i);
  assert.equal(unsupported.hint.hidden, true);
  assert.equal(unsupported.button.textContent, 'Fullscreen');
  assert.equal(unsupported.fullscreenElement, null);

  const denied = makeControls();
  denied.setRequest(async () => { throw new Error('Browser denied the fullscreen request.'); });
  denied.button.click();
  await settle();
  assert.equal(denied.requests, 1);
  assert.match(denied.status.textContent, /fullscreen/i);
  assert.equal(denied.button.textContent, 'Fullscreen');
  assert.equal(denied.fullscreenElement, null);
});

test('match cleanup releases the game container and leaves another fullscreen owner alone', async () => {
  const h = makeControls();
  h.button.click();
  await settle();
  assert.equal(h.button.textContent, 'Exit Fullscreen');
  await h.control.exit(h.room);
  assert.equal(h.fullscreenElement, null);
  assert.equal(h.button.textContent, 'Fullscreen');
  assert.equal(h.exits, 1);

  const unrelated = {};
  h.setFullscreen(unrelated);
  assert.equal(h.button.textContent, 'Fullscreen');
  await h.control.exit(h.room);
  assert.equal(h.fullscreenElement, unrelated);
  assert.equal(h.exits, 1);
});

test('match cleanup releases a fullscreen request that completes after exit', async () => {
  const h = makeControls();
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  h.setRequest(() => pending);
  h.button.click();
  await settle();
  assert.equal(h.requests, 1);

  const exit = h.control.exit(h.room);
  assert.equal(h.exits, 0);
  h.setFullscreen(h.container);
  complete();
  await exit;
  await settle();
  assert.equal(h.exits, 1);
  assert.equal(h.fullscreenElement, null);
  assert.equal(h.button.textContent, 'Fullscreen');
  assert.equal(h.status.textContent, '');
});

test('a request rejected after cleanup does not leave an error in the next match', async () => {
  const h = makeControls();
  let rejectRequest;
  const pending = new Promise((_, reject) => { rejectRequest = reject; });
  h.setRequest(() => pending);
  h.button.click();
  await settle();
  assert.equal(h.requests, 1);

  const exit = h.control.exit(h.room);
  rejectRequest(new Error('Browser denied the old request.'));
  await exit;
  await settle();
  assert.equal(h.status.textContent, '');
  assert.equal(h.button.textContent, 'Fullscreen');

  h.control.activate({});
  h.setRequest(async () => h.setFullscreen(h.container));
  h.button.click();
  await settle();
  assert.equal(h.requests, 2);
  assert.equal(h.fullscreenElement, h.container);
});

test('host fullscreen starts synchronously and Escape stays windowed until F', async () => {
  const h = makeControls({ active: false });
  assert.equal(h.hint.hidden, true);
  assert.equal(h.pressF().defaultPrevented, false);

  const start = h.control.enter(h.room);
  assert.equal(h.requests, 1);
  await start;
  h.control.activate(h.room);
  await h.control.enter(h.room);
  assert.equal(h.requests, 1);
  assert.equal(h.hint.hidden, true);

  h.setFullscreen(null);
  await h.control.enter(h.room);
  assert.equal(h.requests, 1);
  assert.equal(h.hint.hidden, false);

  assert.equal(h.pressF({ key: 'F', shiftKey: true }).defaultPrevented, true);
  await settle();
  assert.equal(h.fullscreenElement, h.container);
  assert.equal(h.requests, 2);
  assert.equal(h.hint.hidden, true);
  h.pressF();
  await settle();
  assert.equal(h.fullscreenElement, null);
  assert.equal(h.hint.hidden, false);
});

test('a guest denial is silent and keeps the fullscreen hint available', async () => {
  const h = makeControls();
  h.setRequest(async () => { throw new Error('User activation is required.'); });
  await h.control.enter(h.room);
  await h.control.enter(h.room);
  assert.equal(h.requests, 1);
  assert.equal(h.hint.hidden, false);
  assert.equal(h.status.textContent, '');
  assert.equal(h.fullscreenElement, null);

  h.setRequest(async () => h.setFullscreen(h.container));
  h.pressF();
  await settle();
  assert.equal(h.requests, 2);
  assert.equal(h.fullscreenElement, h.container);
  assert.equal(h.hint.hidden, true);
});

test('a rejected lobby start allows another gesture before the match is confirmed', async () => {
  const h = makeControls({ active: false });
  await h.control.enter(h.room);
  await h.control.exit(h.room);
  assert.equal(h.requests, 1);
  assert.equal(h.exits, 1);

  const retry = h.control.enter(h.room);
  assert.equal(h.requests, 2);
  await retry;
  h.control.activate(h.room);
  h.setFullscreen(null);
  await h.control.enter(h.room);
  assert.equal(h.requests, 2);
  assert.equal(h.hint.hidden, false);
});

test('the fullscreen shortcut leaves typing, repeated keys and browser shortcuts alone', () => {
  const h = makeControls();
  const editable = { isContentEditable: true };
  const input = { closest: () => true };
  for (const options of [
    { key: 'g' }, { repeat: true }, { isComposing: true },
    { ctrlKey: true }, { altKey: true }, { metaKey: true }, { target: editable }, { target: input },
  ]) {
    assert.equal(h.pressF(options).defaultPrevented, false);
  }
  h.focus(input);
  assert.equal(h.pressF().defaultPrevented, false);
  assert.equal(h.requests, 0);
});

test('a stale host request drains before a newer match acquires fullscreen', async () => {
  const h = makeControls({ active: false });
  const newer = {};
  let grantOld;
  let finishOldExit;
  const oldGrant = new Promise(resolve => { grantOld = resolve; });
  const oldExit = new Promise(resolve => { finishOldExit = resolve; });
  h.setRequest(() => oldGrant);
  h.setExit(() => oldExit);

  h.control.enter(h.room);
  const cleanup = h.control.exit(h.room);
  h.control.activate(newer);
  h.control.enter(newer);
  assert.equal(h.requests, 1);
  assert.equal(h.hint.hidden, false);

  h.setFullscreen(h.container);
  grantOld();
  await settle();
  assert.equal(h.exits, 1);
  assert.equal(h.requests, 1);

  h.setRequest(async () => h.setFullscreen(h.container));
  h.setFullscreen(null);
  finishOldExit();
  await cleanup;
  await settle();
  assert.equal(h.requests, 2);
  assert.equal(h.exits, 1);
  assert.equal(h.fullscreenElement, h.container);
  assert.equal(h.hint.hidden, true);

  await h.control.exit(h.room);
  assert.equal(h.exits, 1);
  assert.equal(h.fullscreenElement, h.container);
});

test('stale start cleanup leaves unrelated fullscreen and cancelled queued starts alone', async () => {
  const h = makeControls({ active: false });
  const newer = {};
  const unrelated = {};
  let resolveOld;
  h.setRequest(() => new Promise(resolve => { resolveOld = resolve; }));

  h.control.enter(h.room);
  const cleanup = h.control.exit(h.room);
  h.control.activate(newer);
  h.control.enter(newer);
  await h.control.exit(newer);
  h.setFullscreen(unrelated);
  resolveOld();
  await cleanup;
  assert.equal(h.requests, 1);
  assert.equal(h.exits, 0);
  assert.equal(h.fullscreenElement, unrelated);
  assert.equal(h.hint.hidden, true);
});
