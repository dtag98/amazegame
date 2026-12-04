import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { layout } from '../shared/maze/layout.js';
import { createMaze, dimensions } from '../shared/maze/maze.js';
import { stepModes } from '../shared/maze/movement-audio.js';
import { shotgunCooldownMs } from '../shared/maze/shotgun.js';
import { createVoiceReceiver, liveFrameBytes, readLiveFrame, sendVoiceClip } from '../shared/maze/voice-wire.js';

const gameDirectory = new URL('../server/game/', import.meta.url);
const requireGame = createRequire(new URL('package.json', gameDirectory));
const jwt = requireGame('jsonwebtoken');
const { Protocol } = requireGame('@colyseus/core');
const coreManifest = new URL('../package.json', pathToFileURL(requireGame.resolve('@colyseus/core')));
const coreModule = new URL(requireGame(fileURLToPath(coreManifest)).exports['.'].import, coreManifest);
const requireTransport = createRequire(requireGame.resolve('@colyseus/ws-transport'));
const WebSocket = requireTransport('ws');
const maze = createMaze(layout);
const radius = dimensions.playerRadius;
const shotgunnerId = '663eecf7-f1c0-4be6-964e-9caccf133046';
const positionOf = ({ x, z }) => ({ x, z });
const distanceFrom = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const spawnKey = ({ x, z }) => `${x},${z}`;
const directions = [
  { dx: 0, dz: -1, yaw: 0 },
  { dx: 1, dz: 0, yaw: -Math.PI / 2 },
  { dx: 0, dz: 1, yaw: Math.PI },
  { dx: -1, dz: 0, yaw: Math.PI / 2 },
];

function nearestWall(position) {
  return directions.map(direction => {
    const { dx, dz } = direction;
    let distance = 0;
    while (maze.canOccupy(position.x + dx * distance, position.z + dz * distance, radius)) {
      distance += 0.025;
    }
    return { ...direction, distance };
  }).reduce((nearest, wall) => wall.distance < nearest.distance ? wall : nearest);
}

function movementHeading(spawn, peer) {
  const awayFromPeer = directions.find(({ dx, dz }) => {
    const next = { x: spawn.x + dx * maze.spacing, z: spawn.z + dz * maze.spacing };
    return distanceFrom(next, peer) > radius * 2 && maze.hasClearSegment(spawn, next, radius);
  });
  // A dead-end spawn can follow its peer out once the other player moves away.
  return awayFromPeer?.yaw ?? spawn.yaw;
}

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

test('Colyseus authenticates the WebSocket upgrade', { timeout: 45_000 }, async t => {
  const keyDirectory = await mkdtemp(join(tmpdir(), 'amazegame-handshake-'));
  t.after(() => rm(keyDirectory, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPath = join(keyDirectory, 'public.pem');
  await writeFile(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }));

  const origin = 'http://localhost:8080';
  const env = {
    ...process.env, PORT: '0', RENDER_EXTERNAL_URL: `${origin}/`, JWT_PUBLIC_KEY: publicKeyPath,
    DEV_ACCOUNT_IDS: 'developer', SHOTGUNNER_ACCOUNT_ID: shotgunnerId,
  };
  delete env.JWT_SECRET;
  delete env.PUBLIC_ORIGIN;
  const launcher = join(keyDirectory, 'start.mjs');
  const readyFile = join(keyDirectory, 'port.txt');
  await writeFile(launcher, `
    import { writeFile } from 'node:fs/promises';
    import { gameServerReady, httpServer } from ${JSON.stringify(new URL('index.js', gameDirectory).href)};
    import { matchMaker } from ${JSON.stringify(coreModule.href)};
    import { sprintSettings } from ${JSON.stringify(new URL('../shared/maze/sprint.js', import.meta.url).href)};
    import { createRoundProgression } from ${JSON.stringify(new URL('../shared/maze/round-progression.js', import.meta.url).href)};
    await gameServerReady;
    process.on('message', ({ roomId, sessionId, capture, failPlacement, playVoice, movementScene, chaseFrom,
      mimicState = 'chasing', finishRound, bypassGrace, safeSurvivor, shotgunPositions }) => {
      const room = matchMaker.getLocalRoomById(roomId);
      if (shotgunPositions) {
        for (const [id, position] of shotgunPositions) {
          Object.assign(room.state.players.get(id), position);
        }
        return;
      }
      if (finishRound) {
        for (const { player } of room.matchPlayers.values()) room.markCaught(player);
        return;
      }
      if (movementScene) {
        for (const [id, position] of movementScene.players) {
          const controls = room.matchPlayers.get(id);
          Object.assign(controls.player, position);
          controls.expiresAt = 0;
          if (id === movementScene.exhaustedId) {
            controls.sprint.update(sprintSettings.sprintDuration, true, () => true);
          }
        }
        Object.assign(room.enemy.position, movementScene.mimic);
        room.enemy.setFrozen(true);
        return;
      }
      if (playVoice) {
        const host = room.state.players.get(sessionId);
        Object.assign(room.enemy.position, { x: host.x, z: host.z });
        for (const { player } of room.matchPlayers.values()) Object.assign(player, { x: host.x, z: host.z });
        const random = Math.random;
        const now = performance.now();
        try {
          Math.random = () => 0;
          const mimic = { position: room.enemy.position, state: 'trusted' };
          room.voice.update(mimic, now);
          room.voice.update(mimic, now + 4000);
        } finally {
          Math.random = random;
        }
        return;
      }
      if (failPlacement) {
        const startMatch = room.startMatch;
        room.startMatch = function (client) {
          this.startMatch = startMatch;
          const random = Math.random;
          Math.random = () => { throw new Error('Forced placement failure for test.'); };
          try {
            startMatch.call(this, client);
          } finally {
            Math.random = random;
          }
        };
        process.send({ placementFailureReady: roomId });
        return;
      }
      if (capture) {
        if (safeSurvivor) Object.assign(room.state.players.get(safeSurvivor.id), safeSurvivor.position);
        if (bypassGrace) {
          room.progression = createRoundProgression(room.matchPlayers.size, performance.now(), 0);
          room.updateProgression(performance.now());
        }
        room.enemy.automatic();
        return;
      }
      // Choose the real mimic's target without relying on random routing or timing.
      const target = room.state.players.get(sessionId);
      room.enemy.setFrozen(false);
      Object.assign(room.enemy.position, { x: target.x, z: target.z });
      room.enemy.forceState('approaching');
      room.enemy.update(0, [target]);
      if (chaseFrom) Object.assign(room.enemy.position, chaseFrom);
      room.enemy.forceState(mimicState);
    });
    await writeFile(${JSON.stringify(readyFile)}, String(httpServer.address().port));
  `);
  const server = spawn(process.execPath, [launcher], {
    cwd: fileURLToPath(gameDirectory), env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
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
    const headersFor = (name, id = name) => ({ Origin: origin, Cookie: `session=${sign({ sub: id, username: name })}` });
    const player = (name, id) => new Client(endpoint, { headers: headersFor(name, id) });
    const connections = [];
    context.after(() => Promise.allSettled(connections.filter(room => room.connection?.isOpen).map(room => room.leave())));
    const track = async pending => {
      const room = await pending;
      connections.push(room);
      room.onMessage('lobby:error', () => {});
      return room;
    };
    const sendInput = (room, fields) => room.send('maze:input', {
      forward: 0, strafe: 0, sprint: false, yaw: 0, pitch: 0, ...fields,
    });
    const playerState = (viewer, subject = viewer) => viewer.state.players?.get(subject.sessionId);
    const hasChaseMusic = (viewer, subject = viewer) => playerState(viewer, subject)?.chaseMusic;
    async function until(predicate) {
      for (let tries = 0; tries < 150; tries++) {
        if (predicate()) return;
        await delay(20);
      }
      assert.fail('Expected a live lobby or gameplay update.');
    }

    let nextRequestId = 0;
    function watchMembership(room) {
      const responses = [];
      room.onMessage('membership:status', data => responses.push(data));
      return {
        responses,
        async request(extra = {}) {
          const requestId = ++nextRequestId;
          room.send('membership:request', { ...extra, requestId });
          await until(() => responses.some(reply => reply.requestId === requestId));
          const reply = responses.find(response => response.requestId === requestId);
          assert.deepEqual(reply, { requestId, inGame: reply.inGame });
          assert.equal(typeof reply.inGame, 'boolean');
          return reply.inGame;
        },
      };
    }

    const spectator = await track(player('spectator').joinOrCreate('lobby-directory'));
    const hostDirectory = await track(player('host').joinOrCreate('lobby-directory'));
    const guestDirectory = await track(player('guest').joinOrCreate('lobby-directory'));
    assert.equal(hostDirectory.roomId, spectator.roomId);
    assert.equal(guestDirectory.roomId, spectator.roomId);
    let lobbies;
    spectator.onMessage('lobbies', snapshot => { lobbies = snapshot; });
    hostDirectory.onMessage('lobbies', () => {});
    guestDirectory.onMessage('lobbies', () => {});
    const spectatorMembership = watchMembership(spectator);
    const hostMembership = watchMembership(hostDirectory);
    const guestMembership = watchMembership(guestDirectory);
    spectator.send('lobbies:request');
    await until(() => lobbies?.length === 0);
    assert.deepEqual(lobbies, []);
    assert.equal(await hostMembership.request(), false);

    const host = await track(player('host').create('game'));
    const guest = await track(player('guest').joinById(host.roomId));
    await until(() => host.state.players?.size === 2 && guest.state.players?.size === 2);
    assert.equal(await hostMembership.request(), true);
    assert.equal(await guestMembership.request(), true);
    for (const requestId of [0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      spectator.send('membership:request', { requestId });
    }
    assert.equal(await spectatorMembership.request({ sub: 'host', sessionId: host.sessionId }), false);
    assert.equal(spectatorMembership.responses.length, 1);
    assert.equal(guest.state.hostId, host.sessionId);
    const deniedStart = new Promise(resolve => guest.onMessage('lobby:error', resolve));
    guest.send('lobby:start');
    assert.match(await deniedStart, /Only the host/);
    assert.equal(guest.state.phase, 'waiting');
    const waitingPosition = positionOf(playerState(guest));
    sendInput(guest, { forward: 1, sprint: true, yaw: 1, pitch: 1 });
    await delay(100);
    assert.deepEqual(positionOf(playerState(host, guest)), waitingPosition);
    assert.equal(playerState(host, guest).pitch, 0);
    assert.equal(playerState(host, guest).stamina, 1);
    assert.equal(host.state.mimic, undefined);

    await until(() => lobbies.some(lobby => lobby.id === host.roomId && lobby.count === 2));
    const waitingPlayers = host.state.players.toJSON();
    const waitingListing = lobbies.find(lobby => lobby.id === host.roomId);
    const fixtureMessages = on(server, 'message', { signal: AbortSignal.timeout(3000) });
    server.send({ roomId: host.roomId, failPlacement: true });
    for await (const [message] of fixtureMessages) {
      if (message?.placementFailureReady === host.roomId) break;
    }
    const placementError = new Promise(resolve => host.onMessage('lobby:error', resolve));
    host.send('lobby:start');
    assert.match(await placementError, /Could not start the maze/);
    await delay(100);
    for (const room of [host, guest]) {
      assert.equal(room.state.phase, 'waiting');
      assert.equal(room.state.mimic, undefined);
      assert.deepEqual(room.state.players.toJSON(), waitingPlayers);
    }
    assert.deepEqual(lobbies.find(lobby => lobby.id === host.roomId), waitingListing);

    const other = await track(player('other_match').create('game'));
    const reserve = await fetch(`${endpoint}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { ...headersFor('late'), 'Content-Type': 'application/json' }, body: '{}',
    }).then(response => response.json());
    assert.ok(reserve.sessionId);
    const before = [host.roomId, guest.roomId];
    host.send('lobby:start');
    host.send('lobby:start');
    await until(() => host.state.phase === 'started' && guest.state.phase === 'started'
      && lobbies.some(lobby => lobby.id === host.roomId && lobby.phase === 'started'));
    assert.deepEqual([host.roomId, guest.roomId], before);
    assert.equal(before[0], before[1]);
    const late = await track(player('late').consumeSeatReservation(reserve));
    await until(() => playerState(late)?.caught);
    assert.equal(playerState(late).capture, undefined);
    const [hostSpawn, guestSpawn] = [playerState(host).toJSON(), playerState(guest).toJSON()];
    assert.notEqual(spawnKey(hostSpawn), spawnKey(guestSpawn));
    for (const spawnPoint of [hostSpawn, guestSpawn]) {
      assert.ok(maze.canOccupy(spawnPoint.x, spawnPoint.z, radius));
      assert.equal(spawnPoint.stamina, 1);
      assert.equal(spawnPoint.pitch, 0);
      assert.equal(spawnPoint.caught, false);
      assert.equal(spawnPoint.stepMode, stepModes.idle);
      assert.equal(spawnPoint.chaseMusic, false);
    }

    other.send('lobby:start');
    await until(() => other.state.phase === 'started' && host.state.mimic && guest.state.mimic);
    const otherSpawn = positionOf(playerState(other));
    const mimicFields = ['x', 'z', 'yaw', 'lookPitch', 'revealed', 'stepMode'];
    await until(() => mimicFields.every(field => host.state.mimic[field] === guest.state.mimic[field]));
    const mimicOrigin = positionOf(host.state.mimic);
    await until(() => distanceFrom(host.state.mimic, mimicOrigin) > 0.1
      && host.state.mimic.stepMode === stepModes.walk);
    assert.deepEqual(positionOf(playerState(host, guest)), positionOf(guestSpawn));
    assert.equal(host.state.players.has(other.sessionId), false);
    assert.equal(other.state.players.has(host.sessionId), false);
    const otherChat = [];
    other.onMessage('chat', message => otherChat.push(message));
    const sameRoomChat = [];
    guest.onMessage('chat', message => sameRoomChat.push(message));
    const spectatorChat = [];
    late.onMessage('chat', message => spectatorChat.push(message));
    host.onMessage('chat', () => {});
    host.send('chat', { message: 'Meet in the maze.' });
    late.send('chat', { message: 'Watching the maze.' });
    await until(() => spectatorChat.length > 0);
    assert.deepEqual(sameRoomChat, []);
    assert.deepEqual(spectatorChat, [{ username: 'late', message: 'Watching the maze.' }]);

    const hostHeading = movementHeading(hostSpawn, guestSpawn);
    const guestHeading = movementHeading(guestSpawn, hostSpawn);
    let sawSprint = false;
    let sawWalk = false;
    await until(() => {
      const hostSeenByGuest = playerState(guest, host);
      const guestSeenByHost = playerState(host, guest);
      sawSprint ||= distanceFrom(hostSeenByGuest, hostSpawn) > 0.2
        && hostSeenByGuest.stamina < 1 && hostSeenByGuest.stepMode === stepModes.fast;
      sawWalk ||= distanceFrom(guestSeenByHost, guestSpawn) > 0.2 && guestSeenByHost.stepMode === stepModes.walk;
      if (!sawSprint || !sawWalk) {
        sendInput(host, { forward: 1, sprint: true, yaw: hostHeading, pitch: 0.3 });
        sendInput(guest, { forward: 1, yaw: guestHeading + 2 * Math.PI, pitch: -10 });
      }
      return sawSprint && sawWalk;
    });
    assert.ok(Math.abs(playerState(guest, host).pitch - 0.3) < 1e-6);
    assert.ok(Math.abs(playerState(host, guest).pitch + Math.PI / 2 - 0.01) < 1e-6);
    assert.ok(Math.abs(Math.cos(playerState(host, guest).yaw) - Math.cos(guestHeading)) < 1e-6);
    assert.deepEqual(positionOf(playerState(other)), otherSpawn);

    await delay(350);
    assert.equal(playerState(guest, host).stepMode, stepModes.idle);
    assert.equal(playerState(host, guest).stepMode, stepModes.idle);
    const stoppedHost = positionOf(playerState(guest, host));
    sendInput(host, { forward: 2, yaw: 1, pitch: 1 });
    sendInput(host, { forward: 1, yaw: 1, pitch: NaN });
    await delay(150);
    assert.deepEqual(positionOf(playerState(guest, host)), stoppedHost);
    assert.ok(Math.abs(playerState(guest, host).pitch - 0.3) < 1e-6);
    sendInput(host, { yaw: 1 });
    await until(() => playerState(guest, host).yaw === 1);
    assert.equal(playerState(guest, host).stepMode, stepModes.idle);

    const readyHost = maze.cellCenter(1, 1);
    const readyGuest = maze.cellCenter(1, 2);
    const parkedMimic = maze.cellCenter(3, 1);
    server.send({
      roomId: host.roomId,
      movementScene: {
        players: [[host.sessionId, readyHost], [guest.sessionId, readyGuest]],
        exhaustedId: host.sessionId,
        mimic: parkedMimic,
      },
    });
    await until(() => distanceFrom(playerState(host), readyHost) < 0.01
      && distanceFrom(playerState(guest), readyGuest) < 0.01
      && distanceFrom(host.state.mimic, parkedMimic) < 0.01
      && distanceFrom(guest.state.mimic, parkedMimic) < 0.01);
    assert.equal(host.state.mimic.stepMode, stepModes.idle);
    assert.equal(guest.state.mimic.stepMode, stepModes.idle);

    async function holdInput(room, input, ticks) {
      for (let tick = 0; tick < ticks; tick++) {
        sendInput(room, input);
        await delay(50);
      }
    }
    const walkWhileExhausted = { forward: 1, sprint: true, yaw: -Math.PI / 2 };
    sendInput(host, walkWhileExhausted);
    await until(() => {
      const hostSeenByGuest = playerState(guest, host);
      return distanceFrom(hostSeenByGuest, readyHost) > 0.1
        && hostSeenByGuest.stamina === 0 && hostSeenByGuest.stepMode === stepModes.walk;
    });
    await holdInput(host, walkWhileExhausted, 10);
    const peerGap = distanceFrom(playerState(guest, host), playerState(guest));
    assert.ok(peerGap >= 2 * radius - 1e-6 && peerGap < 2 * radius + 0.15);
    assert.equal(playerState(guest, host).stepMode, stepModes.idle);
    sendInput(host, { yaw: walkWhileExhausted.yaw });

    const wallOrigin = positionOf(playerState(guest));
    const wall = nearestWall(wallOrigin);
    await holdInput(guest, { forward: 1, sprint: true, yaw: wall.yaw }, 12);
    const wallStop = positionOf(playerState(host, guest));
    assert.ok(maze.canOccupy(wallStop.x, wallStop.z, radius));
    assert.ok(distanceFrom(wallOrigin, wallStop) >= wall.distance - 0.2);
    assert.ok(distanceFrom(wallOrigin, wallStop) <= wall.distance + 0.025);
    assert.ok(!maze.canOccupy(wallStop.x + wall.dx * 0.2, wallStop.z + wall.dz * 0.2, radius));
    assert.equal(playerState(host, guest).stepMode, stepModes.idle);
    assert.ok(playerState(host, guest).stamina > 0);
    sendInput(guest, { forward: 1, strafe: 1, yaw: wall.yaw });
    await until(() => {
      const slidingGuest = playerState(host, guest);
      return slidingGuest.x > wallStop.x + 0.15 && slidingGuest.stepMode === stepModes.walk;
    });
    assert.ok(Math.abs(playerState(host, guest).z - wallStop.z) < radius / 2);
    sendInput(guest, { yaw: wall.yaw });

    const expectChaseMusic = target => until(() => [host, guest].every(viewer =>
      [host, guest].every(subject => hasChaseMusic(viewer, subject) === (subject === target))));

    // The cue follows the authoritative target while the reveal remains shared.
    const chaseFrom = maze.cellCenter(1, 3);
    server.send({ roomId: host.roomId, sessionId: host.sessionId, chaseFrom });
    await until(() => host.state.mimic.stepMode === stepModes.fast
      && guest.state.mimic.stepMode === stepModes.fast);
    await expectChaseMusic(host);
    assert.equal(host.state.mimic.revealed, true);
    assert.equal(guest.state.mimic.revealed, true);
    server.send({ roomId: host.roomId, sessionId: host.sessionId, chaseFrom, mimicState: 'searching' });
    await expectChaseMusic(null);
    await until(() => [host, guest].every(viewer => viewer.state.mimic.stepMode === stepModes.walk));
    assert.equal(host.state.mimic.revealed, true);
    assert.equal(guest.state.mimic.revealed, true);
    server.send({ roomId: host.roomId, sessionId: guest.sessionId });
    await expectChaseMusic(guest);
    assert.equal(guest.state.mimic.stepMode, stepModes.idle);
    server.send({ roomId: host.roomId, sessionId: host.sessionId });
    await expectChaseMusic(host);
    assert.equal(host.state.players.size, 3);
    assert.equal(guest.state.players.size, 3);
    assert.equal(other.state.mimic.revealed, false);
    assert.equal(hasChaseMusic(other), false);
    assert.equal(playerState(other).stepMode, stepModes.idle);
    sendInput(host, { yaw: 0.8, pitch: 0.3 });
    await until(() => Math.abs(playerState(guest, host).pitch - 0.3) < 1e-6);
    server.send({ roomId: host.roomId, capture: true });
    await delay(150);
    assert.equal(playerState(host).caught, false);
    const safePosition = layout.flatMap((line, row) => [...line].flatMap((cell, column) =>
      cell === '.' ? [maze.cellCenter(row, column)] : [])).find(position => distanceFrom(position, playerState(host)) > 18);
    server.send({ roomId: host.roomId, capture: true, bypassGrace: true,
      safeSurvivor: { id: guest.sessionId, position: safePosition } });
    await until(() => playerState(host).caught && playerState(guest, host).caught);
    assert.equal(hasChaseMusic(host), false);
    assert.equal(hasChaseMusic(guest, host), false);
    await until(() => hasChaseMusic(guest));
    assert.equal(playerState(guest, host).stepMode, stepModes.idle);
    assert.equal(playerState(guest).caught, false);
    assert.equal(guest.state.lms, true);
    assert.equal(guest.state.winnerName, 'guest');
    assert.equal(guest.state.stepRange, 4);
    assert.equal(playerState(other).caught, false);
    assert.equal(other.state.phase, 'started');
    assert.deepEqual(positionOf(playerState(other)), otherSpawn);
    const caught = playerState(host);
    const caughtPosition = positionOf(caught);
    const capture = caught.capture.toJSON();
    assert.equal(capture.round, host.state.round);
    assert.equal(capture.playerX, caught.x);
    assert.equal(capture.playerZ, caught.z);
    assert.equal(capture.playerYaw, caught.yaw);
    assert.equal(capture.playerPitch, caught.pitch);
    assert.ok(Number.isFinite(capture.mimicYaw) && Number.isFinite(capture.mimicPitch));
    const capturedMimicPosition = { x: capture.mimicX, z: capture.mimicZ };
    assert.deepEqual(capturedMimicPosition, caughtPosition);
    assert.deepEqual(playerState(guest, host).capture.toJSON(), capture);
    assert.equal(playerState(guest).capture, undefined);
    sendInput(host, { forward: 1, yaw: hostSpawn.yaw });
    host.send('chat', { message: 'This player has already been caught.' });
    await delay(150);
    assert.deepEqual(positionOf(playerState(guest, host)), caughtPosition);
    assert.equal(sameRoomChat.length, 0);
    assert.equal(spectatorChat.at(-1).username, 'host');
    assert.deepEqual(otherChat, []);
    const survivorPosition = positionOf(playerState(guest));
    sendInput(guest, { forward: 1, yaw: wall.yaw + Math.PI });
    await until(() => distanceFrom(playerState(guest), survivorPosition) > 0.1
      && distanceFrom(guest.state.mimic, capturedMimicPosition) > 0.1);
    assert.deepEqual(playerState(guest, host).capture.toJSON(), capture);
    assert.equal(await hostMembership.request(), true);
    await host.leave();
    await until(() => !guest.state.players.has(host.sessionId));
    assert.equal(await hostMembership.request(), false);
    assert.equal(await guestMembership.request(), true);
    assert.equal(guest.state.phase, 'started');
    assert.ok(guest.state.mimic);
    const hostRematch = await track(player('host').create('game'));
    assert.notEqual(hostRematch.roomId, host.roomId);
    assert.equal(await hostMembership.request(), true);
    await until(() => lobbies.some(lobby => lobby.id === hostRematch.roomId));
    hostRematch.connection.close();
    await until(() => !lobbies.some(lobby => lobby.id === hostRematch.roomId));
    assert.equal(await hostMembership.request(), false);
    assert.equal(await guestMembership.request(), true);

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
    full.send('lobby:start');
    await until(() => full.state.phase === 'started' && listing()?.phase === 'started');
    const fullSpawns = [...full.state.players.values()];
    assert.equal(new Set(fullSpawns.map(spawnKey)).size, 16);
    assert.ok(fullSpawns.every(({ x, z }) => maze.canOccupy(x, z, radius)));

    const devDirectory = await track(player('developer').joinOrCreate('lobby-directory'));
    devDirectory.onMessage('lobbies', () => {});
    const capability = room => new Promise(resolve => {
      room.onMessage('dev:capabilities', resolve);
      room.send('dev:capabilities');
    });
    assert.equal(await capability(devDirectory), true);
    assert.equal(await capability(spectator), false);
    await assert.rejects(player('regular').create('game', { dev: true }), /Developer account required/);

    const devHost = await track(player('developer').create('game', { dev: true }));
    await until(() => lobbies.some(lobby => lobby.id === devHost.roomId && lobby.dev));
    const devGuest = await track(player('regular').joinById(devHost.roomId));
    let diagnostics;
    let guestSawDiagnostics = false;
    devHost.onMessage('dev:snapshot', data => { diagnostics = data; });
    devGuest.onMessage('dev:snapshot', () => { guestSawDiagnostics = true; });
    devHost.send('lobby:start');
    await until(() => devGuest.state.phase === 'started');
    devHost.send('dev:subscribe');
    devGuest.send('dev:subscribe');
    await until(() => diagnostics);
    devGuest.send('dev:command', { command: 'freeze' });
    devGuest.send('dev:command', { command: 'reset' });
    await delay(150);
    assert.equal(diagnostics.stats.frozen, false);
    assert.equal(devHost.state.spawnRevision, 1);
    assert.equal(guestSawDiagnostics, false);
    devHost.send('dev:command', { command: 'action', value: 'leading' });
    await until(() => diagnostics.action === 'leading' && diagnostics.stats.override?.action === 'leading');
    server.send({ roomId: devHost.roomId, sessionId: devHost.sessionId });
    await until(() => hasChaseMusic(devHost) && hasChaseMusic(devGuest, devHost));
    devHost.send('dev:command', { command: 'freeze' });
    await until(() => diagnostics.stats.frozen);
    devHost.send('dev:command', { command: 'reset' });
    await until(() => devHost.state.spawnRevision === 2 && devGuest.state.spawnRevision === 2);
    assert.equal(devGuest.state.players.size, 2);
    assert.equal(hasChaseMusic(devHost), false);
    assert.equal(hasChaseMusic(devGuest, devHost), false);
    assert.equal(playerState(devGuest, devHost).stepMode, stepModes.idle);
    assert.equal(playerState(devHost, devGuest).stepMode, stepModes.idle);

    const watchVoice = room => {
      const receiver = createVoiceReceiver();
      const clips = [];
      room.onMessage('voice:play', chunk => {
        const clip = receiver.receive(chunk);
        if (clip) clips.push(clip);
      });
      return clips;
    };
    const hostClips = watchVoice(devHost);
    const guestClips = watchVoice(devGuest);
    const outsideClips = watchVoice(refreshed);
    const voiceSpectator = await track(player('voice_spectator').joinById(devHost.roomId));
    await until(() => playerState(voiceSpectator)?.caught);
    const spectatorClips = watchVoice(voiceSpectator);
    const watchedFrames = [];
    voiceSpectator.onMessage('voice:live', frame => watchedFrames.push(readLiveFrame(frame)));
    let watchReply;
    voiceSpectator.onMessage('voice:watched', reply => { watchReply = reply; });
    voiceSpectator.send('voice:watch', { target: devGuest.sessionId, request: 1 });
    await until(() => watchReply?.target === devGuest.sessionId);
    const deadBuddy = await track(player('dead_buddy').joinById(devHost.roomId));
    await until(() => playerState(deadBuddy)?.caught);
    const deadFrames = [];
    const leakedFrames = [];
    deadBuddy.onMessage('voice:dead', frame => deadFrames.push(readLiveFrame(frame)));
    devGuest.onMessage('voice:dead', frame => leakedFrames.push(frame));
    voiceSpectator.send('voice:mic', true);
    voiceSpectator.sendBytes('voice:dead', new Uint8Array(liveFrameBytes));
    await until(() => deadFrames.length === 1);
    assert.equal(deadFrames[0].id, voiceSpectator.sessionId);
    assert.deepEqual(leakedFrames, []);
    const live = [];
    const liveOutside = [];
    const liveEcho = [];
    const replayStatuses = [];
    devHost.onMessage('dev:replay-status', status => replayStatuses.push(status));
    devHost.onMessage('voice:live', frame => liveEcho.push(frame));
    devGuest.onMessage('voice:live', frame => live.push(readLiveFrame(frame)));
    refreshed.onMessage('voice:live', frame => liveOutside.push(frame));
    devHost.send('dev:command', { command: 'replay' });
    await until(() => replayStatuses.length === 1);
    assert.match(replayStatuses[0], /No saved voice clip/);
    const audio = new Uint8Array(9000).fill(145);
    devHost.send('voice:mic', true);
    devHost.send('voice:onset');
    sendVoiceClip(audio, chunk => devHost.sendBytes('voice:clip', chunk));
    // The command reply is sent after the preceding voice frames have been handled.
    devHost.send('dev:command', { command: 'freeze' });
    await until(() => diagnostics.stats.frozen);
    server.send({ roomId: devHost.roomId, sessionId: devHost.sessionId, playVoice: true });
    await until(() => hostClips.length === 1 && guestClips.length === 1 && spectatorClips.length === 1);
    assert.deepEqual(hostClips[0], audio);
    assert.deepEqual(guestClips[0], audio);
    assert.deepEqual(spectatorClips[0], audio);
    assert.deepEqual(outsideClips, []);

    const speech = new Uint8Array(liveFrameBytes).fill(160);
    devHost.sendBytes('voice:live', speech);
    await until(() => live.length === 1);
    assert.deepEqual(live[0], { id: devHost.sessionId, samples: speech });
    await until(() => watchedFrames.length === 1);
    assert.deepEqual(watchedFrames[0], live[0]);
    assert.deepEqual(liveEcho, []);
    assert.deepEqual(liveOutside, []);

    await delay(1000);
    devGuest.send('dev:command', { command: 'replay' });
    await delay(100);
    assert.equal(guestClips.length, 1);
    devHost.send('dev:command', { command: 'replay' });
    devHost.send('dev:command', { command: 'replay' });
    await until(() => guestClips.length === 2 && replayStatuses.length === 2);
    assert.deepEqual(guestClips[1], audio);
    await until(() => spectatorClips.length === 2);
    voiceSpectator.send('voice:watch', { target: devHost.sessionId, request: 2 });
    await until(() => watchReply?.request === 2 && watchReply.target === devHost.sessionId);
    devHost.sendBytes('voice:live', speech);
    await until(() => live.length === 2);
    assert.equal(watchedFrames.length, 1);
    devHost.send('voice:mic', false);
    devHost.sendBytes('voice:live', speech);
    await delay(100);
    assert.equal(live.length, 2);

    server.send({ roomId: host.roomId, finishRound: true });
    await until(() => late.state.phase === 'round-over');
    assert.equal(late.state.finalView.id, guest.sessionId);
    assert.ok(late.state.restartSeconds > 0);
    const betweenRounds = await track(player('between_rounds').joinById(host.roomId));
    await until(() => playerState(betweenRounds)?.caught);
    for (let attempt = 0; attempt < 60 && late.state.round < 2; attempt++) await delay(200);
    assert.equal(late.state.round, 2);
    assert.equal(late.state.phase, 'started');
    assert.equal(late.state.lms, false);
    assert.equal(late.state.winnerName, '');
    assert.equal(late.state.stepRange, 1);
    assert.equal(playerState(late).caught, false);
    assert.equal(playerState(betweenRounds).caught, false);

    const manual = await track(player('manual').create('game'));
    const manualGuest = await track(player('manual_guest').joinById(manual.roomId));
    manual.onMessage('chat', () => {});
    const waitingChat = [];
    manualGuest.onMessage('chat', message => waitingChat.push(message));
    manualGuest.send('chat', { message: 'Ready' });
    await until(() => waitingChat.length === 1);
    manual.send('lobby:restart-mode', 'manual');
    await until(() => manualGuest.state.restartMode === 'manual');
    manual.send('lobby:start');
    await until(() => manualGuest.state.phase === 'started');
    server.send({ roomId: manual.roomId, sessionId: manualGuest.sessionId });
    await until(() => hasChaseMusic(manualGuest));
    server.send({ roomId: manual.roomId, capture: true, bypassGrace: true });
    await until(() => playerState(manualGuest).caught);
    assert.equal(playerState(manualGuest).capture.round, 1);
    server.send({ roomId: manual.roomId, finishRound: true });
    await until(() => manualGuest.state.phase === 'round-over');
    assert.equal(playerState(manualGuest).capture.round, 1);
    manualGuest.send('round:restart');
    await delay(150);
    assert.equal(manualGuest.state.round, 1);
    await manual.leave();
    await until(() => manualGuest.state.hostId === manualGuest.sessionId);
    manualGuest.send('round:restart');
    await until(() => manualGuest.state.round === 2 && !playerState(manualGuest).caught);
    assert.equal(playerState(manualGuest).capture, undefined);

    const shotgunner = player('shotgunner', shotgunnerId);
    const shotgunDirectory = await track(shotgunner.joinOrCreate('lobby-directory'));
    shotgunDirectory.onMessage('lobbies', () => {});
    const shotgunCapability = room => new Promise(resolve => {
      room.onMessage('shotgun:capabilities', resolve);
      room.send('shotgun:capabilities');
    });
    assert.equal(await shotgunCapability(shotgunDirectory), true);
    assert.equal(await shotgunCapability(devDirectory), false);
    assert.equal(await capability(shotgunDirectory), false);
    await assert.rejects(player('shotgunner').create('game', { shotgun: true }), /Shotgunner account required/);
    await assert.rejects(player('developer').create('game', { shotgun: true }), /Shotgunner account required/);
    await assert.rejects(shotgunner.create('game', { dev: true, shotgun: true }), /Dev and Shotgun lobbies are separate/);

    const normal = await track(shotgunner.create('game'));
    await until(() => normal.state.phase === 'waiting');
    assert.notEqual(normal.state.shotgun, true);
    const portraitUrl = room => `http://127.0.0.1:${port}/shotgun-jumpscare/${room.roomId}`;
    const hostCookie = { Cookie: headersFor('shotgunner', shotgunnerId).Cookie };
    assert.equal((await fetch(portraitUrl(normal), { headers: hostCookie })).status, 404);
    await normal.leave();

    const shotgunHost = await track(shotgunner.create('game', { shotgun: true }));
    await until(() => lobbies.some(lobby => lobby.id === shotgunHost.roomId));
    assert.equal(lobbies.find(lobby => lobby.id === shotgunHost.roomId).shotgun, undefined);
    const shotgunGuestId = 'shotgun_guest';
    const guestWatcher = await track(player(shotgunGuestId).joinOrCreate('lobby-directory'));
    guestWatcher.onMessage('lobbies', () => {});
    const shotgunGuest = await track(player(shotgunGuestId).joinById(shotgunHost.roomId));
    assert.equal(await watchMembership(guestWatcher).request(), true);
    await until(() => shotgunHost.state.players?.size === 2 && shotgunGuest.state.shotgun === true);
    assert.equal(shotgunGuest.state.hostId, shotgunHost.sessionId);
    assert.equal((await fetch(portraitUrl(shotgunHost), { headers: hostCookie })).status, 404);
    shotgunHost.send('lobby:restart-mode', 'manual');
    shotgunHost.send('lobby:start');
    await until(() => shotgunGuest.state.phase === 'started' && shotgunGuest.state.mimic);
    assert.equal((await fetch(portraitUrl(shotgunHost))).status, 404);
    assert.equal((await fetch(portraitUrl(shotgunHost), { headers: headersFor(shotgunGuestId) })).status, 404);
    const portrait = await fetch(portraitUrl(shotgunHost), { headers: hostCookie });
    assert.equal(portrait.status, 200);
    assert.equal(portrait.headers.get('cache-control'), 'private, no-store');
    assert.equal(portrait.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await portrait.arrayBuffer()).subarray(0, 8),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    const openSpawns = layout.flatMap((row, z) => [...row].flatMap((tile, x) =>
      tile === '.' ? [maze.cellCenter(z, x)] : []));
    const firingLane = openSpawns.flatMap(origin => directions.map(({ dx, dz, yaw }) => ({
      origin, target: { x: origin.x + dx * maze.spacing, z: origin.z + dz * maze.spacing }, yaw,
    }))).find(({ origin, target }) => maze.canOccupy(target.x, target.z, radius) &&
      maze.hasClearSegment(origin, target, radius));
    const { origin: firingOrigin, target, yaw } = firingLane;
    server.send({ roomId: shotgunHost.roomId, shotgunPositions: [
      [shotgunHost.sessionId, firingOrigin], [shotgunGuest.sessionId, target],
    ] });
    await until(() => distanceFrom(playerState(shotgunHost), firingOrigin) < 0.01 &&
      distanceFrom(playerState(shotgunGuest), target) < 0.01);

    const shots = [];
    const heardShots = [];
    shotgunHost.onMessage('shotgun:shot', shot => shots.push(shot));
    shotgunGuest.onMessage('shotgun:shot', shot => heardShots.push(shot));
    shotgunGuest.send('shotgun:fire', { round: 1, yaw, pitch: 0 });
    shotgunHost.send('shotgun:fire', { round: 0, yaw, pitch: 0 });
    shotgunHost.send('shotgun:fire', { round: 1, yaw, pitch: 1.5 });
    await until(() => shots.length === 1 && heardShots.length === 1);
    assert.equal(shots[0].hostId, shotgunHost.sessionId);
    assert.equal(shots[0].pellets.length, 7);
    assert.equal(playerState(shotgunGuest).caught, false);

    shotgunHost.send('shotgun:fire', { round: 1, yaw, pitch: 0 });
    await delay(150);
    assert.equal(shots.length, 1);
    assert.equal(playerState(shotgunGuest).caught, false);
    await delay(shotgunCooldownMs);
    shotgunHost.send('shotgun:fire', { round: 1, yaw, pitch: 0 });
    await until(() => shots.length === 2 && playerState(shotgunGuest).caught);
    assert.equal(playerState(shotgunGuest).shot, true);
    assert.equal(playerState(shotgunGuest).capture, undefined);
    assert.ok(shotgunGuest.state.mimic);

    server.send({ roomId: shotgunHost.roomId, finishRound: true });
    await until(() => shotgunGuest.state.phase === 'round-over');
    shotgunHost.send('round:restart');
    await until(() => shotgunGuest.state.round === 2 && !playerState(shotgunGuest, shotgunHost).caught);
    assert.equal(playerState(shotgunGuest).shot, false);
    shotgunHost.send('shotgun:fire', { round: 2, yaw, pitch: 1.5 });
    await until(() => shots.length === 3);

    const guestLeft = new Promise(resolve => shotgunGuest.onLeave(resolve));
    await shotgunHost.leave();
    assert.equal(await guestLeft, 4000);
    assert.equal((await fetch(portraitUrl(shotgunHost), { headers: hostCookie })).status, 404);
    await until(() => !lobbies.some(lobby => lobby.id === shotgunHost.roomId));
    assert.equal(await watchMembership(guestWatcher).request(), false);
  });
});
