import { PCFSoftShadowMap, PerspectiveCamera, WebGLRenderer } from 'three';
import { createExplorationSuit } from '../src/exploration-suit.js';
import { availableWallClearance, suitFootprint } from '../src/maze-presentation.js';
import { dimensions } from './maze.js';
import { createScene } from './scene.js';

const revealedHeadTilt = Math.PI / 24;

function disposeScene(scene) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  scene.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    if (Array.isArray(object.material)) {
      for (const material of object.material) materials.add(material);
    } else if (object.material) {
      materials.add(object.material);
    }
    object.shadow?.dispose();
  });

  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value?.isTexture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
  for (const geometry of geometries) geometry.dispose();
}

export function createMazeView(host, maze) {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const camera = new PerspectiveCamera(75, 1, 0.05, 120);
  camera.rotation.order = 'YXZ';

  let scene;
  try {
    scene = createScene(maze, dimensions.wallHeight, camera);
  } catch (error) {
    renderer.dispose();
    renderer.forceContextLoss();
    throw error;
  }

  const canvas = renderer.domElement;
  const suits = new Set();
  let fittedSuitRadius;
  let disposed = false;
  host.append(canvas);

  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(host);
  window.addEventListener('resize', resize);
  resize();

  return {
    canvas,

    addSuit({ fitWalls = false } = {}) {
      const suit = createExplorationSuit({ height: 1.7 });
      suit.helmet.rotation.order = 'YXZ';
      scene.add(suit.root);
      if (fitWalls) fittedSuitRadius ??= suitFootprint(suit);
      const actor = {
        setPose(pose) {
          suit.root.visible = Boolean(pose);
          if (!pose) return;
          const { x, z, yaw, pitch = 0, headYaw = 0, revealed = false } = pose;
          if (fitWalls && (x !== suit.root.position.x || z !== suit.root.position.z)) {
            const scale = availableWallClearance(maze, x, z, fittedSuitRadius) / fittedSuitRadius;
            suit.root.scale.x = scale;
            suit.root.scale.z = scale;
          }
          suit.root.position.set(x, 0, z);
          suit.root.rotation.y = yaw;
          suit.helmet.rotation.set(pitch, headYaw, revealed ? revealedHeadTilt : 0);
        },
        dispose() {
          suits.delete(actor);
          suit.dispose();
        },
      };
      suits.add(actor);
      return actor;
    },

    setAnimationLoop(callback) {
      renderer.setAnimationLoop(callback);
    },

    render({ x, z, yaw, pitch }) {
      camera.position.set(x, dimensions.eyeHeight, z);
      camera.rotation.set(pitch, yaw, 0);
      renderer.render(scene, camera);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setAnimationLoop(null);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      for (const suit of suits) suit.dispose();
      disposeScene(scene);
      scene.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
