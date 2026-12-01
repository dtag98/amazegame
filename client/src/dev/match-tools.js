import { createMinimap, debugSettings } from '../../Game stuff/minimap.js';
import './match-tools.css';

export function attachMatchTools({ room, host, maze, voice, getPlayer, isPlaying }) {
  const send = (command, value) => room.send('dev:command', { command, value });
  let snapshot;
  const panel = createMinimap(maze, debugSettings, {
    getEnemy: () => ({
      frozen: snapshot?.stats.frozen,
      forceState: state => send('state', state),
      forceAction: action => send('action', action),
      automatic: () => send('automatic'),
      setFrozen: () => send('freeze'),
    }),
    reset: () => send('reset'),
    voice: { count: () => voice.count, playLatest: voice.playLatest },
  }, host);
  const hint = document.createElement('p');
  hint.className = 'dev-replay-hint';
  hint.textContent = 'B to replay a saved clip';
  host.querySelector('.developer-minimap').prepend(hint);
  let lastPlaying;
  function update() {
    const playing = isPlaying();
    if (lastPlaying !== playing) {
      lastPlaying = playing;
      panel.setPlaying(playing);
    }
    const player = getPlayer();
    if (player && snapshot) panel.update(player, { ...snapshot, debugSnapshot: () => snapshot.stats }, playing);
  }
  return {
    receive(data) {
      snapshot = data;
      update();
    },
    update,
    dispose: panel.dispose,
  };
}
