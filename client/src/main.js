import { Client } from 'colyseus.js';
import { createGameFullscreen } from './game-fullscreen.js';
import { createMultiplayerMaze } from './multiplayer-maze.js';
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
const gameControlStatus = document.querySelector('#fullscreen-status');
const gameFullscreen = createGameFullscreen({
  container: document.querySelector('#game-root'),
  button: document.querySelector('#toggle-fullscreen'),
  status: gameControlStatus,
  hint: document.querySelector('#fullscreen-hint'),
});
const pointerLockError = 'Could not capture the mouse. Click the maze to try again.';
let csrf = '';
let mazeView;
let matchAudio;
function prepareMatchAudio() {
  if (!globalThis.AudioContext) return;
  try {
    matchAudio ??= new AudioContext();
    if (matchAudio.state === 'suspended') void matchAudio.resume().catch(() => {});
  } catch {
    // The match remains playable when audio is unavailable.
  }
  return matchAudio;
}
function appendChat(list, message) {
  const li = document.createElement('li');
  li.textContent = `${message.username}: ${message.message}`;
  document.querySelector(list).append(li);
}
const gameSession = createGameSession({
  onChat: message => appendChat('#messages', message),
  onRoom: room => {
    accountArea.hidden = true;
    playArea.hidden = false;
    mazeView = createMultiplayerMaze({
      host: document.querySelector('#scene'),
      staminaBar: document.querySelector('#maze-stamina'),
      micButton: document.querySelector('#maze-mic'),
      micStatus: document.querySelector('#maze-mic-status'),
      room,
      audioContext: matchAudio,
      sendInput: gameSession.sendInput,
      onLockError: () => { gameControlStatus.textContent = pointerLockError; },
      onReplayStatus: message => { gameControlStatus.textContent = message; },
      onLockAcquired: () => {
        if (gameControlStatus.textContent === pointerLockError) gameControlStatus.textContent = '';
      },
    });
    gameFullscreen.activate(room);
    if (room.state.phase === 'started' && !room.state.players.get(room.sessionId)?.caught) {
      gameFullscreen.enter(room);
    }
  },
});
const lobbyFlow = createLobbyFlow({
  client: new Client(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/colyseus`),
  status,
  onAudioGesture: prepareMatchAudio,
  onStartGesture: room => {
    prepareMatchAudio();
    gameFullscreen.enter(room);
    return () => gameFullscreen.exit(room);
  },
  onWaitingChat: message => appendChat('#lobby-messages', message),
  onAccount: () => {
    if (!logoutButton.hidden) accountArea.hidden = false;
  },
  onStart: room => {
    document.querySelector('#lobby-messages').replaceChildren();
    gameSession.start(true, room).catch(() => {
      lobbyFlow.leaveMatch(room, 'Could not display the game.');
    });
  },
  onGameClosed: room => {
    mazeView?.dispose();
    mazeView = undefined;
    gameFullscreen.exit(room);
    gameSession.disconnect({ leave: false });
    playArea.hidden = true;
    document.querySelector('#messages').replaceChildren();
    document.querySelector('#chat').reset();
    document.querySelector('#lobby-messages').replaceChildren();
    document.querySelector('#lobby-chat').reset();
  },
});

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
    }
  } catch {
    if (!logoutButton.hidden) status.textContent = 'Could not open the lobby browser. Try again.';
  } finally {
    connectButton.disabled = false;
    connectButton.textContent = 'Connect to Game';
  }
}
connectButton.addEventListener('click', openLobbyBrowser);
document.querySelector('#leave-game').addEventListener('click', () => lobbyFlow.leaveMatch());
document.querySelector('#chat').addEventListener('submit', event => {
  event.preventDefault();
  const input = event.currentTarget.elements.message;
  gameSession.sendChat(input.value);
  input.value = '';
});
logoutButton.addEventListener('click', async () => {
  lobbyFlow.close();
  accountArea.hidden = true;
  logoutButton.disabled = true;
  try { await request('logout', {}); } catch {}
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
