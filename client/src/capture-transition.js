const blackHoldMs = 120;
const fadeMs = 800;
const deadlineMs = 1500;

export function createCaptureTransition({ overlay, canvas, punch, onPrepare, onReveal,
  schedule = setTimeout, cancel = clearTimeout }) {
  let phase;
  let film;
  let shownPeak;
  let openingAt;
  let blackoutAt;
  let fadeAt;
  let watchdog;
  let needsDestinationFrame = false;

  function finish() {
    cancel(watchdog);
    phase = undefined;
    overlay.hidden = true;
  }

  function disposeFilm() {
    film?.dispose();
    film = undefined;
  }

  function cut(time, playPunch) {
    phase = 'black';
    blackoutAt = time;
    needsDestinationFrame = true;
    overlay.style.opacity = '1';
    overlay.hidden = false;
    if (playPunch) punch.play();
    disposeFilm();
    onPrepare();
  }

  function skip() {
    if (!phase) return;
    const wasApproaching = phase === 'approach';
    const wasBlocked = wasApproaching || overlay.style.opacity === '1';
    punch.stop();
    disposeFilm();
    if (wasApproaching || needsDestinationFrame) canvas.style.visibility = 'hidden';
    finish();
    if (wasApproaching) onPrepare();
    if (wasBlocked) onReveal();
  }

  return {
    get approaching() { return phase === 'approach'; },
    get blocksControls() {
      return phase === 'approach' || (Boolean(phase) && overlay.style.opacity === '1');
    },

    start(presentation) {
      if (phase) {
        punch.stop();
        disposeFilm();
        finish();
      }
      phase = 'approach';
      film = presentation;
      shownPeak = false;
      openingAt = undefined;
      watchdog = schedule(skip, deadlineMs);
    },

    frame(time, drawDestination) {
      if (phase === 'approach') {
        if (shownPeak || !film) {
          cut(time, shownPeak);
        } else {
          const elapsed = Math.max(0, time - (openingAt ?? time));
          let drawn;
          try {
            drawn = film.render(Math.min(elapsed, film.durationMs));
          } catch {
            drawn = false;
          }
          if (drawn) {
            openingAt ??= time;
            canvas.style.visibility = '';
            shownPeak = elapsed >= film.durationMs;
          } else cut(time, false);
        }
        return;
      }

      if (!drawDestination()) return;
      needsDestinationFrame = false;
      if (canvas.style.visibility === 'hidden') canvas.style.visibility = '';
      if (phase === 'black' && time - blackoutAt >= blackHoldMs) {
        phase = 'fade';
        fadeAt = time;
      } else if (phase === 'fade' && time > fadeAt) {
        const firstVisibleFrame = overlay.style.opacity === '1';
        const progress = Math.min(1, (time - fadeAt) / fadeMs);
        overlay.style.opacity = String(1 - progress);
        if (firstVisibleFrame) onReveal();
        if (progress === 1) finish();
      }
    },

    roundChanged() {
      punch.stop();
      if (phase === 'approach') {
        disposeFilm();
        canvas.style.visibility = 'hidden';
        finish();
        onReveal();
      } else if (phase) {
        needsDestinationFrame = true;
        canvas.style.visibility = 'hidden';
      }
    },

    skip,
    dispose() {
      punch.stop();
      disposeFilm();
      finish();
      overlay.remove();
    },
  };
}
