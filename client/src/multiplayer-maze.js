import { createMazeView } from '../Game stuff/maze-view.js';
import { enemySettings } from '../../shared/maze/enemy.js';
import { layout } from '../../shared/maze/layout.js';
import { createMaze, dimensions } from '../../shared/maze/maze.js';
import { mimicFootstepRange, stepModes } from '../../shared/maze/movement-audio.js';
import { createCapturePresentation, createPortraitCapturePresentation } from './capture-presentation.js';
import { createCapturePunch } from './capture-punch.js';
import { createCaptureTransition } from './capture-transition.js';
import { createMatchFootsteps } from './match-footsteps.js';
import { createMatchMusic } from './match-music.js';
import { smoothMazePosition } from './maze-presentation.js';
import { createMultiplayerVoice } from './mimic-voice.js';
import { createShotgunAudio } from './shotgun-audio.js';
import { shotgunCooldownMs } from '../../shared/maze/shotgun.js';

const movementKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft']);
const inputIntervalMs = 50;
const mouseSensitivity = 0.002;
const pitchLimit = Math.PI / 2 - 0.01;
const audioPath = `${import.meta.env.BASE_URL}audio/`;
const musicSampleRate = 44_100;
// Loop points follow matching musical phrases in the original recordings.
const musicTracks = {
  ambient: {
    url: `${audioPath}maze-ambience.wav`,
    loopStart: 292_950 / musicSampleRate,
    loopEnd: 2_712_150 / musicSampleRate,
    loopCrossfade: 0.06,
  },
  chase: {
    url: `${audioPath}mimic-chase.wav`,
    loopStart: 1_099_257 / musicSampleRate,
    loopEnd: 2_967_022 / musicSampleRate,
    loopCrossfade: 0.03,
  },
};
const mimicFootstepId = Symbol('mimic');

function angleDifference(angle, target) {
  return Math.atan2(Math.sin(target - angle), Math.cos(target - angle));
}

function createActor(view, maze, pose, radius, options) {
  const suit = view.addSuit({ fitWalls: true, ...options });
  const current = { ...pose };
  let target = pose;
  const motion = { dx: 0, dz: 0, elapsed: 0, reposition: false, stepBeat: undefined };
  suit.setPose(current);

  return {
    get position() { return current; },
    update(pose) { target = pose; },
    advance(blend, elapsed) {
      const { x, z } = current;
      motion.reposition = smoothMazePosition(maze, current, target, blend, radius);
      current.yaw += angleDifference(current.yaw, target.yaw) * blend;
      current.pitch += (target.pitch - current.pitch) * blend;
      current.stepMode = target.stepMode;
      current.stepSpeed = target.stepSpeed;
      motion.dx = current.x - x;
      motion.dz = current.z - z;
      motion.elapsed = elapsed;
    },
    pose(visible, stepBeat) {
      motion.stepBeat = stepBeat;
      suit.setPose(current, motion);
      if (!visible) suit.setPose(null);
    },
    dispose: suit.dispose,
  };
}

function editable(target) {
  return target?.isContentEditable || target?.closest?.('input, textarea, select');
}

function hasCameraPose(player) {
  return player && [player.x, player.z, player.yaw, player.pitch].every(Number.isFinite);
}

export function createMultiplayerMaze({ host, staminaBar, micButton, micStatus, room, audioContext, sendInput, onLockError, onLockAcquired, onReplayStatus }) {
  const maze = createMaze(layout);
  const view = createMazeView(host, maze);
  const { canvas } = view;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Maze');
  const actors = new Map();
  const heldKeys = new Set();
  const listeners = new AbortController();
  const cameraPosition = { x: 0, z: 0 };
  const micIndicator = host.parentElement.querySelector('#mic-indicator');
  const voice = createMultiplayerVoice(room, micButton, micStatus, audioContext, micIndicator);
  let music = createMatchMusic({ ...musicTracks, audioContext });
  const footsteps = createMatchFootsteps({ url: `${audioPath}footsteps.wav`, audioContext });
  const punch = createCapturePunch({ url: `${audioPath}capture-punch.wav`, audioContext });
  const shotgunAudio = room.state.shotgun
    ? createShotgunAudio(audioContext, `${audioPath}shotgun-fire.wav`) : undefined;
  let localPlayer;
  let mimic;
  let yaw = 0;
  let pitch = 0;
  let lastLiveView;
  let lastFrame = performance.now();
  let lockRequest;
  let lockedForPlay = false;
  let enteredMatch = false;
  let caught = false;
  let spectating = false;
  let aliveRound;
  let captureRound;
  let disposed = false;
  let spawnRevision = room.state.spawnRevision;
  let tools;
  let loadingTools;
  let devControls = false;
  let requestedDev = false;
  let watchedId;
  let audioTarget;
  let watchRequest = 0;
  let hasView = false;
  let round = room.state.round;
  const panel = host.parentElement;
  const switchButton = panel.querySelector('#switch-player');
  const restartButton = panel.querySelector('#restart-round');
  const spectatorStatus = panel.querySelector('#spectator-status');
  const roundResult = panel.querySelector('#round-result');
  const chat = panel.querySelector('#chat');
  const messages = panel.querySelector('#messages');
  const fullscreen = panel.querySelector('#toggle-fullscreen');
  const instructions = panel.querySelector('.maze-instructions');
  const shotgunHint = panel.querySelector('#shotgun-hint');
  let nextShotAt = 0;
  const overlay = document.createElement('div');
  overlay.className = 'capture-blackout';
  overlay.hidden = true;
  overlay.setAttribute('aria-hidden', 'true');
  panel.append(overlay);
  const isShotgunHost = room.state.shotgun && room.state.hostId === room.sessionId;
  let capturePortrait;
  if (isShotgunHost) {
    capturePortrait = new Image();
    capturePortrait.alt = '';
    capturePortrait.className = 'capture-portrait';
    capturePortrait.src = `${import.meta.env.BASE_URL}shotgun-jumpscare/${encodeURIComponent(room.roomId)}`;
    void capturePortrait.decode().catch(() => {});
  }
  const capture = createCaptureTransition({
    overlay, canvas, punch,
    onPrepare: () => syncState(room.state),
    onReveal: () => {
      voice.setCapturePaused(false);
      music.setPaused(false);
      updateControls();
    },
  });

  const hasLock = () => document.pointerLockElement === canvas;
  const isLive = () => enteredMatch && localPlayer && !caught && room.state.phase === 'started';
  const playing = () => !disposed && isLive() && !capture.blocksControls &&
    !document.hidden && document.hasFocus() && !editable(document.activeElement);
  const hasShotgun = () => isShotgunHost && isLive() && !capture.blocksControls;
  const removeShotgunShots = room.state.shotgun ? room.onMessage('shotgun:shot', shot => {
    if (shot.round !== room.state.round) return;
    const local = shot.hostId === room.sessionId;
    view.showShotgunShot(shot, local);
    if (local) {
      nextShotAt = performance.now() + shotgunCooldownMs;
      void shotgunAudio.play();
    } else if (hasView && !document.hidden && !capture.blocksControls &&
        Math.hypot(cameraPosition.x - shot.origin.x, cameraPosition.z - shot.origin.z) < 16) {
      const pose = { player: { ...cameraPosition }, yaw, pitch, ...spatialSource(shot.origin), range: 16 };
      void shotgunAudio.play(pose);
    }
  }) : undefined;
  const removeDevSnapshots = room.state.dev
    ? room.onMessage('dev:snapshot', async data => {
      if (caught || room.state.hostId !== room.sessionId) return;
      try {
        loadingTools ??= import('./dev/match-tools.js');
        const { attachMatchTools } = await loadingTools;
        if (disposed || caught || room.state.hostId !== room.sessionId) return;
        devControls = true;
        tools ??= attachMatchTools({ room, host: host.parentElement, maze, voice, getPlayer: () => localPlayer, isPlaying: playing });
        tools.receive(data);
      } catch (error) {
        console.warn('Could not open the developer panel.', error);
      }
    })
    : undefined;
  const removeReplayStatus = room.state.dev ? room.onMessage('dev:replay-status', message => {
    if (!caught) onReplayStatus?.(message);
  }) : undefined;
  const removeWatchedAudio = room.onMessage('voice:watched', ({ request, target }) => {
    if (request !== watchRequest || target !== watchedId) return;
    audioTarget = target;
    if (capture.blocksControls) return;
    const listener = { player: cameraPosition, yaw, pitch };
    const source = spatialSource(mimic?.position);
    voice.setPlaybackPose(source && { ...listener, ...source }, listener, lookupSpeaker);
  });

  function listen(target, event, handler) {
    target.addEventListener(event, handler, { signal: listeners.signal });
  }

  function spatialSource(enemy) {
    return enemy && { enemy, occluded: !maze.hasClearSegment(cameraPosition, enemy) };
  }

  const lookupSpeaker = id => spatialSource(actors.get(id)?.position);

  function sendMovement() {
    sendInput({
      forward: Number(heldKeys.has('KeyW')) - Number(heldKeys.has('KeyS')),
      strafe: Number(heldKeys.has('KeyD')) - Number(heldKeys.has('KeyA')),
      sprint: heldKeys.has('ShiftLeft'),
      yaw,
      pitch,
    });
  }

  function clearInput() {
    heldKeys.clear();
    if (isLive()) sendMovement();
  }

  function updateControls() {
    const active = playing();
    const obscured = capture.blocksControls;
    voice.setPlaying(Boolean(active));
    tools?.update();
    staminaBar.value = localPlayer?.stamina ?? 1;
    staminaBar.hidden = !active || staminaBar.value >= 1;
    micButton.hidden = micStatus.hidden = !localPlayer;
    if (micIndicator) micIndicator.hidden = !localPlayer;
    fullscreen.hidden = instructions.hidden = !localPlayer || caught;
    updateShotgunHint();
    chat.hidden = messages.hidden = !localPlayer || !spectating;
    chat.inert = obscured;
    const over = room.state.phase === 'round-over';
    switchButton.hidden = !spectating || over || survivors().length < 2;
    restartButton.hidden = !over || room.state.hostId !== room.sessionId ||
      (room.state.restartMode === 'automatic' && !room.state.restartFailed) || capture.approaching;
    switchButton.disabled = restartButton.disabled = obscured;
    spectatorStatus.hidden = !spectating;
    const watching = room.state.players?.get(watchedId);
    const label = over ? (room.state.restartFailed ? 'Round Over. The host can retry the restart.'
      : room.state.restartSeconds > 0 ? `Round Over. Restarting in ${room.state.restartSeconds}s.` : 'Round Over')
      : watching ? `Spectating ${watching.username}` : 'Spectating';
    if (spectatorStatus.textContent !== label) spectatorStatus.textContent = label;
    const { winnerName, lms, lmsSeconds } = room.state;
    roundResult.hidden = !winnerName;
    const result = winnerName ? `${winnerName} wins${lms ? ` · Last Man Standing ${lmsSeconds}s` : ''}` : '';
    if (roundResult.textContent !== result) roundResult.textContent = result;
  }

  function updateShotgunHint() {
    shotgunHint.hidden = !hasShotgun();
    if (shotgunHint.hidden) return;
    const remaining = Math.ceil((nextShotAt - performance.now()) / 1000);
    const label = remaining > 0 ? `Shotgun ready in ${remaining}s` : 'Left-click to fire';
    if (shotgunHint.textContent !== label) shotgunHint.textContent = label;
  }

  function survivors() {
    return [...(room.state.players?.values() ?? [])].filter(player => !player.caught);
  }

  function snapCamera(player) {
    if (!hasCameraPose(player)) return;
    cameraPosition.x = player.x;
    cameraPosition.z = player.z;
    yaw = angleDifference(0, player.yaw);
    pitch = player.pitch;
    hasView = true;
  }

  function watch(player) {
    const next = player?.id;
    if (next === watchedId) return;
    audioTarget = undefined;
    voice.resetPlayback();
    footsteps.reset();
    watchedId = next;
    room.send('voice:watch', { request: ++watchRequest, target: next ?? null });
    snapCamera(player);
    music.setChasing(player?.chaseMusic === true, room.state.lms);
  }

  function unlockAudio() {
    void voice.unlock();
    void music.unlock();
    void footsteps.unlock();
    void punch.unlock();
  }

  listen(switchButton, 'click', () => {
    if (switchButton.hidden || capture.blocksControls || room.state.phase !== 'started') return;
    const players = survivors();
    watch(players[(players.findIndex(player => player.id === watchedId) + 1) % players.length]);
    updateControls();
  });
  listen(restartButton, 'click', () => {
    if (!restartButton.hidden && !capture.blocksControls) room.send('round:restart');
  });

  function stopPlaying() {
    clearInput();
    if (lockRequest) lockRequest.canceled = true;
    lockedForPlay = false;
    if (hasLock()) document.exitPointerLock();
    updateControls();
  }

  function syncState(state) {
    if (disposed) return;
    const players = state?.players;
    const local = players?.get(room.sessionId);
    if (!local || (!local.caught && !hasCameraPose(local))) {
      if (localPlayer) {
        localPlayer = undefined;
        stopPlaying();
      }
      return;
    }
    const entering = !enteredMatch && !local.caught && state.phase === 'started';
    if (round !== state.round) {
      round = state.round;
      nextShotAt = 0;
      view.clearShotgunShot();
      lastLiveView = undefined;
      capture.roundChanged();
      watch(undefined);
      messages.replaceChildren();
      chat.reset();
    }
    if (spawnRevision !== state.spawnRevision) {
      spawnRevision = state.spawnRevision;
      lastLiveView = undefined;
      footsteps.reset();
      localPlayer = undefined;
      for (const actor of actors.values()) actor.dispose();
      actors.clear();
      mimic?.dispose();
      mimic = undefined;
    }
    if (!local.caught && (!localPlayer || entering)) snapCamera(local);
    localPlayer = local;
    if (!local.caught) aliveRound = round;

    if (local.caught && !caught) {
      caught = true;
      footsteps.reset();
      voice.resetPlayback();
      tools?.dispose();
      tools = undefined;
      devControls = requestedDev = false;
      const snapshot = local.capture?.round === round ? local.capture : undefined;
      if (!local.shot && captureRound !== round && (snapshot || aliveRound === round)) {
        captureRound = round;
        if (!document.hidden) {
          const pose = snapshot?.toJSON?.() ?? snapshot;
          const portraitReady = capturePortrait?.complete && capturePortrait.naturalWidth > 0;
          const presentation = snapshot && portraitReady
            ? createPortraitCapturePresentation(overlay, capturePortrait)
            : createCapturePresentation(view, maze, pose, lastLiveView);
          capture.start(presentation);
          voice.setCapturePaused(true);
          music.setPaused(true);
        }
      }
      stopPlaying();
    } else if (!local.caught && caught) {
      caught = false;
      spectating = false;
      voice.setSpectating(false);
      music.dispose();
      music = createMatchMusic({ ...musicTracks, audioContext });
      music.setPaused(capture.blocksControls);
      if (audioContext) unlockAudio();
      snapCamera(local);
    }
    if (caught && !spectating && !capture.approaching) {
      spectating = true;
      voice.setSpectating(true);
      if (state.phase === 'round-over') snapCamera(state.finalView);
    }
    if (spectating && state.phase === 'started' && (!players.has(watchedId) || players.get(watchedId).caught)) {
      watch(survivors()[0]);
    }
    if (spectating && state.phase === 'round-over') {
      watch(undefined);
      music.dispose();
      if (!hasView || capture.blocksControls) snapCamera(state.finalView);
    }
    if (!caught && state.dev && state.hostId === room.sessionId && !requestedDev) {
      requestedDev = true;
      room.send('dev:subscribe');
    }

    const listenedPlayer = caught ? players.get(watchedId) : local;
    music.setChasing(listenedPlayer?.chaseMusic === true, state.lms);

    for (const [id, player] of players) {
      if (id === room.sessionId || player.caught) continue;
      // The camera faces -Z, while the suits face +Z.
      const pose = {
        x: player.x, z: player.z, yaw: player.yaw + Math.PI, pitch: -player.pitch,
        stepMode: player.stepMode ?? stepModes.idle,
        stepSpeed: player.stepSpeed,
      };
      const actor = actors.get(id);
      if (actor) actor.update(pose);
      else actors.set(id, createActor(view, maze, pose, dimensions.playerRadius, {
        holdsShotgun: state.shotgun && id === state.hostId,
      }));
    }
    for (const [id, actor] of actors) {
      if (players.has(id) && !players.get(id).caught) continue;
      footsteps.remove(id);
      actor.dispose();
      actors.delete(id);
    }

    if (state.mimic) {
      const { x, z, yaw, lookPitch, stepMode, stepSpeed } = state.mimic;
      const pose = { x, z, yaw, pitch: lookPitch, stepMode: stepMode ?? stepModes.idle, stepSpeed };
      if (mimic) mimic.update(pose);
      else mimic = createActor(view, maze, pose, enemySettings.radius, { mimic: true });
    } else if (mimic) {
      footsteps.remove(mimicFootstepId);
      mimic.dispose();
      mimic = undefined;
    }
    if (entering) {
      enteredMatch = true;
      if (!document.hidden && document.hasFocus()) canvas.focus({ preventScroll: true });
      sendMovement();
      if (audioContext) unlockAudio();
    }
    updateControls();
  }

  function failLockRequest(request) {
    if (!request || lockRequest !== request) return;
    lockRequest = undefined;
    if (!disposed && !request.canceled) onLockError?.();
  }

  listen(canvas, 'click', async () => {
    if (!localPlayer || capture.blocksControls || document.hidden) return;
    unlockAudio();
    if (hasLock() || lockRequest || !isLive()) return;
    canvas.focus({ preventScroll: true });
    if (!playing()) return;
    const request = { canceled: false };
    lockRequest = request;
    try {
      await canvas.requestPointerLock();
      if (disposed && hasLock()) document.exitPointerLock();
    } catch {
      failLockRequest(request);
    }
  });
  listen(document, 'pointerlockerror', () => failLockRequest(lockRequest));
  listen(document, 'pointerlockchange', () => {
    if (hasLock()) {
      const request = lockRequest;
      lockRequest = undefined;
      if (playing() && !request?.canceled) {
        lockedForPlay = true;
        onLockAcquired?.();
      } else {
        document.exitPointerLock();
      }
    } else if (lockedForPlay) {
      lockedForPlay = false;
      clearInput();
      if (playing() && document.activeElement === document.body) canvas.focus({ preventScroll: true });
    }
    updateControls();
  });
  listen(document, 'mousemove', event => {
    if (!lockedForPlay || !hasLock() || !playing()) return;
    yaw = angleDifference(0, yaw - event.movementX * mouseSensitivity);
    pitch = Math.max(-pitchLimit, Math.min(pitchLimit, pitch - event.movementY * mouseSensitivity));
  });
  listen(canvas, 'mousedown', event => {
    if (event.button !== 0 || !lockedForPlay || !hasLock() || !playing() || !hasShotgun() ||
        performance.now() < nextShotAt) return;
    room.send('shotgun:fire', { round, yaw, pitch });
  });
  listen(window, 'keydown', event => {
    if (event.code === 'KeyB' && devControls && localPlayer && !caught && !editable(event.target)) {
      event.preventDefault();
      if (!event.repeat) room.send('dev:command', { command: 'replay' });
      return;
    }
    if (event.code === 'KeyV' && localPlayer && !capture.blocksControls && !editable(event.target)) {
      event.preventDefault();
      if (!event.repeat) void voice.toggle();
      return;
    }
    if (!playing() || editable(event.target) || !movementKeys.has(event.code)) return;
    event.preventDefault();
    if (event.repeat || heldKeys.has(event.code)) return;
    heldKeys.add(event.code);
    sendMovement();
  });
  listen(window, 'keyup', event => {
    if (heldKeys.delete(event.code)) sendMovement();
  });
  listen(window, 'blur', stopPlaying);
  listen(window, 'focus', updateControls);
  listen(document, 'focusin', event => {
    if (editable(event.target)) stopPlaying();
    else updateControls();
  });
  listen(document, 'visibilitychange', () => {
    if (document.hidden) {
      capture.skip();
      stopPlaying();
    } else updateControls();
  });

  room.onStateChange(syncState);
  const inputTimer = window.setInterval(() => {
    if (playing()) sendMovement();
  }, inputIntervalMs);
  try {
    updateControls();
    syncState(room.state);
    if (audioContext && !enteredMatch) {
      if (room.state.phase === 'started') unlockAudio();
      else {
        void voice.unlock();
        void punch.unlock();
      }
    }
    view.setAnimationLoop(now => {
      const elapsed = Math.max(0, now - lastFrame) / 1000;
      lastFrame = now;
      if (!localPlayer) return;
      updateShotgunHint();

      const blend = 1 - Math.exp(-22 * elapsed);
      for (const actor of actors.values()) actor.advance(blend, elapsed);
      mimic?.advance(blend, elapsed);
      if (capture.approaching) poseActors();

      let localDraw;
      capture.frame(now, () => {
        const rendered = renderDestination(elapsed, blend);
        if (rendered && !caught && !document.hidden && room.state.phase === 'started') localDraw = { yaw, pitch };
        return rendered;
      });
      if (localDraw && !capture.blocksControls && canvas.style.visibility !== 'hidden') lastLiveView = localDraw;
    });
  } catch (error) {
    dispose();
    throw error;
  }

  function renderDestination(elapsed, blend) {
    if (!caught) smoothMazePosition(maze, cameraPosition, localPlayer, blend, dimensions.playerRadius);
    else if (room.state.phase === 'started') {
      const target = room.state.players.get(watchedId);
      if (target && !target.caught) {
        smoothMazePosition(maze, cameraPosition, target, blend, dimensions.playerRadius);
        yaw += angleDifference(yaw, target.yaw) * blend;
        pitch += (target.pitch - pitch) * blend;
      }
    }
    const beats = capture.blocksControls ? undefined : updateMatchAudio(elapsed);
    poseActors(beats);
    return view.render({ ...cameraPosition, yaw, pitch, showShotgun: hasShotgun() }) !== false;
  }

  function poseActors(beats) {
    for (const [id, actor] of actors) actor.pose(!spectating || id !== watchedId, beats?.get(id));
    mimic?.pose(!capture.approaching, beats?.get(mimicFootstepId));
  }

  function updateMatchAudio(elapsed) {
    const source = mimic?.position;
    const listener = { player: cameraPosition, yaw, pitch };
    const state = room.state;
    const perspective = caught ? state.players.get(watchedId) : localPlayer;
    const receivesVoice = perspective && (!caught || audioTarget === watchedId);
    voice.update(elapsed, playing(), receivesVoice && source && { ...listener, ...spatialSource(source) },
      receivesVoice ? listener : undefined, lookupSpeaker);
    if (!perspective) return;

    const beats = new Map();
    beats.set(perspective.id, footsteps.update(perspective.id, elapsed, perspective.stepMode ?? stepModes.idle,
      { speed: perspective.stepSpeed }));
    for (const [id, actor] of actors) {
      if (id === perspective.id) continue;
      const beat = footsteps.update(id, elapsed, actor.position.stepMode, {
        pose: { ...listener, ...spatialSource(actor.position) },
        speed: actor.position.stepSpeed,
      });
      beats.set(id, beat);
    }
    if (source) {
      const beat = footsteps.update(mimicFootstepId, elapsed, source.stepMode, {
        pose: { ...listener, ...spatialSource(source), range: mimicFootstepRange * (state.stepRange ?? 1) },
        mimic: true,
        speed: source.stepSpeed,
        peakGain: state.stepGain ?? 1,
      });
      beats.set(mimicFootstepId, beat);
    }
    return beats;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    listeners.abort();
    window.clearInterval(inputTimer);
    room.onStateChange.remove(syncState);
    stopPlaying();
    removeDevSnapshots?.();
    removeReplayStatus?.();
    removeWatchedAudio();
    removeShotgunShots?.();
    shotgunAudio?.dispose();
    shotgunHint.hidden = true;
    tools?.dispose();
    capture.dispose();
    punch.dispose();
    music.dispose();
    footsteps.dispose();
    voice.dispose();
    view.dispose();
    actors.clear();
    mimic = undefined;
    localPlayer = undefined;
    lastLiveView = undefined;
    staminaBar.hidden = true;
  }

  return { dispose };
}
