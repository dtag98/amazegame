import { enemySettings, enemyStates } from '../../../shared/maze/enemy.js';

const devAccounts = new Set((process.env.DEV_ACCOUNT_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean));
const actions = new Set([...Object.keys(enemySettings.actions), ...Object.keys(enemySettings.social.actions)]);

export function isDevAccount(id) {
  return devAccounts.has(id);
}

export function installLobbyTools(room) {
  let nextSnapshot = 0;
  let subscribed;

  function hostPlayer(client) {
    if (!room.state.dev || room.state.hostId !== client.sessionId || !isDevAccount(client.userData?.sub)) return;
    return room.matchPlayers.get(client.sessionId)?.player;
  }

  room.onMessage('dev:subscribe', client => {
    if (hostPlayer(client)) subscribed = client;
  });
  room.onMessage('dev:command', (client, data) => {
    if (!hostPlayer(client) || !room.enemy) return;
    const enemy = room.enemy;
    switch (data?.command) {
      case 'state':
        if (enemyStates.includes(data.value)) enemy.forceState(data.value);
        break;
      case 'action':
        if (actions.has(data.value)) enemy.forceAction(data.value);
        break;
      case 'automatic':
        enemy.automatic();
        break;
      case 'freeze':
        enemy.setFrozen(!enemy.frozen);
        break;
      case 'replay': {
        const status = room.voice.replay(enemy);
        if (status) client.send('dev:replay-status', status);
        break;
      }
      case 'reset':
        if (room.placePlayers([...room.matchPlayers.values()].map(({ player }) => player), client)) {
          room.state.spawnRevision = (room.state.spawnRevision ?? 0) + 1;
        }
        break;
    }
  });

  return {
    clear(client) {
      if (subscribed === client) subscribed = undefined;
    },
    update(enemy, now) {
      if (!subscribed || now < nextSnapshot) return;
      const player = hostPlayer(subscribed);
      if (!player) return;
      nextSnapshot = now + 100;
      subscribed.send('dev:snapshot', {
        position: enemy.position,
        state: enemy.state,
        action: enemy.action,
        stats: enemy.debugSnapshot(player),
      });
    },
  };
}
