export function createGameFullscreen({ container, button, status }) {
  const document = container.ownerDocument;
  const ownsFullscreen = () => document.fullscreenElement === container;
  let transition;

  function updateLabel() {
    button.textContent = ownsFullscreen() ? 'Exit Fullscreen' : 'Fullscreen';
  }

  async function changeFullscreen(entering, reportError) {
    const attempt = { cancelled: !reportError };
    transition = attempt;
    try {
      if (entering) await container.requestFullscreen();
      else await document.exitFullscreen();
    } catch {
      if (!attempt.cancelled) {
        status.textContent = entering ? 'Could not enter fullscreen.' : 'Could not exit fullscreen.';
      }
    } finally {
      transition = undefined;
      updateLabel();
      // A match can end after the request starts but before the browser grants it.
      if (entering && attempt.cancelled && ownsFullscreen()) await changeFullscreen(false, false);
    }
  }

  button.addEventListener('click', () => {
    if (transition) return;
    status.textContent = '';
    const entering = !ownsFullscreen();
    if (entering && (document.fullscreenEnabled === false || typeof container.requestFullscreen !== 'function')) {
      status.textContent = 'Fullscreen is unavailable.';
      return;
    }
    void changeFullscreen(entering, true);
  });
  document.addEventListener('fullscreenchange', updateLabel);
  updateLabel();

  return {
    exit() {
      status.textContent = '';
      if (transition) transition.cancelled = true;
      else if (ownsFullscreen()) return changeFullscreen(false, false);
    },
  };
}
