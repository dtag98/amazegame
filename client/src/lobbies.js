const consentedClose = 4000;
const defaultLeaveMessage = 'You left the lobby or game. Choose a lobby to rejoin.';

function lobbyLabel(lobby) {
  return lobby.shotgun ? '[Shotgun] ' : lobby.dev ? '[Dev] ' : '';
}

export function createLobbyFlow({ client, status, onAccount, onStart, onStartGesture, onGameClosed, onWaitingChat, onAudioGesture, timing = {} }) {
  const {
    leaveTimeoutMs = 1500,
    recoveryTimeoutMs = 10000,
    membershipPollMs = 200,
    directoryTimeoutMs = 3000,
  } = timing;
  const find = id => document.getElementById(id);
  const browser = find('lobby-browser');
  const title = find('lobby-browser-title');
  const count = find('lobby-count');
  const empty = find('lobby-empty');
  const list = find('lobby-list');
  const create = find('create-lobby');
  const createDev = find('create-dev-lobby');
  const createShotgun = find('create-shotgun-lobby');
  const createButtons = [create, createDev, createShotgun].filter(Boolean);
  const waiting = find('waiting-lobby');
  const waitingTitle = find('waiting-title');
  const start = find('start-lobby');
  const leave = find('leave-lobby');
  const roster = find('lobby-roster');
  const restartMode = find('restart-mode');
  const lobbyChat = find('lobby-chat');
  const rows = new Map();
  let directory;
  let room;
  let leaving;
  let returnedMessage;
  let nextRequestId = 0;
  let busy = false;
  let epoch = 0;
  let started = false;
  let cancelStartGesture;

  function cancelPendingStart() {
    const cancel = cancelStartGesture;
    cancelStartGesture = undefined;
    cancel?.();
  }

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function refresh() { directory?.send('lobbies:request'); }

  function setCreationDisabled(disabled) {
    for (const button of createButtons) button.disabled = disabled;
  }

  function showBrowser() {
    waiting.hidden = true;
    setCreationDisabled(busy);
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
        join.addEventListener('click', () => {
          onAudioGesture?.();
          return enter(() => client.joinById(lobby.id), lobby.id);
        });
        element.append(name, host, occupancy, join);
        list.append(element);
        row = { element, name, host, occupancy, join };
        rows.set(lobby.id, row);
      }
      const full = lobby.count >= lobby.capacity;
      const phase = lobby.phase === 'started' ? ' · In Progress' : lobby.phase === 'round-over' ? ' · Round Over' : '';
      setText(row.name, `${lobbyLabel(lobby)}${lobby.name}${phase}`);
      setText(row.host, `Host: ${lobby.host}`);
      setText(row.occupancy, `${lobby.count}/${lobby.capacity}`);
      const action = full ? 'Full' : phase ? 'Spectate' : 'Join';
      setText(row.join, action);
      row.join.setAttribute('aria-label', `${action}: ${lobby.name}`);
      row.join.disabled = full;
    }
    setText(count, String(lobbies.length));
    empty.hidden = lobbies.length > 0;
    setText(empty, 'No lobbies available');
  }

  function renderRoom(active, state) {
    if (room !== active || leaving || state?.phase === 'closed' || !state?.players?.has(active.sessionId)) return;
    if (state.phase === 'started' || state.phase === 'round-over') {
      if (started) return;
      started = true;
      cancelStartGesture = undefined;
      waiting.hidden = true;
      browser.hidden = true;
      status.textContent = '';
      onStart(active);
      return;
    }
    const opening = waiting.hidden;
    browser.hidden = true;
    waiting.hidden = false;
    setText(waitingTitle, `${lobbyLabel(state)}${state.lobbyName}`);
    setText(find('waiting-count'), `${state.players.size}/${state.capacity}`);
    const isHost = state.hostId === active.sessionId;
    if (restartMode) {
      restartMode.value = state.restartMode ?? 'automatic';
      restartMode.disabled = !isHost;
    }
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
    if (busy || room || leaving || !directory) return;
    returnedMessage = undefined;
    busy = true;
    setCreationDisabled(true);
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
        if (room !== joined) return;
        cancelPendingStart();
        start.disabled = false;
        status.textContent = message;
      });
      if (onWaitingChat) joined.onMessage('chat', message => {
        if (room === joined && !started) onWaitingChat(message);
      });
      joined.onLeave(code => finishRoomLeave(joined, code));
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
        setCreationDisabled(!directory || Boolean(room || leaving));
      }
    }
  }

  function closeGame(active) {
    if (!started) return;
    started = false;
    onGameClosed(active);
  }

  function beginExit(active, message = defaultLeaveMessage) {
    cancelPendingStart();
    leaving = { room: active, message, controller: new AbortController(), verifyMembership: false };
    leave.disabled = true;
    setCreationDisabled(true);
    browser.hidden = waiting.hidden = true;
    status.textContent = message;
    return leaving;
  }

  function leaveRoom(active, message) {
    if (!active || active !== room || leaving) return;
    const exit = beginExit(active, message);
    exit.timer = setTimeout(() => forceRoomLeave(exit), leaveTimeoutMs);
    closeGame(active);
    if (active.connection?.isOpen !== false) {
      // Colyseus acknowledges a consented leave after the server removes the membership.
      void active.leave().catch(() => forceRoomLeave(exit));
    }
  }

  function closeConnection(active, consented) {
    if (active && active.connection?.isOpen !== false) {
      void active.leave(consented).catch(() => {});
    }
  }

  function forceRoomLeave(exit) {
    const active = exit.room;
    if (leaving !== exit || room !== active) return;
    exit.verifyMembership = true;
    closeConnection(active, false);
    finishRoomLeave(active);
  }

  function finishRoomLeave(active, code) {
    if (room !== active) return;
    const exit = leaving ?? beginExit(active);
    room = undefined;
    clearTimeout(exit.timer);
    exit.verifyMembership ||= code !== consentedClose;
    closeGame(active);
    void recoverExit(exit);
  }

  async function openDirectory(version, signal, timeoutMs) {
    if (signal?.aborted) return false;
    const joining = client.joinOrCreate('lobby-directory');
    let joined;
    if (signal) {
      let cancelled = false;
      let timer;
      let cancel;
      try {
        joined = await new Promise((resolve, reject) => {
          cancel = () => {
            cancelled = true;
            resolve();
          };
          signal.addEventListener('abort', cancel, { once: true });
          timer = setTimeout(cancel, timeoutMs);
          joining.then(connection => {
            if (cancelled) closeConnection(connection);
            else resolve(connection);
          }, reject);
        });
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    } else {
      joined = await joining;
    }
    if (!joined) return false;
    if (version !== epoch || signal?.aborted) {
      closeConnection(joined);
      return false;
    }

    directory = joined;
    for (const [button, capability] of [[createDev, 'dev:capabilities'], [createShotgun, 'shotgun:capabilities']]) {
      if (!button) continue;
      button.hidden = true;
      joined.onMessage(capability, allowed => {
        if (directory === joined) button.hidden = allowed !== true;
      });
      joined.send(capability);
    }
    joined.onMessage('lobbies', lobbies => { if (directory === joined) renderDirectory(lobbies); });
    joined.onLeave(() => {
      if (directory !== joined) return;
      directory = undefined;
      if (room || leaving) return;
      if (returnedMessage) {
        const exit = beginExit(undefined, returnedMessage);
        returnedMessage = undefined;
        exit.reopened = true;
        void recoverExit(exit);
        return;
      }
      browser.hidden = true;
      onAccount();
      status.textContent = 'Lobby directory disconnected. Connect to try again.';
    });
    return true;
  }

  function waitForRelease(joined, signal, deadline) {
    return new Promise(resolve => {
      const requestId = ++nextRequestId;
      let settled = false;
      function finish(released) {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        stopStatus?.();
        signal.removeEventListener('abort', cancel);
        resolve(released);
      }
      const cancel = () => finish(false);
      const stopStatus = joined.onMessage('membership:status', status => {
        if (directory === joined && status?.requestId === requestId && status.inGame === false) finish(true);
      });
      function poll() {
        if (directory !== joined || signal.aborted || performance.now() >= deadline) return finish(false);
        try { joined.send('membership:request', { requestId }); }
        catch { finish(false); }
      }
      signal.addEventListener('abort', cancel, { once: true });
      const timer = setInterval(poll, membershipPollMs);
      poll();
    });
  }

  function recoverExit(exit) {
    if (exit.recovery) return exit.recovery;
    const signal = exit.controller.signal;
    const deadline = performance.now() + recoveryTimeoutMs;
    exit.recovery = (async () => {
      try {
        while (!signal.aborted && performance.now() < deadline) {
          if (!directory && !await openDirectory(epoch, signal, Math.min(directoryTimeoutMs, deadline - performance.now()))) break;
          if (signal.aborted) return false;
          const joined = directory;
          if (!joined) continue;
          if (exit.verifyMembership) {
            if (await waitForRelease(joined, signal, deadline)) exit.verifyMembership = false;
            if (signal.aborted) return false;
            if (directory !== joined) continue;
            if (exit.verifyMembership) break;
          }
          leaving = undefined;
          leave.disabled = false;
          returnedMessage = exit.reopened ? undefined : exit.message;
          status.textContent = exit.message;
          showBrowser();
          return true;
        }
      } catch {
        // A manual Connect retries the membership check if the directory could not be reached.
      }
      if (leaving === exit) {
        onAccount();
        status.textContent = `${exit.message} Connect to reopen the lobby list.`;
      }
      return false;
    })().finally(() => { exit.recovery = undefined; });
    return exit.recovery;
  }

  const createRoom = options => {
    onAudioGesture?.();
    return enter(() => client.create('game', options));
  };
  create.addEventListener('click', () => createRoom());
  createDev?.addEventListener('click', () => createRoom({ dev: true }));
  createShotgun?.addEventListener('click', () => createRoom({ shotgun: true }));
  restartMode?.addEventListener('change', () => room?.send('lobby:restart-mode', restartMode.value));
  lobbyChat?.addEventListener('submit', event => {
    event.preventDefault();
    const input = lobbyChat.elements.message;
    if (room && !started && input.value.trim()) room.send('chat', { message: input.value });
    input.value = '';
  });
  start.addEventListener('click', () => {
    const active = room;
    if (!active || leaving || start.disabled || active.connection?.isOpen === false ||
        active.state.phase !== 'waiting' || active.state.hostId !== active.sessionId) return;
    start.disabled = true;
    try {
      cancelStartGesture = onStartGesture?.(active);
      active.send('lobby:start');
    } catch {
      cancelPendingStart();
      start.disabled = false;
      status.textContent = 'Could not start the maze. Try again.';
    }
  });
  leave.addEventListener('click', () => leaveRoom(room));

  return {
    async open() {
      if (leaving) return !room && recoverExit(leaving);
      if (!await openDirectory(epoch)) return false;
      status.textContent = '';
      showBrowser();
      return true;
    },
    leaveMatch(active = room, message) {
      if (started || leaving) leaveRoom(active, message);
    },
    close() {
      epoch++;
      busy = false;
      const active = room ?? leaving?.room;
      const joined = directory;
      const interrupted = Boolean(leaving);
      clearTimeout(leaving?.timer);
      leaving?.controller.abort();
      cancelPendingStart();
      room = directory = leaving = undefined;
      returnedMessage = undefined;
      closeGame(active);
      closeConnection(active, interrupted ? false : undefined);
      closeConnection(joined);
      leave.disabled = false;
      renderDirectory([]);
      roster.replaceChildren();
      browser.hidden = waiting.hidden = true;
    },
  };
}
