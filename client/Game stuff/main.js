import { PCFSoftShadowMap, PerspectiveCamera, WebGLRenderer } from 'three';
import { createExplorationSuit } from '../src/exploration-suit.js';
import { createEnemy } from './enemy.js';
import { layout } from './layout.js';
import { movementVector } from './keyboard-motion.js';
import { createMaze, dimensions, movePlayer } from './maze.js';
import { createMicrophone } from './microphone.js';
import { createMinimap, debugSettings } from './minimap.js';
import { createScene } from './scene.js';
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
const revealedHeadTilt = Math.PI / 24;

function startPlaytest() {
  const maze = createMaze(layout);
  let spawn;
  let position;
  let sprint;
  let enemy;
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
    clearInput();
  }

  resetSpawns();
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const camera = new PerspectiveCamera(75, 1, 0.05, 120);
  camera.rotation.order = 'YXZ';
  const scene = createScene(maze, dimensions.wallHeight, camera);
  const { root: enemyModel, helmet: enemyHelmet } = createExplorationSuit({ height: 1.7 });
  enemyHelmet.rotation.order = 'YXZ';
  scene.add(enemyModel);
  const minimap = createMinimap(maze, debugSettings, {
    getEnemy: () => enemy,
    reset: resetSpawns,
    voice: { count: () => clips.count, playLatest: () => clips.playLatest(microphone.context) },
  });
  minimap?.setPlaying(false);
  const canvas = renderer.domElement;
  view.append(canvas);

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

  function resize() {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(view.clientWidth, view.clientHeight, false);
    camera.aspect = view.clientWidth / view.clientHeight;
    camera.updateProjectionMatrix();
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
  window.addEventListener('resize', resize);
  resize();

  let lastFrame = performance.now();
  renderer.setAnimationLoop(now => {
    const elapsed = Math.min((now - lastFrame) / 1000, 0.05);
    lastFrame = now;
    const playing = isPlaying();
    const forward = Number(heldKeys.has('KeyW')) - Number(heldKeys.has('KeyS'));
    const strafe = Number(heldKeys.has('KeyD')) - Number(heldKeys.has('KeyA'));
    const direction = movementVector(forward, strafe, yaw);

    const move = playing && (forward || strafe) ? distance => {
      const dx = direction.x * distance;
      const dz = direction.z * distance;
      const { x, z } = position;
      movePlayer(maze, position, dx, dz, dimensions.playerRadius);
      return position.x !== x || position.z !== z;
    } : undefined;
    const sprinted = sprint.update(elapsed, heldKeys.has('ShiftLeft'), move);
    const stamina = sprint.fraction;
    staminaBar.value = stamina;
    staminaBar.hidden = !playing || stamina >= 1;
    const voice = microphone.update(elapsed);
    if (playing) clips.sample(elapsed, voice.loud);

    enemyModel.visible = Boolean(enemy);
    if (enemy) {
      if (playing) {
        enemy.update(elapsed, players, yaw, { forward, strafe, sprinted }, voice.detected ? position : null);
        if (enemy.caught) showCaught();
      }
      enemyModel.position.x = enemy.position.x;
      enemyModel.position.z = enemy.position.z;
      enemyModel.rotation.y = enemy.yaw;
      enemyHelmet.rotation.x = enemy.lookPitch;
      enemyHelmet.rotation.y = enemy.headYaw;
      const revealed = enemy.state === 'chasing' || enemy.state === 'searching';
      enemyHelmet.rotation.z = revealed ? revealedHeadTilt : 0;
      minimap?.update(position, enemy, isPlaying(), now);
    }

    const disguised = enemy?.state === 'cautious' || enemy?.state === 'trusted';
    const distance = enemy ? Math.hypot(enemy.position.x - position.x, enemy.position.z - position.z) : Infinity;
    const pose = playing && repeatVoice.checked && !microphone.listening && enemy &&
      (disguised || clips.spatialPreview) ? voicePose() : null;
    clips.update(elapsed, microphone.context, pose, disguised && distance <= voiceClipSettings.range);
    voiceNoticeTime = Math.max(0, voiceNoticeTime - elapsed);
    let voiceLabel = '';
    if (microphone.listening) voiceLabel = voice.loud ? 'Voice detected' : 'Mic listening';
    else if (clips.spatialPreview) {
      voiceLabel = distance >= voiceClipSettings.spatialRange ?
        `Spatial test: move within ${voiceClipSettings.spatialRange} m of the mimic.` : 'Spatial voice test';
    } else if (voiceNoticeTime > 0) voiceLabel = voiceNotice;
    voiceIndicator.hidden = !isPlaying() || !voiceLabel;
    if (voiceLabel && voiceIndicator.textContent !== voiceLabel) voiceIndicator.textContent = voiceLabel;

    camera.position.set(position.x, dimensions.eyeHeight, position.z);
    camera.rotation.set(pitch, yaw, 0);
    renderer.render(scene, camera);
  });
}

try {
  startPlaytest();
} catch (error) {
  startButton.disabled = true;
  status.textContent = 'Could not start the 3D view. Check that your browser supports WebGL 2.';
  console.error(error);
}
