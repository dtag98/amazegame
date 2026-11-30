import { PCFSoftShadowMap, PerspectiveCamera, WebGLRenderer } from 'three';
import { createExplorationSuit } from '../src/exploration-suit.js';
import { createEnemy } from './enemy.js';
import { layout } from './layout.js';
import { createMaze, dimensions, movePlayer } from './maze.js';
import { createMinimap, debugSettings } from './minimap.js';
import { createScene } from './scene.js';
import { choosePlayerSpawn } from './spawn.js';
import { createSprint } from './sprint.js';
import './style.css';

const view = document.querySelector('#view');
const controls = document.querySelector('#controls');
const startButton = document.querySelector('#start');
const status = document.querySelector('#status');
const staminaBar = document.querySelector('#stamina');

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
  const players = [];

  function resetSpawns() {
    spawn = choosePlayerSpawn(layout, maze, dimensions.playerRadius, Math.random, spawn);
    position = spawn.position;
    players[0] = position;
    yaw = spawn.yaw;
    pitch = 0;
    sprint = createSprint();
    enemy = createEnemy({ layout, maze, player: position });
    heldKeys.clear();
  }

  resetSpawns();
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const camera = new PerspectiveCamera(75, 1, 0.05, 120);
  camera.rotation.order = 'YXZ';
  const scene = createScene(maze, dimensions.wallHeight, camera);
  const { root: enemyModel, helmet: enemyHelmet } = createExplorationSuit({ height: 1.7 });
  scene.add(enemyModel);
  const minimap = createMinimap(maze, debugSettings, { getEnemy: () => enemy, reset: resetSpawns });
  minimap?.setPlaying(false);
  const canvas = renderer.domElement;
  view.append(canvas);

  const isPlaying = () => document.pointerLockElement === canvas;

  function resize() {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(view.clientWidth, view.clientHeight, false);
    camera.aspect = view.clientWidth / view.clientHeight;
    camera.updateProjectionMatrix();
  }

  function showLockError() {
    status.textContent = 'Could not capture the mouse. Click Start playtest to try again.';
  }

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
    heldKeys.clear();
    controls.hidden = isPlaying();
    minimap?.setPlaying(isPlaying());
    if (!isPlaying()) {
      staminaBar.hidden = true;
      startButton.focus();
    }
  });
  document.addEventListener('mousemove', event => {
    if (!isPlaying()) return;
    yaw -= event.movementX * mouseSensitivity;
    pitch = Math.max(-pitchLimit, Math.min(pitchLimit, pitch - event.movementY * mouseSensitivity));
  });
  window.addEventListener('keydown', event => {
    if (!isPlaying() || !movementKeys.has(event.code)) return;
    event.preventDefault();
    heldKeys.add(event.code);
  });
  window.addEventListener('keyup', event => heldKeys.delete(event.code));
  window.addEventListener('blur', () => heldKeys.clear());
  document.addEventListener('visibilitychange', () => heldKeys.clear());
  window.addEventListener('resize', resize);
  resize();

  let lastFrame = performance.now();
  renderer.setAnimationLoop(now => {
    const elapsed = Math.min((now - lastFrame) / 1000, 0.05);
    lastFrame = now;
    const playing = isPlaying();
    const forward = Number(heldKeys.has('KeyW')) - Number(heldKeys.has('KeyS'));
    const strafe = Number(heldKeys.has('KeyD')) - Number(heldKeys.has('KeyA'));
    const magnitude = Math.hypot(forward, strafe);

    const move = playing && magnitude > 0 ? distance => {
      const dx = (Math.cos(yaw) * strafe - Math.sin(yaw) * forward) * distance / magnitude;
      const dz = (-Math.sin(yaw) * strafe - Math.cos(yaw) * forward) * distance / magnitude;
      const { x, z } = position;
      movePlayer(maze, position, dx, dz, dimensions.playerRadius);
      return position.x !== x || position.z !== z;
    } : undefined;
    sprint.update(elapsed, heldKeys.has('ShiftLeft'), move);
    const stamina = sprint.fraction;
    staminaBar.value = stamina;
    staminaBar.hidden = !playing || stamina >= 1;

    enemyModel.visible = Boolean(enemy);
    if (enemy) {
      if (playing) enemy.update(elapsed, players, yaw);
      enemyModel.position.x = enemy.position.x;
      enemyModel.position.z = enemy.position.z;
      enemyModel.rotation.y = enemy.yaw;
      enemyHelmet.rotation.x = enemy.pitch;
      const revealed = enemy.state === 'chasing' || enemy.state === 'searching';
      enemyHelmet.rotation.z = revealed ? revealedHeadTilt : 0;
      minimap?.update(position, enemy, playing, now);
    }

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
