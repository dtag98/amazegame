import { createEnemy } from './enemy.js';
import { layout } from './layout.js';
import { createMazeView } from './maze-view.js';
import { createMaze, dimensions } from './maze.js';
import { createMicrophone } from './microphone.js';
import { createMinimap, debugSettings } from './minimap.js';
import { stepModes } from '../../shared/maze/movement-audio.js';
import { stepPlayer } from '../../shared/maze/player-motion.js';
import { choosePlayerSpawn } from './spawn.js';
import { createSprint } from './sprint.js';
import { createVoiceClips, voiceClipSettings } from './voice-clips.js';
import './style.css';

const view = document.querySelector('#view');
const controls = document.querySelector('#controls');
const title = document.querySelector('#title');
const instructions = document.querySelector('#instructions');
const startButton = document.querySelector('#start');
const retryButton = document.querySelector('#retry');
const status = document.querySelector('#status');
const staminaBar = document.querySelector('#stamina');
const microphoneButton = document.querySelector('#microphone');
const microphoneStatus = document.querySelector('#microphone-status');
const voiceIndicator = document.querySelector('#voice-indicator');
const repeatVoice = document.querySelector('#repeat-voice');

const movementKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft']);
const heldKeys = new Set();
const mouseSensitivity = 0.002;
const pitchLimit = Math.PI / 2 - 0.01;

function startPlaytest() {
  const maze = createMaze(layout);
  let spawn;
  let position;
  let sprint;
  let enemy;
  let enemyModel;
  let yaw;
  let pitch;
  let voiceNotice = '';
  let voiceNoticeTime = 0;
  let caught = false;
  const players = [];
  const clips = createVoiceClips();
  repeatVoice.checked = false;
  repeatVoice.disabled = typeof MediaRecorder !== 'function';
  repeatVoice.addEventListener('change', () => {
    if (!repeatVoice.checked) clips.clear();
  });
  const microphone = createMicrophone(state => {
    if (state !== 'ready' && state !== 'requesting') clips.clear();
    microphoneButton.textContent = state === 'ready' ? 'Disable microphone' : 'Enable microphone';
    microphoneButton.disabled = state === 'requesting';
    microphoneStatus.textContent = {
      requesting: 'Waiting for microphone permission…',
      ready: 'Hold V during play to let the mimic hear you. Press B to test a saved clip.',
      denied: 'Microphone permission was denied.',
      unavailable: 'Microphone unavailable.',
    }[state] ?? '';
  });
  microphoneButton.addEventListener('click', () => {
    if (microphone.active) microphone.disable();
    else void microphone.enable();
  });
  window.addEventListener('pagehide', () => {
    repeatVoice.checked = false;
    clips.clear();
    microphone.disable();
  });

  function clearInput() {
    heldKeys.clear();
    voiceNoticeTime = 0;
    clips.pause();
    microphone.listen(false);
    voiceIndicator.hidden = true;
  }

  function resetSpawns() {
    spawn = choosePlayerSpawn(layout, maze, dimensions.playerRadius, Math.random, spawn);
    position = spawn.position;
    players[0] = position;
    yaw = spawn.yaw;
    pitch = 0;
    sprint = createSprint();
    enemy = createEnemy({ layout, maze, player: position });
    enemyModel?.resetLocomotion();
    clearInput();
  }

  resetSpawns();
  const mazeView = createMazeView(view, maze);
  enemyModel = mazeView.addSuit({ fitWalls: true, mimic: true });
  const minimap = createMinimap(maze, debugSettings, {
    getEnemy: () => enemy,
    reset: resetSpawns,
    voice: { count: () => clips.count, playLatest: () => clips.playLatest(microphone.context) },
  });
  minimap?.setPlaying(false);
  const { canvas } = mazeView;
  window.addEventListener('pagehide', ({ persisted }) => {
    if (!persisted) mazeView.dispose();
  });

  const isPlaying = () => !caught && document.pointerLockElement === canvas;

  const voicePose = () => ({
    player: position, enemy: enemy.position, yaw, pitch,
    occluded: !maze.hasClearSegment(position, enemy.position),
  });

  async function previewVoice() {
    if (microphone.listening) return;
    const result = enemy ? await clips.playLatest(microphone.context, voicePose()) : 'failed';
    if (!isPlaying() || microphone.listening || result === 'cancelled') return;
    if (result === 'empty' || result === 'failed') {
      voiceNotice = result === 'empty' ? 'No saved voice clip. Hold V to record one.' : 'Spatial clip playback failed.';
      voiceNoticeTime = 2.5;
    } else {
      voiceNoticeTime = 0;
    }
  }

  function showLockError() {
    status.textContent = 'Could not capture the mouse. Click Start playtest to try again.';
  }

  function showCaught() {
    caught = true;
    clearInput();
    title.textContent = 'Caught';
    instructions.hidden = true;
    startButton.hidden = true;
    retryButton.hidden = false;
    status.textContent = '';
    controls.hidden = false;
    staminaBar.hidden = true;
    minimap?.setPlaying(true);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    retryButton.focus();
  }

  retryButton.addEventListener('click', () => {
    caught = false;
    resetSpawns();
    title.textContent = 'Maze playtest';
    instructions.hidden = false;
    startButton.hidden = false;
    retryButton.hidden = true;
    minimap?.setPlaying(false);
    startButton.focus();
  });

  startButton.addEventListener('click', async () => {
    status.textContent = '';
    try {
      await canvas.requestPointerLock();
    } catch {
      showLockError();
    }
  });
  document.addEventListener('pointerlockerror', showLockError);
  document.addEventListener('pointerlockchange', () => {
    clearInput();
    controls.hidden = isPlaying();
    minimap?.setPlaying(caught || isPlaying());
    if (!isPlaying()) {
      staminaBar.hidden = true;
      (caught ? retryButton : startButton).focus();
    }
  });
  document.addEventListener('mousemove', event => {
    if (!isPlaying()) return;
    yaw -= event.movementX * mouseSensitivity;
    pitch = Math.max(-pitchLimit, Math.min(pitchLimit, pitch - event.movementY * mouseSensitivity));
  });
  window.addEventListener('keydown', event => {
    if (!isPlaying()) return;
    if (event.code === 'KeyB') {
      event.preventDefault();
      if (!event.repeat) void previewVoice();
      return;
    }
    if (event.code === 'KeyV') {
      event.preventDefault();
      if (!event.repeat) {
        voiceNoticeTime = 0;
        microphone.listen(true);
        if (repeatVoice.checked && microphone.listening) clips.begin(microphone.stream);
      }
      return;
    }
    if (!movementKeys.has(event.code)) return;
    event.preventDefault();
    heldKeys.add(event.code);
  });
  window.addEventListener('keyup', event => {
    heldKeys.delete(event.code);
    if (event.code === 'KeyV') {
      clips.finish();
      microphone.listen(false);
      voiceIndicator.hidden = true;
    }
  });
  window.addEventListener('blur', clearInput);
  document.addEventListener('visibilitychange', clearInput);

  let lastFrame = performance.now();
  mazeView.setAnimationLoop(now => {
    const elapsed = Math.min((now - lastFrame) / 1000, 0.05);
    lastFrame = now;
    const playing = isPlaying();
    const forward = Number(heldKeys.has('KeyW')) - Number(heldKeys.has('KeyS'));
    const strafe = Number(heldKeys.has('KeyD')) - Number(heldKeys.has('KeyA'));
    const sprinted = stepPlayer(maze, position, sprint, elapsed, {
      forward: playing ? forward : 0,
      strafe: playing ? strafe : 0,
      sprintHeld: heldKeys.has('ShiftLeft'),
      yaw,
    });
    const stamina = sprint.fraction;
    staminaBar.value = stamina;
    staminaBar.hidden = !playing || stamina >= 1;
    const voice = microphone.update(elapsed);
    if (playing) clips.sample(elapsed, voice.loud);

    if (enemy) {
      const { x, z } = enemy.position;
      if (playing) {
        enemy.update(elapsed, players, yaw, { forward, strafe, sprinted }, voice.detected ? position : null);
        if (enemy.caught) showCaught();
      }
      const dx = enemy.position.x - x;
      const dz = enemy.position.z - z;
      const moved = (dx !== 0 || dz !== 0) && !enemy.caught;
      enemyModel.setPose({
        ...enemy.position,
        yaw: enemy.facingYaw,
        pitch: enemy.lookPitch,
        stepMode: moved ? (enemy.state === 'chasing' ? stepModes.fast : stepModes.walk) : stepModes.idle,
      }, { dx, dz, elapsed, reposition: false });
      minimap?.update(position, enemy, isPlaying(), now);
    } else {
      enemyModel.setPose(null);
    }

    const disguised = enemy?.state === 'cautious' || enemy?.state === 'trusted';
    const distance = enemy ? Math.hypot(enemy.position.x - position.x, enemy.position.z - position.z) : Infinity;
    const pose = playing && repeatVoice.checked && !microphone.listening && enemy &&
      (disguised || clips.spatialPreview) ? voicePose() : null;
    clips.update(elapsed, microphone.context, pose, disguised && distance <= voiceClipSettings.range, disguised);
    voiceNoticeTime = Math.max(0, voiceNoticeTime - elapsed);
    let voiceLabel = '';
    if (microphone.listening) voiceLabel = voice.loud ? 'Voice detected' : 'Mic listening';
    else if (clips.spatialPreview) {
      voiceLabel = distance >= voiceClipSettings.spatialRange ?
        `Spatial test: move within ${voiceClipSettings.spatialRange} m of the mimic.` : 'Spatial voice test';
    } else if (voiceNoticeTime > 0) voiceLabel = voiceNotice;
    voiceIndicator.hidden = !isPlaying() || !voiceLabel;
    if (voiceLabel && voiceIndicator.textContent !== voiceLabel) voiceIndicator.textContent = voiceLabel;

    mazeView.render({ ...position, yaw, pitch });
  });
}

try {
  startPlaytest();
} catch (error) {
  startButton.disabled = true;
  status.textContent = 'Could not start the 3D view. Check that your browser supports WebGL 2.';
  console.error(error);
}
