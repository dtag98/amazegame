import express from 'express';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { readFileSync } from 'node:fs';
import { createServer, request as httpProxyRequest } from 'node:http';
import { request as httpsProxyRequest } from 'node:https';
import { Server, Room } from '@colyseus/core';
import { Schema, MapSchema, defineTypes } from '@colyseus/schema';
import { WebSocketTransport } from '@colyseus/ws-transport';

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
  if (headers.origin !== origin) return null;
  const token = headers.cookie?.split(';').map(cookie => cookie.trim())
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
  }
  onJoin(client, _options, reservation) { connectionIdentity(client, reservation); }
  onDispose() { directoryRooms.delete(this); }
}

class Player extends Schema { constructor(id, username) { super(); this.id = id; this.username = username; this.x = 0; this.y = 0; this.z = 0; } }
defineTypes(Player, { id: 'string', username: 'string', x: 'number', y: 'number', z: 'number' });
class GameState extends Schema {
  constructor(capacity) {
    super();
    this.players = new MapSchema();
    this.phase = 'waiting';
    this.lobbyName = '';
    this.hostId = '';
    this.capacity = capacity;
  }
}
defineTypes(GameState, { players: { map: Player }, phase: 'string', lobbyName: 'string', hostId: 'string', capacity: 'number' });
class GameRoom extends Room {
  static onAuth = matchmakingAuth;

  onCreate() {
    this.maxClients = 16;
    this.setState(new GameState(this.maxClients));
    this.onMessage('lobby:start', client => {
      if (this.state.phase !== 'waiting' || !this.state.players.has(client.sessionId)
          || client.sessionId !== this.state.hostId) {
        client.send('lobby:error', 'Only the host can start a waiting lobby.');
        return;
      }
      this.state.phase = 'started';
      this.lock();
      this.publishLobby();
    });
    this.onMessage('move', (client, data) => {
      if (this.state.phase !== 'started' || !client.userData) return;
      const now = Date.now();
      const meta = client.userData;
      if (!data || typeof data !== 'object' || !Number.isFinite(data.dx) || !Number.isFinite(data.dz) || Math.abs(data.dx) > 1 || Math.abs(data.dz) > 1) return;
      if (now - meta.lastMove < 50) return;
      const elapsed = Math.min(now - meta.lastMove, 100) / 1000;
      meta.lastMove = now;
      const player = this.state.players.get(client.sessionId);
      if (player) {
        const speed = 5;
        player.x = Math.max(-14, Math.min(14, player.x + data.dx * speed * elapsed));
        player.z = Math.max(-14, Math.min(14, player.z + data.dz * speed * elapsed));
      }
    });
    this.onMessage('chat', (client, data) => {
      if (this.state.phase !== 'started' || !client.userData) return;
      const meta = client.userData;
      if (Date.now() - meta.lastChat < 500) return;
      meta.lastChat = Date.now();
      if (typeof data?.message !== 'string' || data.message.length < 1 || data.message.length > 200) return;
      this.broadcast('chat', { username: meta.username, message: data.message });
    });
  }

  publishLobby() {
    const { phase, players, hostId, lobbyName } = this.state;
    if (phase === 'waiting' && players.size) {
      waitingLobbies.set(this.roomId, {
        id: this.roomId, name: lobbyName, host: players.get(hostId).username,
        count: players.size, capacity: this.maxClients,
      });
    } else if (!waitingLobbies.delete(this.roomId)) return;
    for (const directory of directoryRooms) directory.broadcast('lobbies', lobbySnapshot());
  }

  onJoin(client, _options, reservation) {
    const { sub, username } = connectionIdentity(client, reservation);
    const { players } = this.state;
    if (this.state.phase !== 'waiting') throw new Error('This lobby is no longer waiting.');
    if (players.size >= this.maxClients) throw new Error('This lobby is full.');
    if (memberships.has(sub)) throw new Error('Your account is already in a lobby or game.');
    memberships.set(sub, client);
    client.userData = { sub, username, lastMove: Date.now(), lastChat: 0 };
    if (!players.size) {
      this.state.hostId = client.sessionId;
      this.state.lobbyName = `${username}’s lobby`;
    }
    players.set(client.sessionId, new Player(client.sessionId, username));
    this.publishLobby();
  }

  onLeave(client) {
    const sub = client.userData?.sub;
    if (memberships.get(sub) === client) memberships.delete(sub);
    const { players } = this.state;
    if (!players.delete(client.sessionId)) return;
    if (this.state.phase === 'waiting' && client.sessionId === this.state.hostId) {
      this.state.hostId = players.keys().next().value ?? '';
      if (!players.size) {
        this.state.phase = 'closed';
        this.lock();
      }
    }
    this.publishLobby();
  }
}
gameServer.define('lobby-directory', LobbyDirectory);
gameServer.define('game', GameRoom);
export const gameServerReady = gameServer.listen(Number(process.env.PORT ?? 3002));
