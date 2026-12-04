function editable(target) {
  return target?.isContentEditable || target?.closest?.('input, textarea, select');
}

export function createGameFullscreen({ container, button, status, hint }) {
  const document = container.ownerDocument;
  const ownsFullscreen = () => document.fullscreenElement === container;
  const supported = () => document.fullscreenEnabled !== false && typeof container.requestFullscreen === 'function';
  const automaticAttempts = new WeakMap();
  let activeRoom;
  let fullscreenRoom;
  let pending;
  let queuedRoom;

  function updateControls() {
    if (!ownsFullscreen()) fullscreenRoom = undefined;
    button.textContent = ownsFullscreen() ? 'Exit Fullscreen' : 'Fullscreen';
    if (hint) hint.hidden = !activeRoom || Boolean(document.fullscreenElement) || !supported();
  }

  async function applyFullscreen(attempt, entering, reportError) {
    try {
      if (entering) {
        await container.requestFullscreen();
        if (ownsFullscreen()) {
          fullscreenRoom = attempt.room;
          if (attempt.cancelled) await document.exitFullscreen();
        }
      } else {
        await document.exitFullscreen();
      }
    } catch {
      if (reportError && !attempt.cancelled && activeRoom === attempt.room) {
        status.textContent = entering ? 'Could not enter fullscreen.' : 'Could not exit fullscreen.';
      }
    } finally {
      pending = undefined;
      updateControls();
      const room = queuedRoom;
      queuedRoom = undefined;
      if (room) void enter(room);
    }
  }

  function changeFullscreen(room, entering, reportError = false) {
    // Keep the request and any cleanup together so a newer room can safely reuse the element.
    const attempt = { room, cancelled: false };
    pending = attempt;
    attempt.promise = applyFullscreen(attempt, entering, reportError);
    return attempt.promise;
  }

  function enter(room) {
    if (!room || automaticAttempts.has(room)) return;
    if (pending) {
      queuedRoom = room;
      return;
    }
    automaticAttempts.set(room, activeRoom === room ? 'confirmed' : 'waiting');
    if (!document.fullscreenElement && supported()) return changeFullscreen(room, true);
  }

  function toggle() {
    if (!activeRoom || pending || (document.fullscreenElement && !ownsFullscreen())) return;
    if (fullscreenRoom && fullscreenRoom !== activeRoom) return;
    status.textContent = '';
    const entering = !ownsFullscreen();
    if (entering && !supported()) {
      status.textContent = 'Fullscreen is unavailable.';
      return;
    }
    void changeFullscreen(activeRoom, entering, true);
  }

  button.addEventListener('click', toggle);
  document.addEventListener('keydown', event => {
    if (!activeRoom || event.key?.toLowerCase() !== 'f' || event.defaultPrevented || event.repeat ||
      event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
      editable(event.target) || editable(document.activeElement)) return;
    event.preventDefault();
    toggle();
  });
  document.addEventListener('fullscreenchange', updateControls);
  updateControls();

  return {
    enter,
    activate(room) {
      activeRoom = room;
      if (automaticAttempts.has(room)) automaticAttempts.set(room, 'confirmed');
      updateControls();
    },
    exit(room) {
      if (!room) return;
      if (automaticAttempts.get(room) === 'waiting') automaticAttempts.delete(room);
      if (activeRoom === room) {
        activeRoom = undefined;
        status.textContent = '';
        updateControls();
      }
      if (queuedRoom === room) queuedRoom = undefined;
      if (pending?.room === room) {
        pending.cancelled = true;
        return pending.promise;
      }
      if (fullscreenRoom === room && ownsFullscreen()) return changeFullscreen(room, false);
    },
  };
}
