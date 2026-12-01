import { enemySettings, enemyStates } from './enemy.js';

export const debugSettings = Object.freeze({ minimapEnabled: true, refreshMs: 100 });

export function mapPoint(bounds, position) {
  return {
    x: (position.x - bounds.minX) / (bounds.maxX - bounds.minX),
    y: (position.z - bounds.minZ) / (bounds.maxZ - bounds.minZ),
  };
}

function createControls(getEnemy, onReset, voice) {
  const controls = document.createElement('fieldset');
  controls.className = 'minimap-controls';
  const legend = document.createElement('legend');
  legend.textContent = 'Enemy controls';
  controls.append(legend);

  function makeSelect(label, options, onSelect) {
    const select = document.createElement('select');
    select.setAttribute('aria-label', label);
    select.add(new Option(label, ''));
    for (const name of options) select.add(new Option(name, name));
    select.addEventListener('change', () => {
      if (select.value) onSelect(select.value);
      select.value = '';
    });
    controls.append(select);
  }

  function makeButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    controls.append(button);
    return button;
  }

  makeSelect('Force state', enemyStates, state => getEnemy()?.forceState(state));
  makeSelect('Force mimic action', [
    ...Object.keys(enemySettings.actions), ...Object.keys(enemySettings.social.actions),
  ], action => getEnemy()?.forceAction(action));
  makeButton('Automatic', () => getEnemy()?.automatic());
  const freeze = makeButton('Freeze enemy', () => {
    const enemy = getEnemy();
    if (enemy) enemy.setFrozen(!enemy.frozen);
  });
  makeButton('Reset spawns', onReset);
  const voiceStatus = document.createElement('div');
  voiceStatus.setAttribute('role', 'status');
  const clipCount = document.createElement('div');
  if (voice) {
    const play = makeButton('Play latest clip', async () => {
      play.disabled = true;
      voiceStatus.textContent = 'Loading clip…';
      const result = await voice.playLatest();
      voiceStatus.textContent = {
        played: 'Playing latest clip.',
        empty: 'No audio clip saved yet.',
        failed: 'Clip playback failed.',
        cancelled: 'Clip playback cancelled.',
      }[result];
      play.disabled = false;
    });
    controls.append(clipCount, voiceStatus);
  }
  return {
    element: controls,
    update(snapshot) {
      freeze.textContent = snapshot.frozen ? 'Unfreeze enemy' : 'Freeze enemy';
      if (voice) {
        const label = `Saved voice clips: ${voice.count()}`;
        if (clipCount.textContent !== label) clipCount.textContent = label;
      }
    },
  };
}

export function createMinimap(maze, settings = debugSettings, commands, parent) {
  if (!settings.minimapEnabled) return null;
  parent ??= document.body;

  const panel = document.createElement('aside');
  panel.className = 'developer-minimap';
  panel.setAttribute('aria-label', 'Developer minimap');
  const map = document.createElement('div');
  map.className = 'minimap-surface';
  const background = document.createElement('canvas');
  const { bounds, rows, columns, walls } = maze;
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxZ - bounds.minZ;
  const scale = 320 / Math.max(width, height);
  background.width = Math.max(1, Math.round(width * scale));
  background.height = Math.max(1, Math.round(height * scale));
  background.setAttribute('aria-hidden', 'true');
  const context = background.getContext('2d');
  context.fillStyle = '#f4f2eb';
  context.fillRect(0, 0, background.width, background.height);
  context.fillStyle = '#182831';
  for (let row = 0; row < rows.length; row++) {
    for (let column = 0; column < columns.length; column++) {
      if (!walls[row][column]) continue;
      const start = mapPoint(bounds, { x: columns[column].min, z: rows[row].min });
      const end = mapPoint(bounds, { x: columns[column].max, z: rows[row].max });
      const left = Math.round(start.x * background.width);
      const top = Math.round(start.y * background.height);
      context.fillRect(left, top, Math.round(end.x * background.width) - left,
        Math.round(end.y * background.height) - top);
    }
  }

  const playerDot = document.createElement('span');
  playerDot.className = 'minimap-dot minimap-player';
  const enemyDot = document.createElement('span');
  enemyDot.className = 'minimap-dot minimap-enemy';
  const lastKnownDot = document.createElement('span');
  lastKnownDot.className = 'minimap-dot minimap-last-known';
  lastKnownDot.title = 'Last known player location';
  lastKnownDot.hidden = true;
  const state = document.createElement('div');
  state.className = 'minimap-state';
  const overlay = document.createElement('canvas');
  overlay.width = background.width;
  overlay.height = background.height;
  overlay.className = 'minimap-route';
  overlay.setAttribute('aria-hidden', 'true');
  const routeContext = overlay.getContext('2d');
  const stats = document.createElement('div');
  stats.className = 'minimap-stats';
  const controls = commands && createControls(commands.getEnemy, commands.reset, commands.voice);
  map.append(background, overlay, lastKnownDot, enemyDot, playerDot);
  panel.append(map, state, stats);
  if (controls) panel.append(controls.element);
  parent.append(panel);

  let refreshAt = 0;

  function place(dot, position) {
    const { x, y } = mapPoint(bounds, position);
    dot.style.left = `${x * 100}%`;
    dot.style.top = `${y * 100}%`;
  }

  function drawPath(position, path) {
    const screen = point => {
      const { x, y } = mapPoint(bounds, point);
      return [x * overlay.width, y * overlay.height];
    };
    routeContext.clearRect(0, 0, overlay.width, overlay.height);
    if (path.length === 0) return;
    routeContext.beginPath();
    routeContext.moveTo(...screen(position));
    for (const point of path) routeContext.lineTo(...screen(point));
    routeContext.strokeStyle = '#182831';
    routeContext.lineWidth = 5;
    routeContext.stroke();
    routeContext.strokeStyle = '#ffe249';
    routeContext.lineWidth = 3;
    routeContext.stroke();
    const [x, y] = screen(path.at(-1));
    routeContext.fillStyle = '#ffe249';
    routeContext.fillRect(x - 4, y - 4, 8, 8);
    routeContext.strokeStyle = '#182831';
    routeContext.lineWidth = 2;
    routeContext.strokeRect(x - 4, y - 4, 8, 8);
  }

  const measure = (value, unit) => Number.isFinite(value) ? `${value.toFixed(1)} ${unit}` : '—';
  const heading = angle => Number.isFinite(angle) ? `${Math.round((angle * 180 / Math.PI % 360 + 360) % 360) % 360}°` : '—';

  return {
    dispose() { panel.remove(); },
    setPlaying(playing) {
      if (controls) controls.element.hidden = playing;
      panel.classList.toggle('minimap-interactive', !playing);
      refreshAt = 0;
    },
    update(player, enemy, playing = false, now = performance.now()) {
      place(playerDot, player);
      place(enemyDot, enemy.position);
      const label = enemy.action ? `${enemy.state} · ${enemy.action}` : enemy.state;
      if (state.textContent !== label) state.textContent = label;
      if (now < refreshAt) return;
      refreshAt = now + (settings.refreshMs ?? debugSettings.refreshMs);
      const snapshot = enemy.debugSnapshot(player, playing);
      lastKnownDot.hidden = !snapshot.lastKnown;
      if (snapshot.lastKnown) place(lastKnownDot, snapshot.lastKnown);
      drawPath(enemy.position, snapshot.path);
      const destination = snapshot.path.at(-1);
      stats.textContent = [
        `Speed ${measure(snapshot.speed, 'm/s')}`,
        `Hunt step ${snapshot.huntStep} / impatience ${snapshot.impatience}`,
        ...(snapshot.progression ? [
          `Grace ${measure(snapshot.progression.grace, 's')} / Bloodlust ${measure(snapshot.progression.bloodlust, 's')} (tier ${snapshot.progression.tier})`,
          `Target ${snapshot.progression.target ?? '—'} / ${snapshot.progression.strategy}`,
          `Catch-up ${measure(snapshot.progression.catchUp, 'm/s')} / ${snapshot.progression.bonusKind} bonus ${measure(snapshot.progression.bonus, 'm/s')}`,
          `Movement ×${snapshot.progression.multiplier} / Footsteps ×${snapshot.progression.stepRange} range ×${snapshot.progression.stepGain} gain`,
          `LMS ${measure(snapshot.progression.lms, 's')}`,
        ] : []),
        `Move ${heading(snapshot.moveHeading)} / look ${heading(snapshot.lookHeading)}`,
        `Distance ${measure(snapshot.straightDistance, 'm')} direct / ${measure(snapshot.mazeDistance, 'm')} maze`,
        `Line of sight ${snapshot.lineOfSight ? 'yes' : 'no'}`,
        `Action ${measure(snapshot.actionTime, 's')} / disguise ${measure(snapshot.disguiseTime, 's')}`,
        `Search ${measure(snapshot.searchTime, 's')} / unseen ${measure(snapshot.lostSight, 's')}`,
        `Motion ${snapshot.patterns.join(', ') || '—'}`,
        ...(snapshot.lastHeard ? [`Last voice ${snapshot.lastHeard.x.toFixed(1)}, ${snapshot.lastHeard.z.toFixed(1)}`] : []),
        `Reason ${snapshot.reason}`,
        snapshot.glanceReason ? `Look back ${snapshot.glanceReason}` : '',
        `Blocked ${snapshot.blocked ? 'yes' : 'no'}${snapshot.frozen ? ' · frozen' : ''}`,
        `Destination ${destination ? `${destination.x.toFixed(1)}, ${destination.z.toFixed(1)}` : '—'}`,
        snapshot.override ? 'Manual override' : 'Automatic',
      ].filter(Boolean).join('\n');
      controls?.update(snapshot);
    },
  };
}
