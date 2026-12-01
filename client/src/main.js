import * as THREE from 'three';
import { Client } from 'colyseus.js';
import { createExplorationSuit } from './exploration-suit.js';
import { createGameSession } from './game-session.js';
import { createLobbyFlow } from './lobbies.js';
import './style.css';

const status = document.querySelector('#status');
const authArea = document.querySelector('#auth');
const accountArea = document.querySelector('#account');
const welcome = document.querySelector('#welcome');
const connectButton = document.querySelector('#connect-game');
const logoutButton = document.querySelector('#logout');
const playArea = document.querySelector('#play');
let csrf = '';
let scene, camera, renderer, avatar, floor;
let stopPlayerSync;
const playerHeight = 1.8;
const remoteAvatars = new Map();
const gameSession = createGameSession({
  onChat: message => { const li = document.createElement('li'); li.textContent = `${message.username}: ${message.message}`; document.querySelector('#messages').append(li); },
  onRoom: joinedRoom => {
    accountArea.hidden = true;
    playArea.hidden = false;
    setupScene();
    const syncPlayers = state => {
      const players = state?.players;
      if (!players || !avatar) return;
      const localPlayer = players.get(joinedRoom.sessionId);
      if (localPlayer) avatar.root.position.set(localPlayer.x, localPlayer.y, localPlayer.z);

      for (const [sessionId, player] of players) {
        if (sessionId === joinedRoom.sessionId) continue;
        let suit = remoteAvatars.get(sessionId);
        if (suit) {
          const dx = player.x - suit.root.position.x;
          const dz = player.z - suit.root.position.z;
          if (dx !== 0 || dz !== 0) suit.root.rotation.y = Math.atan2(dx, dz);
        } else {
          suit = createExplorationSuit({ height: playerHeight });
          remoteAvatars.set(sessionId, suit);
          scene.add(suit.root);
        }
        suit.root.position.set(player.x, player.y, player.z);
      }

      for (const [sessionId, suit] of remoteAvatars) {
        if (players.has(sessionId)) continue;
        suit.dispose();
        remoteAvatars.delete(sessionId);
      }
    };
    joinedRoom.onStateChange(syncPlayers);
    stopPlayerSync = () => joinedRoom.onStateChange.remove(syncPlayers);
    syncPlayers(joinedRoom.state);
  },
});
const lobbyFlow = createLobbyFlow({
  client: new Client(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/colyseus`),
  status,
  onAccount: () => {
    if (!logoutButton.hidden) accountArea.hidden = false;
  },
  onStart: room => {
    gameSession.start(true, room).catch(() => {
      lobbyFlow.close();
      clearGameView();
      gameSession.disconnect({ leave: false });
      accountArea.hidden = false;
      status.textContent = 'Could not display the game. Connect to try again.';
    });
  },
  onGameClosed: () => {
    clearGameView();
    gameSession.disconnect({ leave: false });
  },
});
const keys = new Set();
let animationFrame;
let lastMoveSent = 0;
const handleKeyDown = event => { if (!['INPUT', 'TEXTAREA'].includes(event.target?.tagName)) keys.add(event.key.toLowerCase()); };
const handleKeyUp = event => keys.delete(event.key.toLowerCase());
const clearKeys = () => keys.clear();
async function responseJson(response) {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (response.status >= 500) throw new Error('Authentication is temporarily unavailable. Please try again in a few seconds.');
    throw new Error('The server returned an unexpected response. Please try again.');
  }
  try { return await response.json(); }
  catch { throw new Error('The server returned an invalid response. Please try again.'); }
}
async function csrfToken() {
  const retryDelays = [2000, 4000, 8000, 12000];
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch('/api/csrf-token', { credentials: 'include' });
      const isJson = (response.headers.get('content-type') ?? '').includes('application/json');
      if ((!isJson || [502, 503, 504].includes(response.status)) && attempt < retryDelays.length) {
        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
        continue;
      }
      const data = await responseJson(response);
      if (!response.ok) throw new Error(data.error ?? 'Could not prepare the authentication request.');
      if (typeof data.csrfToken !== 'string') throw new Error('Could not prepare the authentication request. Please try again.');
      csrf = data.csrfToken;
      return;
    } catch (error) {
      if (error instanceof TypeError && attempt < retryDelays.length) {
        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
        continue;
      }
      throw error;
    }
  }
}
async function request(path, body) { await csrfToken(); const response = await fetch(`/api/${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) }); const data = await responseJson(response); if (!response.ok) throw new Error(data.error ?? 'Request failed'); return data; }
for (const [id, action] of [['register','register'],['login','login']]) document.querySelector(`#${id}`).addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"], button:not([type])');
  if (submitButton?.disabled) return;
  if (submitButton) submitButton.disabled = true;
  const values = Object.fromEntries(new FormData(form));
  try {
    const data = await request(action, values);
    if (action === 'login') showSignedIn(data.user);
    else status.textContent = `Account created for ${data.user.username}. Sign in to continue.`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
});
function showSignedIn(user) {
  authArea.hidden = true;
  accountArea.hidden = false;
  playArea.hidden = true;
  logoutButton.hidden = false;
  connectButton.disabled = false;
  connectButton.textContent = 'Connect to Game';
  welcome.textContent = `Welcome, ${user.username}`;
  status.textContent = 'You are signed in. Connect to the game when you are ready.';
}
async function openLobbyBrowser() {
  connectButton.disabled = true;
  connectButton.textContent = 'Connecting…';
  status.textContent = 'Opening the lobby browser…';
  try {
    if (await lobbyFlow.open() && !logoutButton.hidden) {
      accountArea.hidden = true;
      status.textContent = '';
    }
  } catch {
    if (!logoutButton.hidden) status.textContent = 'Could not open the lobby browser. Try again.';
  } finally {
    connectButton.disabled = false;
    connectButton.textContent = 'Connect to Game';
  }
}
connectButton.addEventListener('click', openLobbyBrowser);
function setupScene() {
  const host = document.querySelector('#scene');
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x172033);
  camera = new THREE.PerspectiveCamera(70, host.clientWidth / 360, 0.1, 100);
  camera.position.set(0, 4, 8);
  camera.lookAt(0, 0, 0);
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(host.clientWidth, 360);
  host.replaceChildren(renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334466, 2));
  floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.MeshStandardMaterial({ color: 0x34543d }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  avatar = createExplorationSuit({ height: playerHeight });
  scene.add(avatar.root);

  keys.clear();
  lastMoveSent = 0;
  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', clearKeys);
  const clock = new THREE.Clock();
  function animate() {
    animationFrame = requestAnimationFrame(animate);
    const delta = Math.min(clock.getDelta(), 0.05);
    let dx = Number(keys.has('d')) - Number(keys.has('a'));
    let dz = Number(keys.has('s')) - Number(keys.has('w'));
    const length = Math.hypot(dx, dz);
    if (length > 0) {
      dx /= length;
      dz /= length;
      const { root } = avatar;
      root.position.x += dx * 5 * delta;
      root.position.z += dz * 5 * delta;
      root.rotation.y = Math.atan2(dx, dz);
      const now = performance.now();
      if (gameSession.connected && now - lastMoveSent >= 50) {
        gameSession.sendMove(dx, dz);
        lastMoveSent = now;
      }
    }
    renderer.render(scene, camera);
  }
  animate();
}
document.querySelector('#chat').addEventListener('submit', event => { event.preventDefault(); const input = event.currentTarget.elements.message; gameSession.sendChat(input.value); input.value = ''; });
function clearGameView() {
  playArea.hidden = true;
  cancelAnimationFrame(animationFrame);
  animationFrame = undefined;
  stopPlayerSync?.();
  stopPlayerSync = undefined;
  keys.clear();
  window.removeEventListener('keydown', handleKeyDown);
  window.removeEventListener('keyup', handleKeyUp);
  window.removeEventListener('blur', clearKeys);
  document.querySelector('#messages').replaceChildren();
  document.querySelector('#scene').replaceChildren();
  for (const suit of remoteAvatars.values()) suit.dispose();
  remoteAvatars.clear();
  avatar?.dispose();
  floor?.geometry.dispose();
  floor?.material.dispose();
  renderer?.dispose();
  renderer = undefined;
  avatar = undefined;
  floor = undefined;
}
logoutButton.addEventListener('click', async () => {
  lobbyFlow.close();
  clearGameView();
  gameSession.disconnect({ leave: false });
  logoutButton.disabled = true;
  try { await request('logout', {}); } catch {}
  lobbyFlow.close();
  accountArea.hidden = true;
  logoutButton.hidden = true;
  logoutButton.disabled = false;
  playArea.hidden = true;
  authArea.hidden = false;
  status.textContent = 'Signed out';
});
fetch('/api/me', { credentials: 'include' })
  .then(async response => response.ok ? response.json() : null)
  .then(data => { if (data?.user) showSignedIn(data.user); })
  .catch(() => {});
