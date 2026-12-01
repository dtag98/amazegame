import { MathUtils, PCFSoftShadowMap, PerspectiveCamera, Vector3, WebGLRenderer } from 'three';
import { createExplorationSuit } from '../src/exploration-suit.js';
import { availableWallClearance, fitSuitToWalls, suitFootprint } from '../src/maze-presentation.js';
import { createSuitLocomotion } from '../src/suit-locomotion.js';
import { dimensions } from './maze.js';
import { createScene } from './scene.js';

const viewFov = 75;
const visorScreenWidth = 0.62;
// Reserve space for the furthest ankle target and its pitched boot, even when standing.
const gaitSuitRadius = 0.82;

export function visorZoom(visor, camera, point) {
  const positions = visor.geometry.getAttribute('position');
  let left = Infinity;
  let right = -Infinity;
  let top = -Infinity;
  let bottom = Infinity;
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index).applyMatrix4(visor.matrixWorld);
    point.applyMatrix4(camera.matrixWorldInverse);
    if (point.z > -camera.near) return 1;
    point.applyMatrix4(camera.projectionMatrix);
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.max(top, point.y);
    bottom = Math.min(bottom, point.y);
  }
  // Keep the visor on screen on unusually wide viewports.
  return MathUtils.clamp(Math.min(2 * visorScreenWidth / (right - left), 1.9 / (top - bottom)), 0.35, 7);
}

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

export function setCaptureSuitPose(suit, maze, fittedRadius, { x, y, z, yaw, pitch, scale, helmetOnly }) {
  const width = helmetOnly ? scale : availableWallClearance(maze, x, z, fittedRadius) / fittedRadius;
  suit.root.position.set(x, y, z);
  suit.root.scale.set(width, scale, width);
  suit.root.rotation.y = yaw;
  suit.helmet.rotation.set(pitch, 0, 0);
  suit.helmet.scale.y = width / scale;
  for (const part of suit.root.children) part.visible = !helmetOnly || part === suit.helmet;
}

export function createMazeSuitLocomotion(suit, maze, fittedRadius, { mimic = false } = {}) {
  const locomotion = createSuitLocomotion(maze, { mimic });
  const radius = fittedRadius ? Math.max(fittedRadius, gaitSuitRadius) : undefined;
  if (radius) suit.root.matrixAutoUpdate = false;
  let moving = false;
  let scaleX = 1;
  let scaleZ = 1;
  let previousX;
  let previousZ;

  return {
    setPose({ x, z, yaw, pitch = 0, stepMode }, motion) {
      const { dx = 0, dz = 0, elapsed = 0, reposition = false, stepBeat } = motion ?? {};
      if (radius && (x !== previousX || z !== previousZ)) {
        ({ scaleX, scaleZ } = fitSuitToWalls(maze, x, z, radius));
        previousX = x;
        previousZ = z;
      }
      const gait = locomotion.update({ x, z, yaw, scaleX, scaleZ, stepMode, elapsed, dx, dz, reposition, stepBeat });
      if (gait || moving) suit.setGait(gait);
      moving = Boolean(gait);
      suit.root.position.set(x, 0, z);
      suit.root.scale.x = scaleX;
      suit.root.scale.z = scaleZ;
      suit.root.rotation.y = yaw;
      if (radius) {
        const cosine = Math.cos(yaw);
        const sine = Math.sin(yaw);
        // Compress across world walls after turning the suit, preserving space along the corridor.
        suit.root.matrix.set(
          scaleX * cosine, 0, scaleX * sine, x,
          0, suit.root.scale.y, 0, 0,
          -scaleZ * sine, 0, scaleZ * cosine, z,
          0, 0, 0, 1,
        );
        suit.root.matrixWorldNeedsUpdate = true;
      }
      suit.helmet.rotation.set(pitch, 0, 0);
    },
    reset() {
      locomotion.reset();
      suit.setGait(undefined);
      moving = false;
    },
  };
}

export function createMazeView(host, maze) {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const camera = new PerspectiveCamera(viewFov, 1, 0.05, 120);
  camera.rotation.order = 'YXZ';

  let scene;
  let aimCaptureLight;
  try {
    ({ scene, aimCaptureLight } = createScene(maze, dimensions.wallHeight, camera));
  } catch (error) {
    renderer.dispose();
    renderer.forceContextLoss();
    throw error;
  }

  const canvas = renderer.domElement;
  const suits = new Set();
  const projectedPoint = new Vector3();
  const lightAim = new Vector3();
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

  function setZoom(zoom) {
    if (camera.zoom === zoom) return;
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
  }

  function contextAvailable() {
    return !disposed && !renderer.getContext().isContextLost();
  }

  return {
    canvas,
    contextAvailable,

    addSuit({ fitWalls = false, capture = false, mimic = false } = {}) {
      const suit = createExplorationSuit({ height: 1.7 });
      suit.helmet.rotation.order = 'YXZ';
      scene.add(suit.root);
      if (fitWalls || capture) fittedSuitRadius ??= suitFootprint(suit);
      const visor = capture ? suit.helmet.getObjectByName('Visor') : undefined;
      const gait = capture ? undefined : createMazeSuitLocomotion(suit, maze, fitWalls ? fittedSuitRadius : undefined, { mimic });
      let glove;
      let gloveMaterial;
      const actor = {
        visor,
        setPose(pose, motion) {
          suit.root.visible = Boolean(pose);
          if (!pose) return;
          if (capture) {
            setCaptureSuitPose(suit, maze, fittedSuitRadius, pose);
            return;
          }
          gait.setPose(pose, motion);
        },
        resetLocomotion() {
          gait?.reset();
        },
        setGrab(side, amount) {
          if (glove) glove.visible = amount > 0;
          if (amount <= 0) return;
          if (!glove) {
            glove = suit.root.getObjectByName(side > 0 ? 'Right glove' : 'Left glove').clone();
            glove.traverse(object => {
              if (!object.isMesh) return;
              gloveMaterial ??= object.material.clone();
              gloveMaterial.transparent = true;
              gloveMaterial.depthTest = false;
              gloveMaterial.depthWrite = false;
              object.material = gloveMaterial;
              object.castShadow = false;
              object.receiveShadow = false;
              object.renderOrder = 1;
            });
            glove.scale.setScalar(0.82);
            camera.add(glove);
          }
          const depth = 0.24;
          const edge = depth * Math.tan(MathUtils.degToRad(viewFov / 2)) * camera.aspect;
          glove.position.set(side * (edge + 0.025 - 0.12 * amount), -0.095, -depth);
          glove.rotation.set(-0.6, side * -0.25, side * -1.3);
          gloveMaterial.opacity = Math.min(1, amount * 2);
        },
        dispose() {
          suits.delete(actor);
          glove?.removeFromParent();
          gloveMaterial?.dispose();
          glove = gloveMaterial = undefined;
          suit.dispose();
        },
      };
      suits.add(actor);
      return actor;
    },

    setAnimationLoop(callback) {
      renderer.setAnimationLoop(callback);
    },

    render({ x, z, yaw, pitch, roll = 0, visor, focus, framing = 0 }) {
      if (!contextAvailable()) return false;
      camera.position.set(x, dimensions.eyeHeight, z);
      camera.rotation.set(pitch, yaw, roll);
      setZoom(1);
      if (visor && focus && framing > 0) {
        camera.updateMatrixWorld();
        visor.updateWorldMatrix(true, false);
        setZoom(MathUtils.lerp(1, visorZoom(visor, camera, projectedPoint), framing));
        aimCaptureLight(camera.worldToLocal(lightAim.copy(focus)), framing);
      } else {
        aimCaptureLight();
      }
      renderer.render(scene, camera);
      return contextAvailable();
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
