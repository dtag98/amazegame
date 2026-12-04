import express from 'express';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { readFileSync } from 'node:fs';
import { createServer, request as httpProxyRequest } from 'node:http';
import { request as httpsProxyRequest } from 'node:https';
import { fileURLToPath } from 'node:url';
import { matchMaker, Server, Room } from '@colyseus/core';
import { Schema, MapSchema, defineTypes } from '@colyseus/schema';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { layout } from '../../shared/maze/layout.js';
import { circlesOverlap, createMaze, dimensions } from '../../shared/maze/maze.js';
import { choosePlayerSpawns } from '../../shared/maze/spawn.js';
import { createSprint } from '../../shared/maze/sprint.js';
import { stepPlayer } from '../../shared/maze/player-motion.js';
import { createEnemy, enemySettings } from '../../shared/maze/enemy.js';
import { createRoundProgression, progressionSettings } from '../../shared/maze/round-progression.js';
import { stepModes } from '../../shared/maze/movement-audio.js';
import { shotgunCooldownMs, traceShotgun } from '../../shared/maze/shotgun.js';
import { installMimicVoice } from './mimic-voice.js';
import { installLobbyTools, isDevAccount } from './dev/lobby-tools.js';

const app = express();
const publicUrl = new URL(process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost');
if (!['http:', 'https:'].includes(publicUrl.protocol)) throw new Error('The public URL must use HTTP or HTTPS.');
const origin = publicUrl.origin;
const jwtSecret = process.env.JWT_SECRET;
const jwtAlgorithm = jwtSecret ? 'HS256' : 'RS256';
const publicKeyPath = process.env.JWT_PUBLIC_KEY;
if (!jwtSecret && !publicKeyPath) {
  throw new Error('JWT key is not configured. Set JWT_SECRET on this service, or set JWT_PUBLIC_KEY to a mounted PEM file.');
}
const verificationKey = jwtSecret ?? readFileSync(publicKeyPath, 'utf8');

function verifySession(headers) {
  return headers.origin === origin ? verifySessionCookie(headers.cookie) : null;
}

function verifySessionCookie(cookies) {
  const token = cookies?.split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith('session='))?.slice(8);
  if (!token) return null;

  try {
    const { sub, username, exp } = jwt.verify(decodeURIComponent(token), verificationKey, {
      algorithms: [jwtAlgorithm],
      issuer: 'amazegame-auth',
      audience: 'amazegame',
    });
    if (typeof sub !== 'string' || typeof username !== 'string' || !username || !Number.isFinite(exp)) {
      return null;
    }
    return { sub, username };
  } catch {
    return null;
  }
}

const handshakeIdentities = new WeakMap();
const connectionIdentities = new WeakMap();

class AuthenticatedWebSocketTransport extends WebSocketTransport {
  onConnection(socket, request) {
    connectionIdentities.set(socket, handshakeIdentities.get(request));
    return super.onConnection(socket, request);
  }
}

app.disable('x-powered-by');
app.use(helmet({ hsts: process.env.COOKIE_SECURE === 'true' ? { maxAge: 31536000, includeSubDomains: true } : false, contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", origin.replace(/^http/, 'ws'), origin], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'self'"] } } }));
const authServiceUrl = process.env.AUTH_SERVICE_URL;
const authTarget = authServiceUrl
  ? new URL(authServiceUrl)
  : new URL(`http://${process.env.AUTH_SERVICE_HOSTPORT ?? 'localhost:3001'}`);
if (!['http:', 'https:'].includes(authTarget.protocol)) throw new Error('AUTH_SERVICE_URL must use http or https.');
app.use('/api', (req, res) => {
  if (req.method !== 'GET' && req.headers.origin !== origin) return res.status(403).json({ error: 'Forbidden' });
  const proxyRequest = authTarget.protocol === 'https:' ? httpsProxyRequest : httpProxyRequest;
  const basePath = authTarget.pathname.replace(/\/$/, '');
  const trace = process.env.LOGIN_LOAD_DIAGNOSTICS === 'true' && req.method === 'POST'
    && req.path === '/login' && req.get('x-login-load-id');
  const started = performance.now();
  let upstreamStatus;
  let upstreamHeadersMs;
  let upstreamFailed = false;
  if (trace && /^[a-f0-9]{16}-[0-9]{1,3}$/.test(trace)) {
    console.info(JSON.stringify({ event: 'login.proxy.start', trace }));
    res.once('close', () => console.info(JSON.stringify({
      event: 'login.proxy.end', trace, status: res.headersSent ? res.statusCode : null,
      completed: res.writableFinished, upstreamStatus, upstreamHeadersMs, upstreamFailed,
      totalMs: Math.round(performance.now() - started),
    })));
  }
  const upstream = proxyRequest({ hostname: authTarget.hostname, port: authTarget.port || undefined, path: `${basePath}${req.url}`, method: req.method, headers: { ...req.headers, host: authTarget.host } }, response => {
    upstreamStatus = response.statusCode;
    upstreamHeadersMs = Math.round(performance.now() - started);
    res.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => { upstreamFailed = true; if (!res.headersSent) res.status(502).json({ error: 'Authentication service unavailable' }); else res.destroy(); });
  upstream.setTimeout(90000, () => upstream.destroy(new Error('Authentication service timed out')));
  req.pipe(upstream);
});
app.use(express.static('public', { index: 'index.html', maxAge: '1h', setHeaders(res, filePath) { if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
export const httpServer = createServer(app);
const gameServer = new Server({
  transport: new AuthenticatedWebSocketTransport({
    server: httpServer,
    maxPayload: 8192,
    verifyClient({ req }, done) {
      const identity = verifySession(req.headers);
      if (!identity) return done(false, 401, 'Unauthorized');
      handshakeIdentities.set(req, identity);
      done(true);
    },
  }),
});
const memberships = new Map();
const waitingLobbies = new Map();
const directoryRooms = new Set();
const shotgunnerAccountId = process.env.SHOTGUNNER_ACCOUNT_ID?.trim().toLowerCase();
const shotgunnerConfigured = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(shotgunnerAccountId ?? '');

function isShotgunner(id) {
  return shotgunnerConfigured && id === shotgunnerAccountId;
}

const jumpscarePath = fileURLToPath(new URL('./private/shotgun-jumpscare.png', import.meta.url));
app.get('/shotgun-jumpscare/:roomId', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const identity = verifySessionCookie(req.headers.cookie);
  if (!isShotgunner(identity?.sub)) return res.sendStatus(404);

  const host = memberships.get(identity.sub);
  const room = matchMaker.getLocalRoomById(req.params.roomId);
  const state = room?.state;
  if (!host || !state?.shotgun || (state.phase !== 'started' && state.phase !== 'round-over') ||
      room.clients.getById(state.hostId) !== host ||
      !state.players.has(state.hostId)) return res.sendStatus(404);

  res.sendFile(jumpscarePath, { cacheControl: false });
});

function matchmakingAuth(_token, _options, context) {
  const identity = verifySession(context.headers);
  if (!identity) throw new Error('Unauthorized');
  return identity;
}

function connectionIdentity(client, reservation) {
  const identity = connectionIdentities.get(client.ref);
  if (!identity || identity.sub !== reservation?.sub || identity.username !== reservation.username) {
    throw new Error('Unauthorized');
  }
  return identity;
}

function lobbySnapshot() { return [...waitingLobbies.values()]; }

class LobbyDirectory extends Room {
  static onAuth = matchmakingAuth;
  onCreate() {
    directoryRooms.add(this);
    this.onMessage('lobbies:request', client => client.send('lobbies', lobbySnapshot()));
    this.onMessage('dev:capabilities', client => {
      client.send('dev:capabilities', isDevAccount(client.userData?.sub));
    });
    this.onMessage('shotgun:capabilities', client => {
      client.send('shotgun:capabilities', isShotgunner(client.userData?.sub));
    });
    this.onMessage('membership:request', (client, data) => {
      const requestId = data?.requestId;
      if (!client.userData || !Number.isSafeInteger(requestId) || requestId <= 0) return;
      client.send('membership:status', { requestId, inGame: memberships.has(client.userData.sub) });
    });
  }
  onJoin(client, _options, reservation) {
    const { sub } = connectionIdentity(client, reservation);
    client.userData = { sub };
  }
  onDispose() { directoryRooms.delete(this); }
}

const maze = createMaze(layout);
const simulationInterval = 1000 / 30;
const inputTimeout = 250;
const minimumMoveInputInterval = 1000 / 120;
const pitchLimit = Math.PI / 2 - 0.01;
const idleInput = Object.freeze({ forward: 0, strafe: 0, sprintHeld: false });

function readAim({ yaw, pitch }) {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return null;
  return {
    yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)),
    pitch: Math.max(-pitchLimit, Math.min(pitchLimit, pitch)),
  };
}

function readMazeInput(data) {
  if (!data || typeof data !== 'object') return null;
  const { forward, strafe, sprint } = data;
  if (![-1, 0, 1].includes(forward) || ![-1, 0, 1].includes(strafe)
      || typeof sprint !== 'boolean') return null;
  const aim = readAim(data);
  return aim && { forward, strafe, sprintHeld: sprint, ...aim };
}

class Capture extends Schema {
  constructor(round, player, mimic) {
    super();
    this.round = round;
    this.playerX = player.x;
    this.playerZ = player.z;
    this.playerYaw = player.yaw;
    this.playerPitch = player.pitch;
    this.mimicX = mimic.x;
    this.mimicZ = mimic.z;
    this.mimicYaw = mimic.yaw;
    this.mimicPitch = mimic.pitch;
  }
}
defineTypes(Capture, {
  round: 'number', playerX: 'number', playerZ: 'number', playerYaw: 'number', playerPitch: 'number',
  mimicX: 'number', mimicZ: 'number', mimicYaw: 'number', mimicPitch: 'number',
});

class Player extends Schema {
  constructor(id, username) {
    super();
    this.id = id;
    this.username = username;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.stamina = 1;
    this.caught = false;
    this.shot = false;
    this.stepMode = stepModes.idle;
    this.stepSpeed = 0;
    this.chaseMusic = false;
  }
}
defineTypes(Player, {
  id: 'string', username: 'string', x: 'number', y: 'number', z: 'number',
  yaw: 'number', pitch: 'number', stamina: 'number', caught: 'boolean', stepMode: 'uint8', stepSpeed: 'number', chaseMusic: 'boolean',
  capture: Capture, shot: 'boolean',
});

class Mimic extends Schema {
  constructor(enemy) {
    super();
    this.updateFrom(enemy);
  }

  updateFrom(enemy, stepMode = stepModes.idle) {
    this.x = enemy.position.x;
    this.z = enemy.position.z;
    this.yaw = enemy.facingYaw;
    this.lookPitch = enemy.lookPitch;
    this.revealed = enemy.state === 'chasing' || enemy.state === 'searching';
    this.stepMode = stepMode;
    this.stepSpeed = Math.round(enemy.movementSpeed * 10) / 10;
  }
}
defineTypes(Mimic, {
  x: 'number', z: 'number', yaw: 'number', lookPitch: 'number', revealed: 'boolean', stepMode: 'uint8', stepSpeed: 'number',
});
class GameState extends Schema {
  constructor(capacity, dev, shotgun) {
    super();
    this.players = new MapSchema();
    this.phase = 'waiting';
    this.lobbyName = '';
    this.hostId = '';
    this.capacity = capacity;
    this.restartMode = 'automatic';
    this.round = 0;
    this.restartSeconds = 0;
    this.restartFailed = false;
    this.winnerName = '';
    this.lms = false;
    this.lmsSeconds = 0;
    this.stepRange = 1;
    this.stepGain = 1;
    if (dev) this.dev = true;
    if (shotgun) this.shotgun = true;
  }
}
defineTypes(GameState, {
  players: { map: Player }, phase: 'string', lobbyName: 'string', hostId: 'string', capacity: 'number',
  mimic: Mimic, dev: 'boolean', shotgun: 'boolean', spawnRevision: 'number',
  restartMode: 'string', round: 'number', restartSeconds: 'number', restartFailed: 'boolean',
  finalView: Player, winnerName: 'string', lms: 'boolean', lmsSeconds: 'number', stepRange: 'number', stepGain: 'number',
});
class GameRoom extends Room {
  static onAuth = matchmakingAuth;

  onCreate(options) {
    const dev = options?.dev === true;
    const shotgun = options?.shotgun === true;
    if (dev && shotgun) throw new Error('Dev and Shotgun lobbies are separate.');
    this.maxClients = 16;
    this.matchPlayers = new Map();
    this.setState(new GameState(this.maxClients, dev, shotgun));
    this.voice = installMimicVoice(this);
    if (this.state.dev) this.lobbyTools = installLobbyTools(this);
    this.onMessage('shotgun:fire', (client, data) => this.fireShotgun(client, data));
    this.onMessage('lobby:start', client => {
      if (this.state.phase !== 'waiting' || !this.state.players.has(client.sessionId)
          || client.sessionId !== this.state.hostId) {
        client.send('lobby:error', 'Only the host can start a waiting lobby.');
        return;
      }
      this.startMatch(client);
    });
    this.onMessage('lobby:restart-mode', (client, mode) => {
      if (this.state.phase === 'waiting' && client.sessionId === this.state.hostId &&
          (mode === 'automatic' || mode === 'manual')) this.state.restartMode = mode;
    });
    this.onMessage('round:restart', client => {
      if (this.state.phase === 'round-over' && client.sessionId === this.state.hostId &&
          (this.state.restartMode === 'manual' || this.state.restartFailed)) this.startMatch(client);
    });
    this.onMessage('maze:input', (client, data) => {
      if (this.state.phase !== 'started') return;
      const controls = this.matchPlayers.get(client.sessionId);
      const input = controls && readMazeInput(data);
      if (!input) return;
      const now = performance.now();
      if (input.forward || input.strafe) {
        if (now < controls.nextMoveInputAt) return;
        controls.nextMoveInputAt = now + minimumMoveInputInterval;
      }
      controls.input = input;
      controls.expiresAt = now + inputTimeout;
    });
    this.onMessage('chat', (client, data) => {
      if (!this.state.players.has(client.sessionId) || this.matchPlayers.has(client.sessionId)) return;
      const meta = client.userData;
      if (Date.now() - meta.lastChat < 500) return;
      meta.lastChat = Date.now();
      if (typeof data?.message !== 'string' || data.message.length < 1 || data.message.length > 200) return;
      for (const listener of this.clients) {
        if (!this.matchPlayers.has(listener.sessionId)) listener.send('chat', { username: meta.username, message: data.message });
      }
    });
  }

  startMatch(client) {
    const players = [...this.state.players.values()];
    if (!this.placePlayers(players, client)) {
      if (this.state.phase === 'round-over') this.state.restartFailed = true;
      return;
    }
    this.restartTimer?.clear();
    this.restartTimer = undefined;
    this.state.restartFailed = false;
    this.state.restartSeconds = 0;
    this.state.finalView = undefined;
    this.state.round++;
    this.nextShotAt = 0;
    this.state.spawnRevision = (this.state.spawnRevision ?? 0) + 1;
    this.voice.resetRound();
    const now = performance.now();
    this.progression = createRoundProgression(players.length, now);
    this.updateProgression(now);
    this.state.phase = 'started';
    this.publishLobby();
    if (this.state.round === 1) this.setSimulationInterval(elapsedMs => this.simulate(elapsedMs), simulationInterval);
  }

  updateProgression(now) {
    this.pace = this.progression.update(now, [...this.matchPlayers.values()].map(({ player }) => player));
    this.state.winnerName = this.pace.winner?.name ?? '';
    this.state.lms = this.pace.lms;
    this.state.lmsSeconds = Math.floor(this.pace.secondsInLms);
    this.state.stepRange = this.pace.stepRange;
    this.state.stepGain = this.pace.stepGain;
  }

  endRound(player) {
    if (this.state.phase !== 'started' || this.matchPlayers.size || !this.state.players.size) return;
    const final = new Player(player.id, player.username);
    Object.assign(final, { x: player.x, z: player.z, yaw: player.yaw, pitch: player.pitch });
    this.state.finalView = final;
    this.state.phase = 'round-over';
    this.state.mimic.stepMode = stepModes.idle;
    this.publishLobby();
    if (this.state.restartMode !== 'automatic') return;
    const deadline = performance.now() + 10000;
    this.state.restartSeconds = 10;
    this.restartTimer = this.clock.setInterval(() => {
      this.state.restartSeconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      if (this.state.restartSeconds) return;
      this.restartTimer.clear();
      this.restartTimer = undefined;
      this.startMatch(this.clients.getById(this.state.hostId));
    }, 100);
  }

  placePlayers(players, client) {
    let spawns;
    let enemy;
    try {
      spawns = choosePlayerSpawns(layout, maze, dimensions.playerRadius, players.length, Math.random, enemySettings);
      enemy = createEnemy({
        layout,
        maze,
        players: spawns.map(({ position }) => position),
        onCapture: (player, pose) => this.markCaught(player, pose),
        canOccupyBody: (x, z) => this.clearOfPlayers(x, z, enemySettings.radius),
        getProgression: () => this.pace,
      });
      if (!enemy) throw new Error('The match has no valid mimic spawn.');
    } catch (error) {
      console.error('Could not prepare the maze match.', error);
      client?.send('lobby:error', 'Could not start the maze. Try again.');
      return false;
    }

    for (const [index, player] of players.entries()) {
      const { position, yaw } = spawns[index];
      player.x = position.x;
      player.z = position.z;
      player.yaw = yaw;
      player.pitch = 0;
      player.stamina = 1;
      player.capture = undefined;
      player.caught = false;
      player.shot = false;
      player.stepMode = stepModes.idle;
      player.stepSpeed = 0;
      player.chaseMusic = false;
      this.matchPlayers.set(player.id, {
        player, sprint: createSprint(), input: { ...idleInput, yaw, pitch: 0 },
        expiresAt: 0, nextMoveInputAt: 0, observed: null,
      });
    }
    this.enemy = enemy;
    this.state.mimic = new Mimic(enemy);
    return true;
  }

  clearOfPlayers(x, z, radius, exclude) {
    for (const { player } of this.matchPlayers.values()) {
      if (player !== exclude && circlesOverlap(x, z, radius, player, dimensions.playerRadius)) return false;
    }
    return true;
  }

  simulate(elapsedMs) {
    if (this.state.phase !== 'started') return;
    const elapsed = Math.max(0, Math.min(elapsedMs, 50)) / 1000;
    const now = performance.now();
    this.updateProgression(now);
    const players = [];
    for (const controls of this.matchPlayers.values()) {
      const { player, sprint, input, expiresAt } = controls;
      const { forward, strafe, sprintHeld } = now < expiresAt ? input : idleInput;
      player.yaw = input.yaw;
      player.pitch = input.pitch;
      const { x, z } = player;
      const sprinted = stepPlayer(maze, player, sprint, elapsed, { forward, strafe, sprintHeld, yaw: player.yaw },
        (nx, nz) => this.clearOfPlayers(nx, nz, dimensions.playerRadius, player) &&
          !circlesOverlap(nx, nz, dimensions.playerRadius, this.enemy.position, enemySettings.radius), this.pace.multiplier);
      const moved = x !== player.x || z !== player.z;
      player.stamina = sprint.fraction;
      player.stepMode = moved ? (sprinted ? stepModes.fast : stepModes.walk) : stepModes.idle;
      player.stepSpeed = elapsed > 0 ? Math.round(10 * Math.hypot(player.x - x, player.z - z) / elapsed) / 10 : 0;
      controls.observed = { yaw: player.yaw, forward: moved ? forward : 0, strafe: moved ? strafe : 0, sprinted };
      players.push(player);
    }
    if (players.length === 0) {
      this.state.mimic.stepMode = stepModes.idle;
      return;
    }
    const voice = this.voice.heard(this.enemy);
    const { x, z } = this.enemy.position;
    this.enemy.update(elapsed, players, 0, null, voice, player => this.matchPlayers.get(player.id)?.observed);
    const chaseTarget = this.enemy.chaseTarget;
    for (const { player } of this.matchPlayers.values()) {
      const range = player.chaseMusic ? progressionSettings.music.exit : progressionSettings.music.entry;
      player.chaseMusic = player === chaseTarget &&
        (this.pace.lms || Math.hypot(player.x - this.enemy.position.x, player.z - this.enemy.position.z) <= range);
    }
    const mimicMoved = x !== this.enemy.position.x || z !== this.enemy.position.z;
    const mimicStep = mimicMoved ? (this.enemy.state === 'chasing' ? stepModes.fast : stepModes.walk) : stepModes.idle;
    this.state.mimic.updateFrom(this.enemy, mimicStep);
    if (!this.pace.lms) this.voice.update(this.enemy, now);
    this.lobbyTools?.update(this.enemy, now);
  }

  fireShotgun(client, data) {
    const { shotgun, hostId, phase, round } = this.state;
    if (!shotgun || phase !== 'started' || client.sessionId !== hostId ||
        !isShotgunner(client.userData?.sub) || data?.round !== round) return;
    const host = this.matchPlayers.get(hostId)?.player;
    const aim = host && readAim(data);
    const now = performance.now();
    if (!aim || now < this.nextShotAt) return;

    this.nextShotAt = now + shotgunCooldownMs;
    const players = [...this.matchPlayers.values()].map(({ player }) => player);
    const { origin, pellets, target } = traceShotgun(maze, host, players, aim);
    this.broadcast('shotgun:shot', { round, hostId, origin, pellets });
    if (target) this.markCaught(target, undefined, true);
  }

  markCaught(player, pose, shot = false) {
    if (this.matchPlayers.get(player.id)?.player !== player) return;
    this.matchPlayers.delete(player.id);
    this.voice.retire(player.id);
    player.stepMode = stepModes.idle;
    player.stepSpeed = 0;
    player.chaseMusic = false;
    if (pose) player.capture = new Capture(this.state.round, player, pose);
    player.shot = shot;
    player.caught = true;
    const now = performance.now();
    this.progression.captured(now);
    this.updateProgression(now);
    this.endRound(player);
  }

  publishLobby() {
    const { phase, players, hostId, lobbyName } = this.state;
    if (phase !== 'closed' && players.size) {
      waitingLobbies.set(this.roomId, {
        id: this.roomId, name: lobbyName, host: players.get(hostId).username,
        count: players.size, capacity: this.maxClients,
        phase,
        ...(this.state.dev ? { dev: true } : {}),
      });
    } else if (!waitingLobbies.delete(this.roomId)) return;
    for (const directory of directoryRooms) directory.broadcast('lobbies', lobbySnapshot());
  }

  onJoin(client, _options, reservation) {
    const { sub, username } = connectionIdentity(client, reservation);
    const { players } = this.state;
    if (this.state.phase === 'closed') throw new Error('This lobby is closed.');
    if (players.size >= this.maxClients) throw new Error('This lobby is full.');
    if (this.state.dev && !players.size && !isDevAccount(sub)) throw new Error('Developer account required.');
    if (this.state.shotgun && !players.size && !isShotgunner(sub)) throw new Error('Shotgunner account required.');
    if (memberships.has(sub)) throw new Error('Your account is already in a lobby or game.');
    memberships.set(sub, client);
    client.userData = { sub, username, lastChat: 0 };
    if (!players.size) {
      this.state.hostId = client.sessionId;
      this.state.lobbyName = `${username}’s lobby`;
    }
    const player = new Player(client.sessionId, username);
    player.caught = this.state.phase !== 'waiting';
    players.set(client.sessionId, player);
    this.publishLobby();
  }

  onLeave(client) {
    const lastLiving = this.matchPlayers.get(client.sessionId)?.player;
    this.matchPlayers.delete(client.sessionId);
    this.voice.clear(client.sessionId);
    this.lobbyTools?.clear(client);
    const sub = client.userData?.sub;
    if (memberships.get(sub) === client) memberships.delete(sub);
    const { players } = this.state;
    if (!players.delete(client.sessionId)) return;
    if (this.state.phase === 'closed') return;
    if (client.sessionId === this.state.hostId) {
      if (this.state.shotgun) {
        this.state.hostId = '';
        this.state.phase = 'closed';
        this.restartTimer?.clear();
        this.restartTimer = undefined;
        this.publishLobby();
        void this.disconnect();
        return;
      }
      this.state.hostId = players.keys().next().value ?? '';
      if (!players.size) {
        this.state.phase = 'closed';
        this.restartTimer?.clear();
        this.restartTimer = undefined;
        this.lock();
      }
    }
    if (lastLiving) {
      this.updateProgression(performance.now());
      this.endRound(lastLiving);
    }
    this.publishLobby();
  }
}
gameServer.define('lobby-directory', LobbyDirectory);
gameServer.define('game', GameRoom);
export const gameServerReady = gameServer.listen(Number(process.env.PORT ?? 3002));
