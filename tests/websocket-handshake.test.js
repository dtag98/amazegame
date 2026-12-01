import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const gameDirectory = new URL('../server/game/', import.meta.url);
const requireGame = createRequire(new URL('package.json', gameDirectory));
const jwt = requireGame('jsonwebtoken');
const { Protocol } = requireGame('@colyseus/core');
const requireTransport = createRequire(requireGame.resolve('@colyseus/ws-transport'));
const WebSocket = requireTransport('ws');

function openHandshake(url, { origin, token }) {
  const socket = new WebSocket(url, {
    origin,
    headers: token === undefined ? {} : { Cookie: `session=${token}` },
    handshakeTimeout: 3000,
  });

  return new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve({ status: response.statusCode });
      socket.terminate();
    });
    socket.once('upgrade', response => {
      // Register before the first room frame can arrive.
      const firstMessage = once(socket, 'message', { signal: AbortSignal.timeout(3000) });
      firstMessage.catch(() => {});
      resolve({ status: response.statusCode, socket, firstMessage });
    });
  });
}

test('Colyseus authenticates the WebSocket upgrade', { timeout: 35_000 }, async t => {
  const keyDirectory = await mkdtemp(join(tmpdir(), 'amazegame-handshake-'));
  t.after(() => rm(keyDirectory, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPath = join(keyDirectory, 'public.pem');
  await writeFile(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }));

  const origin = 'http://localhost:8080';
  const env = { ...process.env, PORT: '0', RENDER_EXTERNAL_URL: `${origin}/`, JWT_PUBLIC_KEY: publicKeyPath };
  delete env.JWT_SECRET;
  delete env.PUBLIC_ORIGIN;
  const launcher = join(keyDirectory, 'start.mjs');
  const readyFile = join(keyDirectory, 'port.txt');
  await writeFile(launcher, `
    import { writeFile } from 'node:fs/promises';
    import { gameServerReady, httpServer } from ${JSON.stringify(new URL('index.js', gameDirectory).href)};
    await gameServerReady;
    await writeFile(${JSON.stringify(readyFile)}, String(httpServer.address().port));
  `);
  const server = spawn(process.execPath, [launcher], { cwd: fileURLToPath(gameDirectory), env, stdio: ['ignore', 'ignore', 'inherit'] });
  const serverExit = once(server, 'exit');
  t.after(async () => {
    server.kill();
    await serverExit;
  });
  async function readPort() {
    for (let tries = 0; tries < 120; tries++) {
      const port = Number(await readFile(readyFile, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      }));
      if (Number.isInteger(port) && port > 0) return port;
      await delay(100);
    }
    throw new Error('Game server did not report its port.');
  }
  const port = await Promise.race([
    readPort(),
    serverExit.then(([code]) => { throw new Error(`Game server exited before listening (${code}).`); }),
  ]);

  function sign(overrides = {}, key = privateKey) {
    return jwt.sign({ sub: 'test-account', username: 'test-player', ...overrides }, key, {
      algorithm: 'RS256',
      issuer: 'amazegame-auth',
      audience: 'amazegame',
      ...(Object.hasOwn(overrides, 'exp') ? {} : { expiresIn: '5m' }),
    });
  }

  const validToken = sign();
  const response = await fetch(`http://127.0.0.1:${port}/colyseus/matchmake/joinOrCreate/game`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: `session=${validToken}`, 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, 200);
  const reservation = await response.json();
  assert.ok(reservation.room?.roomId, JSON.stringify(reservation));
  const { processId, roomId } = reservation.room;
  const url = `ws://127.0.0.1:${port}/colyseus/${processId}/${roomId}?sessionId=${reservation.sessionId}`;

  const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  for (const [name, options] of [
    ['missing session cookie', {}],
    ['malformed session JWT', { token: 'invalid' }],
    ['expired session JWT', { token: sign({ exp: Math.floor(Date.now() / 1000) - 60 }) }],
    ['session JWT without expiry', { token: jwt.sign(
      { sub: 'test-account', username: 'test-player' },
      privateKey,
      { algorithm: 'RS256', issuer: 'amazegame-auth', audience: 'amazegame' },
    ) }],
    ['invalid signature', { token: sign({}, otherKey) }],
    ['unexpected signing algorithm', { token: jwt.sign(
      { sub: 'test-account', username: 'test-player' },
      privateKey,
      { algorithm: 'RS384', issuer: 'amazegame-auth', audience: 'amazegame', expiresIn: '5m' },
    ) }],
    ['disallowed origin', { token: validToken, origin: 'https://other.example' }],
  ]) {
    await t.test(`rejects ${name} before switching protocols`, async testContext => {
      const result = await openHandshake(url, { origin, ...options });
      testContext.after(() => result.socket?.terminate());
      assert.equal(result.status, 401);
    });
  }

  await t.test('accepts a valid JWT and joins the reserved room', async testContext => {
    const { status, socket, firstMessage } = await openHandshake(url, { origin, token: validToken });
    testContext.after(() => socket?.terminate());
    assert.equal(status, 101);
    const [frame] = await firstMessage;
    assert.equal(frame[0], Protocol.JOIN_ROOM);
  });

  await t.test('lobby rules hold across authenticated Colyseus connections', async context => {
    const requireClient = createRequire(new URL('../client/package.json', import.meta.url));
    const nativeSocket = globalThis.WebSocket;
    let Client;
    try {
      // The Node SDK needs the ws implementation to attach Cookie and Origin.
      globalThis.WebSocket = WebSocket;
      ({ Client } = requireClient('colyseus.js'));
    } finally {
      globalThis.WebSocket = nativeSocket;
    }
    const endpoint = `http://127.0.0.1:${port}/colyseus`;
    const headersFor = name => ({ Origin: origin, Cookie: `session=${sign({ sub: name, username: name })}` });
    const player = name => new Client(endpoint, { headers: headersFor(name) });
    const connections = [];
    context.after(() => Promise.allSettled(connections.filter(room => room.connection?.isOpen).map(room => room.leave())));
    const track = async pending => {
      const room = await pending;
      connections.push(room);
      room.onMessage('lobby:error', () => {});
      return room;
    };
    async function until(predicate) {
      for (let tries = 0; tries < 150; tries++) {
        if (predicate()) return;
        await delay(20);
      }
      assert.fail('Expected a live lobby or gameplay update.');
    }

    const spectator = await track(player('spectator').joinOrCreate('lobby-directory'));
    let lobbies;
    spectator.onMessage('lobbies', snapshot => { lobbies = snapshot; });
    spectator.send('lobbies:request');
    await until(() => lobbies?.length === 0);
    assert.deepEqual(lobbies, []);

    const host = await track(player('host').create('game'));
    const guest = await track(player('guest').joinById(host.roomId));
    await until(() => host.state.players?.size === 2 && guest.state.players?.size === 2);
    assert.equal(guest.state.hostId, host.sessionId);
    const deniedStart = new Promise(resolve => guest.onMessage('lobby:error', resolve));
    guest.send('lobby:start');
    assert.match(await deniedStart, /Only the host/);
    assert.equal(guest.state.phase, 'waiting');

    const reserve = await fetch(`${endpoint}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { ...headersFor('late'), 'Content-Type': 'application/json' }, body: '{}',
    }).then(response => response.json());
    assert.ok(reserve.sessionId);
    const before = [host.roomId, guest.roomId];
    host.send('lobby:start');
    host.send('lobby:start');
    await until(() => host.state.phase === 'started' && guest.state.phase === 'started'
      && !lobbies.some(lobby => lobby.id === host.roomId));
    assert.deepEqual([host.roomId, guest.roomId], before);
    assert.equal(before[0], before[1]);
    await assert.rejects(player('late').consumeSeatReservation(reserve), /no longer waiting/);
    await assert.rejects(player('late').joinById(host.roomId));
    host.send('move', { dx: 1, dz: 0 });
    guest.send('move', { dx: 0, dz: 1 });
    await until(() => guest.state.players.get(host.sessionId)?.x > 0
      && host.state.players.get(guest.sessionId)?.z > 0);

    const left = await track(player('left').create('game'));
    const right = await track(player('right').create('game'));
    const racing = await Promise.allSettled([
      track(player('same_account').joinById(left.roomId)),
      track(player('same_account').joinById(right.roomId)),
    ]);
    assert.equal(racing.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(racing.find(result => result.status === 'rejected').reason.message, /already in a lobby/);
    const joined = racing.find(result => result.status === 'fulfilled').value;
    const originalHost = joined.roomId === left.roomId ? left : right;
    const newerGuest = await track(player('newer_guest').joinById(joined.roomId));
    await originalHost.leave();
    await until(() => joined.state.hostId === joined.sessionId && newerGuest.state.hostId === joined.sessionId);
    await newerGuest.leave();
    const departedId = joined.roomId;
    joined.connection.close();
    await until(() => !lobbies.some(lobby => lobby.id === departedId));
    const refreshed = await track(player('same_account').create('game'));
    refreshed.send('lobby:start');
    await until(() => refreshed.state.phase === 'started');

    const duplicate = await Promise.allSettled([
      track(player('creator').create('game')), track(player('creator').create('game')),
    ]);
    assert.equal(duplicate.filter(result => result.status === 'fulfilled').length, 1);
    const full = duplicate.find(result => result.status === 'fulfilled').value;
    const fillers = [];
    for (let i = 1; i < 15; i++) fillers.push(await track(player(`filler_${i}`).joinById(full.roomId)));
    const contenders = await Promise.allSettled([
      track(player('contender_a').joinById(full.roomId)), track(player('contender_b').joinById(full.roomId)),
    ]);
    assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
    const listing = () => lobbies.find(lobby => lobby.id === full.roomId);
    await until(() => listing()?.count === 16 && listing().capacity === 16);
    assert.equal(full.state.phase, 'waiting');
    await fillers[0].leave();
    await until(() => listing()?.count === 15);
    full.send('lobby:start');
    await until(() => !listing());
  });
});
