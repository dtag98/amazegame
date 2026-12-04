import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createLobbyFlow } from '../client/src/lobbies.js';

const consented = 4000;
const interrupted = 1006;
const caught = 'You were caught.';

function makeDocument() {
  const elements = new Map();

  function createElement() {
    let click;
    return {
      children: [],
      dataset: {},
      textContent: '',
      get firstElementChild() { return this.children[0]; },
      get lastElementChild() { return this.children.at(-1); },
      append(...elements) {
        for (const element of elements) {
          element.parent = this;
          this.children.push(element);
        }
      },
      remove() {
        this.parent.children = this.parent.children.filter(child => child !== this);
        this.parent = undefined;
      },
      replaceChildren() { this.children = []; },
      contains(element) { return this === element || this.children.some(child => child.contains(element)); },
      setAttribute() {},
      focus() { document.activeElement = this; },
      addEventListener(type, listener) { if (type === 'click') click = listener; },
      click() { if (!this.disabled) return click(); },
    };
  }

  const document = {
    createElement,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, createElement());
      return elements.get(id);
    },
  };
  document.getElementById('lobby-browser').hidden = true;
  document.getElementById('waiting-lobby').hidden = true;
  return document;
}

function makeRoom(sessionId) {
  const handlers = new Map();
  const leaveResolvers = [];
  let onLeave;
  let onStateChange;
  return {
    sessionId,
    connection: { isOpen: true },
    state: {
      phase: 'waiting', hostId: sessionId, capacity: 16, lobbyName: 'Test lobby',
      players: new Map([[sessionId, { username: sessionId }]]),
    },
    messages: [],
    leaveCalls: [],
    onMessage(type, callback) {
      handlers.set(type, callback);
      return () => handlers.delete(type);
    },
    onLeave(callback) { onLeave = callback; },
    onStateChange(callback) { onStateChange = callback; },
    send(type, payload) { this.messages.push({ type, payload }); },
    receive(type, payload) { handlers.get(type)?.(payload); },
    publish(phase) {
      this.state.phase = phase;
      onStateChange(this.state);
    },
    leave(consented = true) {
      this.leaveCalls.push(consented);
      return new Promise(resolve => leaveResolvers.push(resolve));
    },
    acknowledgeLeave(code) {
      this.connection.isOpen = false;
      onLeave(code);
      for (const resolve of leaveResolvers.splice(0)) resolve(code);
    },
  };
}

function makeFlow(t, timing = {}) {
  const document = makeDocument();
  globalThis.document = document;
  const first = makeRoom('first');
  const second = makeRoom('second');
  const directories = [];
  const started = [];
  const startGestures = [];
  const cancelledStarts = [];
  const closedRooms = [];
  let createCalls = 0;
  const joinOrder = [];
  let closed = 0;
  let accountReturns = 0;
  const status = document.getElementById('status');
  const browser = document.getElementById('lobby-browser');
  const waiting = document.getElementById('waiting-lobby');
  const create = document.getElementById('create-lobby');
  const start = document.getElementById('start-lobby');
  const leave = document.getElementById('leave-lobby');
  const list = document.getElementById('lobby-list');
  const flow = createLobbyFlow({
    client: {
      async joinOrCreate(roomName) {
        assert.equal(roomName, 'lobby-directory');
        const directory = makeRoom('directory');
        directories.push(directory);
        return directory;
      },
      async create() {
        joinOrder.push('create request');
        return [first, second][createCalls++];
      },
      async joinById(id) {
        assert.equal(id, 'test-lobby');
        return first;
      },
    },
    timing: {
      leaveTimeoutMs: 650,
      recoveryTimeoutMs: 1500,
      membershipPollMs: 10,
      directoryTimeoutMs: 650,
      ...timing,
    },
    status,
    onAudioGesture() { joinOrder.push('audio gesture'); },
    onStartGesture(room) {
      startGestures.push({ room, sent: room.messages.filter(({ type }) => type === 'lobby:start').length });
      return () => cancelledStarts.push(room);
    },
    onAccount() { accountReturns++; },
    onStart(room) { started.push(room); },
    onGameClosed(room) { closed++; closedRooms.push(room); },
  });
  t.after(() => {
    flow.close();
    delete globalThis.document;
  });

  return {
    create, start, leave, list, flow, first, second, started, status, browser, waiting, directories, joinOrder,
    startGestures, cancelledStarts, closedRooms,
    get createCalls() { return createCalls; },
    get closed() { return closed; },
    get accountReturns() { return accountReturns; },
    async startFirstMatch() {
      await flow.open();
      await create.click();
      start.click();
      first.publish('started');
      assert.deepEqual(started, [first]);
    },
    assertLobbyBlocked() {
      assert.equal(browser.hidden, true);
      assert.equal(waiting.hidden, true);
      assert.equal(create.disabled, true);
    },
    assertCaughtAndReturned(expectedAccountReturns = 0) {
      assert.equal(browser.hidden, false);
      assert.equal(waiting.hidden, true);
      assert.equal(create.disabled, false);
      assert.equal(status.textContent, caught);
      assert.equal(closed, 1);
      assert.equal(accountReturns, expectedAccountReturns);
    },
  };
}

test('match audio is unlocked from the lobby click before the create request', async t => {
  const flow = makeFlow(t);
  await flow.startFirstMatch();
  assert.deepEqual(flow.joinOrder, ['audio gesture', 'create request']);
});

test('a host gesture runs before the start request and transfers to the game on server confirmation', async t => {
  const h = makeFlow(t);
  await h.flow.open();
  await h.create.click();
  h.start.click();
  h.start.click();
  assert.deepEqual(h.startGestures, [{ room: h.first, sent: 0 }]);
  assert.deepEqual(h.started, []);
  assert.equal(h.waiting.hidden, false);

  h.first.publish('started');
  h.first.publish('started');
  h.first.publish('round-over');
  h.first.publish('started');
  assert.deepEqual(h.started, [h.first]);
  assert.equal(h.waiting.hidden, true);
  h.flow.leaveMatch(h.first);
  assert.deepEqual(h.cancelledStarts, []);
  assert.deepEqual(h.closedRooms, [h.first]);
  h.first.acknowledgeLeave(consented);
});

test('guests enter once when the started room includes their local player', async t => {
  const h = makeFlow(t);
  const { first } = h;
  first.state.hostId = 'host';
  const local = first.state.players.get(first.sessionId);
  first.state.players.delete(first.sessionId);
  first.state.players.set('host', { username: 'Host' });
  await h.flow.open();
  h.directories[0].receive('lobbies', [{ id: 'test-lobby', name: 'Lobby', host: 'Host', count: 1, capacity: 16 }]);
  await h.list.firstElementChild.lastElementChild.click();
  first.publish('started');
  assert.deepEqual(h.started, []);

  first.state.players.set(first.sessionId, local);
  first.publish('started');
  first.publish('started');
  assert.deepEqual(h.started, [first]);
  assert.deepEqual(h.startGestures, []);
  assert.equal(h.browser.hidden, true);
});

test('a rejected or abandoned host start cancels only its pending gesture', async t => {
  const h = makeFlow(t);
  await h.flow.open();
  await h.create.click();
  h.start.click();
  h.first.receive('lobby:error', 'Could not start the maze.');
  assert.deepEqual(h.cancelledStarts, [h.first]);
  assert.equal(h.start.disabled, false);

  h.start.click();
  h.leave.click();
  h.first.publish('started');
  assert.deepEqual(h.cancelledStarts, [h.first, h.first]);
  assert.deepEqual(h.started, []);
  assert.deepEqual(h.closedRooms, []);
  h.first.acknowledgeLeave(consented);
});

function membershipRequests(directory) {
  return directory.messages.filter(({ type }) => type === 'membership:request');
}

async function until(predicate, message) {
  const deadline = performance.now() + 1000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, message);
    await delay(2);
  }
}

async function membershipRequest(directory, number = 1) {
  await until(() => membershipRequests(directory).length >= number, 'Expected a membership request');
  return membershipRequests(directory)[number - 1].payload.requestId;
}

function reportMembership(directory, requestId, inGame) {
  directory.receive('membership:status', { requestId, inGame });
}

test('a consented catch leaves only once and allows another match without polling', async t => {
  const h = makeFlow(t);
  await h.startFirstMatch();
  const { first, second, flow } = h;
  assert.equal(first.messages.filter(({ type }) => type === 'lobby:start').length, 1);

  flow.leaveMatch(first, caught);
  flow.leaveMatch(first, caught);
  first.publish('waiting');
  await h.create.click();
  assert.deepEqual(first.leaveCalls, [true]);
  assert.equal(h.closed, 1);
  assert.equal(h.createCalls, 1);
  h.assertLobbyBlocked();

  first.acknowledgeLeave(consented);
  first.acknowledgeLeave(consented);
  first.publish('started');
  await until(() => !h.browser.hidden, 'Expected Waiting Lobbies after consented leave');
  h.assertCaughtAndReturned();
  assert.equal(membershipRequests(h.directories[0]).length, 0);

  await h.create.click();
  assert.equal(h.waiting.hidden, false);
  assert.equal(h.status.textContent, '');
  h.start.click();
  second.publish('started');
  flow.leaveMatch(first, caught);
  first.publish('started');
  assert.deepEqual(h.started, [first, second]);
  assert.equal(h.createCalls, 2);
  assert.equal(second.messages.filter(({ type }) => type === 'lobby:start').length, 1);
  assert.deepEqual(second.leaveCalls, []);
  assert.equal(h.closed, 1);
});

test('an interrupted capture waits for proof that game membership is released', async t => {
  const h = makeFlow(t);
  await h.startFirstMatch();
  const [directory] = h.directories;
  h.flow.leaveMatch(h.first, caught);
  h.first.acknowledgeLeave(interrupted);

  const firstRequest = await membershipRequest(directory);
  reportMembership(directory, firstRequest, true);
  const secondRequest = await membershipRequest(directory, 2);
  reportMembership(directory, `stale-${secondRequest}`, false);
  await h.create.click();
  assert.equal(h.createCalls, 1);
  h.assertLobbyBlocked();

  reportMembership(directory, secondRequest, false);
  await until(() => !h.browser.hidden, 'Expected Waiting Lobbies after membership release');
  h.assertCaughtAndReturned();
});

test('a directory that closes during catch recovery is replaced before admission resumes', async t => {
  const h = makeFlow(t);
  await h.startFirstMatch();
  const [oldDirectory] = h.directories;
  h.flow.leaveMatch(h.first, caught);
  h.first.acknowledgeLeave(interrupted);

  const oldRequest = await membershipRequest(oldDirectory);
  oldDirectory.acknowledgeLeave(interrupted);
  await until(() => h.directories.length === 2, 'Expected directory reconnection');
  const directory = h.directories[1];
  const newRequest = await membershipRequest(directory);
  reportMembership(oldDirectory, oldRequest, false);
  h.assertLobbyBlocked();

  reportMembership(directory, newRequest, false);
  await until(() => !h.browser.hidden, 'Expected Waiting Lobbies after reconnecting');
  h.assertCaughtAndReturned();
});

test('a directory that closes just after a consented catch reconnects without a membership check', async t => {
  const h = makeFlow(t);
  await h.startFirstMatch();
  const [oldDirectory] = h.directories;
  h.flow.leaveMatch(h.first, caught);
  h.first.acknowledgeLeave(consented);
  await until(() => !h.browser.hidden, 'Expected Waiting Lobbies after consented leave');
  h.assertCaughtAndReturned();

  oldDirectory.acknowledgeLeave(interrupted);
  h.assertLobbyBlocked();
  await until(() => h.directories.length === 2 && !h.browser.hidden, 'Expected a replacement directory');
  h.assertCaughtAndReturned();
  for (const directory of h.directories) assert.equal(membershipRequests(directory).length, 0);
});

test('a stalled consented leave forces a local close and still confirms membership', async t => {
  const h = makeFlow(t, { leaveTimeoutMs: 20 });
  await h.startFirstMatch();
  const [directory] = h.directories;
  h.flow.leaveMatch(h.first, caught);
  assert.deepEqual(h.first.leaveCalls, [true]);
  await until(() => h.first.leaveCalls.includes(false), 'Expected a forced local close');
  h.assertLobbyBlocked();

  const requestId = await membershipRequest(directory);
  h.assertLobbyBlocked();
  h.first.acknowledgeLeave(consented);
  h.assertLobbyBlocked();
  reportMembership(directory, requestId, false);
  await until(() => !h.browser.hidden, 'Expected Waiting Lobbies after membership release');
  h.assertCaughtAndReturned();
  assert.deepEqual(h.first.leaveCalls, [true, false]);
});

test('a membership timeout keeps admission blocked until a manual Connect confirms release', async t => {
  const h = makeFlow(t, { recoveryTimeoutMs: 170 });
  await h.startFirstMatch();
  const [directory] = h.directories;
  h.flow.leaveMatch(h.first, caught);
  h.first.acknowledgeLeave(interrupted);

  const firstRequest = await membershipRequest(directory);
  reportMembership(directory, firstRequest, true);
  await until(() => h.accountReturns === 1, 'Expected membership recovery to time out');
  h.assertLobbyBlocked();
  assert.match(h.status.textContent, /You were caught\. Connect/);

  const requestCount = membershipRequests(directory).length;
  const reopening = h.flow.open();
  const retryRequest = await membershipRequest(directory, requestCount + 1);
  assert.notEqual(retryRequest, firstRequest);
  reportMembership(directory, firstRequest, false);
  await h.create.click();
  assert.equal(h.createCalls, 1);
  h.assertLobbyBlocked();

  reportMembership(directory, retryRequest, false);
  assert.equal(await reopening, true);
  h.assertCaughtAndReturned(1);
});

test('logout during a pending catch forces the socket closed and cancels recovery', async t => {
  const h = makeFlow(t, { leaveTimeoutMs: 20 });
  await h.startFirstMatch();
  const [directory] = h.directories;
  h.flow.leaveMatch(h.first, caught);
  h.flow.close();
  assert.deepEqual(h.first.leaveCalls, [true, false]);
  assert.equal(directory.leaveCalls.length, 1);
  const statusAfterLogout = h.status.textContent;

  h.first.acknowledgeLeave(interrupted);
  directory.acknowledgeLeave(consented);
  await delay(60);
  assert.equal(h.directories.length, 1);
  assert.deepEqual(h.first.leaveCalls, [true, false]);
  assert.equal(membershipRequests(directory).length, 0);
  assert.equal(h.status.textContent, statusAfterLogout);
  assert.equal(h.closed, 1);
  assert.equal(h.browser.hidden, true);
  assert.equal(h.waiting.hidden, true);
});
