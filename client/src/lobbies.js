export function createLobbyFlow({ client, status, onAccount, onStart, onGameClosed }) {
  const find = id => document.getElementById(id);
  const browser = find('lobby-browser');
  const title = find('lobby-browser-title');
  const count = find('lobby-count');
  const empty = find('lobby-empty');
  const list = find('lobby-list');
  const create = find('create-lobby');
  const waiting = find('waiting-lobby');
  const waitingTitle = find('waiting-title');
  const start = find('start-lobby');
  const leave = find('leave-lobby');
  const roster = find('lobby-roster');
  const rows = new Map();
  let directory;
  let room;
  let busy = false;
  let epoch = 0;
  let started = false;

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function refresh() { directory?.send('lobbies:request'); }

  function showBrowser() {
    waiting.hidden = true;
    browser.hidden = false;
    title.focus();
    refresh();
  }

  function renderDirectory(lobbies) {
    const visible = new Set(lobbies.map(lobby => lobby.id));
    for (const [id, row] of rows) {
      if (visible.has(id)) continue;
      if (!browser.hidden && row.element.contains(document.activeElement)) title.focus();
      row.element.remove();
      rows.delete(id);
    }
    for (const lobby of lobbies) {
      let row = rows.get(lobby.id);
      if (!row) {
        const element = document.createElement('li');
        const name = document.createElement('strong');
        const host = document.createElement('span');
        const occupancy = document.createElement('span');
        const join = document.createElement('button');
        join.type = 'button';
        join.className = 'secondary';
        join.addEventListener('click', () => enter(() => client.joinById(lobby.id), lobby.id));
        element.append(name, host, occupancy, join);
        list.append(element);
        row = { element, name, host, occupancy, join };
        rows.set(lobby.id, row);
      }
      const full = lobby.count >= lobby.capacity;
      setText(row.name, lobby.name);
      setText(row.host, `Host: ${lobby.host}`);
      setText(row.occupancy, `${lobby.count}/${lobby.capacity}`);
      setText(row.join, full ? 'Full' : 'Join');
      row.join.setAttribute('aria-label', `${full ? 'Full' : 'Join'}: ${lobby.name}`);
      row.join.disabled = full;
    }
    setText(count, String(lobbies.length));
    empty.hidden = lobbies.length > 0;
    setText(empty, 'No lobbies are waiting');
  }

  function renderRoom(active, state) {
    if (room !== active || !state?.players?.has(active.sessionId)) return;
    if (state.phase === 'started') {
      if (started) return;
      started = true;
      waiting.hidden = true;
      browser.hidden = true;
      status.textContent = '';
      onStart(active);
      return;
    }
    const opening = waiting.hidden;
    browser.hidden = true;
    waiting.hidden = false;
    setText(waitingTitle, state.lobbyName);
    setText(find('waiting-count'), `${state.players.size}/${state.capacity}`);
    const isHost = state.hostId === active.sessionId;
    start.hidden = !isHost;
    const message = find('waiting-message');
    message.hidden = isHost;
    setText(message, isHost ? '' : `Waiting for ${state.players.get(state.hostId)?.username ?? 'the host'} to start.`);
    const existing = new Map([...roster.children].map(row => [row.dataset.id, row]));
    for (const [id, player] of state.players) {
      let row = existing.get(id);
      if (!row) {
        row = document.createElement('li');
        row.dataset.id = id;
        const badge = document.createElement('span');
        badge.className = 'host-badge';
        badge.textContent = 'Host';
        row.append(document.createElement('span'), badge);
        roster.append(row);
      }
      setText(row.firstElementChild, player.username);
      row.lastElementChild.hidden = id !== state.hostId;
      existing.delete(id);
    }
    for (const row of existing.values()) row.remove();
    if (opening) waitingTitle.focus();
  }

  async function enter(admit, lobbyId) {
    if (busy || room || !directory) return;
    busy = true;
    create.disabled = true;
    const version = epoch;
    status.textContent = '';
    try {
      const joined = await admit();
      if (version !== epoch || !directory) {
        await joined.leave();
        return;
      }
      room = joined;
      started = false;
      start.disabled = false;
      joined.onMessage('lobby:error', message => {
        if (room !== joined || started) return;
        start.disabled = false;
        status.textContent = message;
      });
      joined.onLeave(() => {
        if (room !== joined) return;
        room = undefined;
        if (started) onGameClosed();
        started = false;
        status.textContent = 'You left the lobby or game. Choose a lobby to rejoin.';
        if (directory) showBrowser();
        else onAccount();
      });
      joined.onStateChange(state => renderRoom(joined, state));
      renderRoom(joined, joined.state);
    } catch (error) {
      if (version !== epoch) return;
      refresh();
      const reason = error instanceof Error ? error.message : '';
      status.textContent = /account is already/.test(reason) ? 'Your account is already in a lobby or game.'
        : lobbyId ? 'Could not join. The lobby may be full, started, or closed.' : 'Could not create a lobby. Try again.';
    } finally {
      if (version === epoch) {
        busy = false;
        create.disabled = !directory;
      }
    }
  }

  create.addEventListener('click', () => enter(() => client.create('game')));
  start.addEventListener('click', () => {
    if (!room || start.disabled) return;
    start.disabled = true;
    room.send('lobby:start');
  });
  leave.addEventListener('click', async () => {
    const active = room;
    if (!active || leave.disabled) return;
    leave.disabled = true;
    try { await active.leave(); }
    finally { leave.disabled = false; }
  });

  return {
    async open() {
      const version = ++epoch;
      const joined = await client.joinOrCreate('lobby-directory');
      if (version !== epoch) {
        await joined.leave();
        return;
      }
      directory = joined;
      joined.onMessage('lobbies', lobbies => { if (directory === joined) renderDirectory(lobbies); });
      joined.onLeave(() => {
        if (directory !== joined) return;
        directory = undefined;
        if (!room) {
          browser.hidden = true;
          onAccount();
          status.textContent = 'Lobby directory disconnected. Connect to try again.';
        }
      });
      create.disabled = false;
      showBrowser();
      return true;
    },
    close() {
      epoch++;
      busy = false;
      const connections = [room, directory];
      room = directory = undefined;
      started = false;
      for (const connection of connections) connection?.leave();
      renderDirectory([]);
      roster.replaceChildren();
      browser.hidden = waiting.hidden = true;
    },
  };
}
