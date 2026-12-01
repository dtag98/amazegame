import { createVoiceReceiver, sendVoiceClip } from '../../shared/maze/voice-wire.js';

const hearingCooldown = 1200;
const clipCooldown = 2500;
const clipRetentionMs = 60000;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function installMimicVoice(room) {
  const speakers = new Map();
  let nextPlay = 0;
  let lastPlayed;

  function clear(id) {
    speakers.delete(id);
    if (!speakers.size) {
      nextPlay = 0;
      lastPlayed = undefined;
    }
  }

  room.onMessage('voice:mic', (client, enabled) => {
    if (typeof enabled !== 'boolean' || !room.matchPlayers.has(client.sessionId)) return;
    const speaker = speakers.get(client.sessionId);
    if (!speaker) {
      if (enabled) speakers.set(client.sessionId, {
        enabled, receiver: createVoiceReceiver(), clips: [], pending: false, nextSound: 0, nextClip: 0,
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
    speaker.clips.push({ id: Symbol(), bytes: clip, expires: now + clipRetentionMs });
    if (speaker.clips.length > 4) speaker.clips.shift();
  });

  return {
    clear,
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
      const listeners = room.clients.filter(client => {
        const player = room.matchPlayers.get(client.sessionId)?.player;
        return player && distance(enemy.position, player) <= 11;
      });
      if (!listeners.some(client => distance(enemy.position, room.matchPlayers.get(client.sessionId).player) <= 7)) return;
      nextPlay ||= now + 2000 + Math.random() * 2000;
      if (now < nextPlay) return;
      nextPlay = now + 10000 + Math.random() * 8000;
      if (Math.random() >= 0.5) return;
      const choices = clips.length > 1 ? clips.filter(clip => clip.id !== lastPlayed) : clips;
      const clip = choices[Math.floor(Math.random() * choices.length)];
      lastPlayed = clip.id;
      sendVoiceClip(clip.bytes, chunk => {
        for (const listener of listeners) listener.sendBytes('voice:play', chunk);
      });
    },
  };
}
