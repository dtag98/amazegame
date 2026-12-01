import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createGameFullscreen } from '../client/src/game-fullscreen.js';

function makeControls({ supported = true } = {}) {
  const document = Object.assign(new EventTarget(), { fullscreenEnabled: supported, fullscreenElement: null });
  const container = { ownerDocument: document };
  const button = Object.assign(new EventTarget(), {
    textContent: '',
    click() { if (!this.disabled && !this.hidden) this.dispatchEvent(new Event('click')); },
  });
  const status = { textContent: '' };
  let requests = 0;
  let exits = 0;

  function setFullscreen(element) {
    document.fullscreenElement = element;
    document.dispatchEvent(new Event('fullscreenchange'));
  }

  let request = async () => setFullscreen(container);
  if (supported) {
    container.requestFullscreen = () => {
      requests++;
      return request();
    };
    document.exitFullscreen = async () => {
      exits++;
      setFullscreen(null);
    };
  }

  return {
    container, button, status, setFullscreen,
    get fullscreenElement() { return document.fullscreenElement; },
    get requests() { return requests; },
    get exits() { return exits; },
    setRequest(handler) { request = handler; },
    control: createGameFullscreen({ container, button, status }),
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
  h.setFullscreen(h.container);
  assert.equal(h.button.textContent, 'Exit Fullscreen');
  await h.control.exit();
  assert.equal(h.fullscreenElement, null);
  assert.equal(h.button.textContent, 'Fullscreen');
  assert.equal(h.exits, 1);

  const unrelated = {};
  h.setFullscreen(unrelated);
  assert.equal(h.button.textContent, 'Fullscreen');
  await h.control.exit();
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

  const exit = h.control.exit();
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

  const exit = h.control.exit();
  rejectRequest(new Error('Browser denied the old request.'));
  await exit;
  await settle();
  assert.equal(h.status.textContent, '');
  assert.equal(h.button.textContent, 'Fullscreen');

  h.setRequest(async () => h.setFullscreen(h.container));
  h.button.click();
  await settle();
  assert.equal(h.requests, 2);
  assert.equal(h.fullscreenElement, h.container);
});
