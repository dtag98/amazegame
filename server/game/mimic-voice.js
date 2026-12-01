import { createVoiceReceiver, labelLiveFrame, liveFrameBytes, sendVoiceClip, voiceRange } from '../../shared/maze/voice-wire.js';

const hearingCooldown = 1200;
const clipCooldown = 2500;
const clipRetentionMs = 60000;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function installMimicVoice(room) {
  const speakers = new Map();
  const watchers = new Map();
  let nextPlay = 0;
  let lastPlayed;
  let nextManualReplay = 0;

  function nearby(position, except) {
    return room.clients.filter(client => {
      const player = room.matchPlayers.get(client.sessionId)?.player;
      return client.sessionId !== except && player && distance(position, player) <= voiceRange;
    });
  }

  function broadcastClip(clip, listeners) {
    const audience = withSpectators(listeners);
    sendVoiceClip(clip.bytes, chunk => {
      for (const listener of audience) listener.sendBytes('voice:play', chunk);
    });
  }

  function withSpectators(listeners) {
    if (!watchers.size) return listeners;
    const eligible = new Set(listeners.map(listener => listener.sessionId));
    return [...listeners, ...room.clients.filter(client => eligible.has(watchers.get(client.sessionId)))];
  }

  function clearWatch(id) {
    watchers.delete(id);
    for (const [watcher, target] of watchers) if (target === id) watchers.delete(watcher);
  }

  function clear(id) {
    clearWatch(id);
    speakers.delete(id);
    if (!speakers.size) {
      nextPlay = 0;
      lastPlayed = undefined;
    }
  }

  room.onMessage('voice:watch', (client, data) => {
    if (!Number.isSafeInteger(data?.request)) return;
    const id = client.sessionId;
    watchers.delete(id);
    const local = room.state.players.get(id);
    const target = room.state.phase === 'started' && local?.caught &&
      typeof data.target === 'string' && room.matchPlayers.has(data.target) ? data.target : null;
    if (target) watchers.set(id, target);
    client.send('voice:watched', { request: data.request, target });
  });

  room.onMessage('voice:mic', (client, enabled) => {
    if (typeof enabled !== 'boolean' || !room.matchPlayers.has(client.sessionId)) return;
    const speaker = speakers.get(client.sessionId);
    if (!speaker) {
      if (enabled) speakers.set(client.sessionId, {
        enabled, receiver: createVoiceReceiver(), clips: [], pending: false, nextSound: 0, nextClip: 0,
        liveBudget: 6, liveUpdated: performance.now(),
      });
      return;
    }
    speaker.enabled = enabled;
    if (enabled) return;
    speaker.receiver.clear();
    speaker.clips.length = 0;
    speaker.pending = false;
  });
  room.onMessage('voice:onset', client => {
    const speaker = speakers.get(client.sessionId);
    const now = performance.now();
    if (!speaker?.enabled || now < speaker.nextSound) return;
    speaker.nextSound = now + hearingCooldown;
    speaker.pending = true;
  });
  room.onMessage('voice:clip', (client, data) => {
    const speaker = speakers.get(client.sessionId);
    if (!speaker?.enabled) return;
    const now = performance.now();
    const clip = speaker.receiver.receive(data, () => {
      if (!speaker.nextSound || now < speaker.nextClip || now >= speaker.nextSound + 5000) return false;
      speaker.nextClip = now + clipCooldown;
      return true;
    });
    if (!clip) return;
    speaker.clips.push({ id: Symbol(), bytes: clip, savedAt: now, expires: now + clipRetentionMs });
    if (speaker.clips.length > 4) speaker.clips.shift();
  });
  room.onMessage('voice:live', (client, samples) => {
    const speaker = speakers.get(client.sessionId);
    const player = room.matchPlayers.get(client.sessionId)?.player;
    if (!speaker?.enabled || !player || !(samples instanceof Uint8Array) || samples.length !== liveFrameBytes) return;
    const now = performance.now();
    speaker.liveBudget = Math.min(6, speaker.liveBudget + (now - speaker.liveUpdated) * 0.027);
    speaker.liveUpdated = now;
    if (speaker.liveBudget < 1) return;
    speaker.liveBudget--;
    const listeners = nearby(player, client.sessionId);
    if (!listeners.length) return;
    const frame = labelLiveFrame(client.sessionId, samples);
    for (const listener of withSpectators(listeners)) {
      if ((listener.ref?.bufferedAmount ?? 0) <= 4096) listener.sendBytes('voice:live', frame);
    }
  });

  return {
    clear,
    retire(id) {
      clearWatch(id);
      const speaker = speakers.get(id);
      if (!speaker) return;
      speaker.enabled = false;
      speaker.pending = false;
      speaker.receiver.clear();
    },
    replay(enemy, now = performance.now()) {
      if (now < nextManualReplay) return;
      let latest;
      for (const speaker of speakers.values()) {
        const clip = speaker.clips.at(-1);
        if (clip && clip.expires > now && (!latest || clip.savedAt > latest.savedAt)) latest = clip;
      }
      nextManualReplay = now + 1000;
      if (!latest) return 'No saved voice clip yet. Speak with your mic on first.';
      broadcastClip(latest, nearby(enemy.position));
      return 'Forced a mimic replay for players within range.';
    },
    heard(enemy) {
      let nearest = null;
      for (const [id, speaker] of speakers) {
        if (!speaker.pending) continue;
        speaker.pending = false;
        const player = room.matchPlayers.get(id)?.player;
        if (player && (!nearest || distance(enemy.position, player) < distance(enemy.position, nearest))
            && enemy.canHear(player)) nearest = player;
      }
      return nearest;
    },
    update(enemy, now) {
      const clips = [];
      for (const speaker of speakers.values()) {
        speaker.clips = speaker.clips.filter(clip => clip.expires > now);
        clips.push(...speaker.clips);
      }
      const disguised = enemy.state === 'cautious' || enemy.state === 'trusted';
      if (!disguised || !clips.length) {
        nextPlay = 0;
        lastPlayed = undefined;
        return;
      }
      const listeners = nearby(enemy.position);
      if (!listeners.some(client => distance(enemy.position, room.matchPlayers.get(client.sessionId).player) <= 7)) return;
      nextPlay ||= now + 2000 + Math.random() * 2000;
      if (now < nextPlay) return;
      nextPlay = now + 10000 + Math.random() * 8000;
      if (Math.random() >= 0.5) return;
      const choices = clips.length > 1 ? clips.filter(clip => clip.id !== lastPlayed) : clips;
      const clip = choices[Math.floor(Math.random() * choices.length)];
      lastPlayed = clip.id;
      broadcastClip(clip, listeners);
    },
  };
}
