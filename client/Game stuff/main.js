import { PCFSoftShadowMap, PerspectiveCamera, WebGLRenderer } from 'three';
import { layout, spawn } from './layout.js';
import { createMaze, dimensions, movePlayer } from './maze.js';
import { createScene } from './scene.js';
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

function startPlaytest() {
  const maze = createMaze(layout);
  const position = maze.cellCenter(spawn.row, spawn.column);
  const sprint = createSprint();
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const camera = new PerspectiveCamera(75, 1, 0.05, 120);
  camera.rotation.order = 'YXZ';
  const scene = createScene(maze, dimensions.wallHeight, camera);
  const canvas = renderer.domElement;
  view.append(canvas);

  let yaw = spawn.yaw;
  let pitch = 0;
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
    const forward = Number(heldKeys.has('KeyW')) - Number(heldKeys.has('KeyS'));
    const strafe = Number(heldKeys.has('KeyD')) - Number(heldKeys.has('KeyA'));
    const magnitude = Math.hypot(forward, strafe);

    const move = isPlaying() && magnitude > 0 ? distance => {
      const dx = (Math.cos(yaw) * strafe - Math.sin(yaw) * forward) * distance / magnitude;
      const dz = (-Math.sin(yaw) * strafe - Math.cos(yaw) * forward) * distance / magnitude;
      const { x, z } = position;
      movePlayer(maze, position, dx, dz, dimensions.playerRadius);
      return position.x !== x || position.z !== z;
    } : undefined;
    sprint.update(elapsed, heldKeys.has('ShiftLeft'), move);
    const stamina = sprint.fraction;
    staminaBar.value = stamina;
    staminaBar.hidden = !isPlaying() || stamina >= 1;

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
