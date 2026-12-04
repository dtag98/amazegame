import {
  Box3, BufferGeometry, CubicBezierCurve3, Float32BufferAttribute, Group, MathUtils,
  LineBasicMaterial, LineSegments, Mesh, PCFSoftShadowMap, PerspectiveCamera, Vector3, WebGLRenderer,
} from 'three';
import { createCaptureTorso, createExplorationSuit, createExplorationSuitFist } from '../src/exploration-suit.js';
import { availableWallClearance, suitFootprint, wallSuitPosition } from '../src/maze-presentation.js';
import { createSuitLocomotion } from '../src/suit-locomotion.js';
import { createShotgunModel, createShotgunView } from '../src/shotgun-view.js';
import { dimensions } from './maze.js';
import { createScene } from './scene.js';

const viewFov = 75;
const visorScreenWidth = 0.62;
const visorScreenLimit = 0.96;
const compactHoodRadius = 0.072;
const strikeLensMargin = 0.015;
// Reserve space for the furthest ankle target and its pitched boot, even when standing.
const gaitSuitRadius = 0.82;

export function visorZoom(visor, camera, point, zoomOut = 0) {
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
  const fit = MathUtils.clamp(Math.min(2 * visorScreenWidth / (right - left), 1.9 / (top - bottom)), 0.35, 7);
  if (zoomOut === 0) return fit;

  // Preserve the off-center visor within all four sides of the frame.
  const furthestEdge = Math.max(-left, right, top, -bottom);
  return Math.min(fit * (1 - zoomOut), visorScreenLimit / furthestEdge);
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

function fitCompactTorsoTravel(maze, x, z, dx, dz, torsoClearance) {
  // The segment check pads each wall along both axes, while the torso fit is circular.
  const clearance = Math.min(compactHoodRadius, torsoClearance * Math.SQRT1_2);
  const start = { x, z };
  const fits = fraction => maze.hasClearSegment(start, { x: x + dx * fraction, z: z + dz * fraction }, clearance);
  if (fits(1)) return 1;

  let clear = 0;
  let blocked = 1;
  for (let step = 0; step < 8; step++) {
    const middle = (clear + blocked) / 2;
    if (fits(middle)) clear = middle;
    else blocked = middle;
  }
  return clear;
}

export function setCaptureSuitPose(suit, maze, fittedRadius, { x, y, z, yaw, pitch, scale, helmetOnly, torso }, captureTorso) {
  const width = helmetOnly ? scale : availableWallClearance(maze, x, z, fittedRadius) / fittedRadius;
  suit.root.position.set(x, y, z);
  suit.root.scale.set(width, scale, width);
  suit.root.rotation.y = yaw;
  suit.helmet.rotation.set(pitch, 0, 0);
  suit.helmet.scale.set(1, width / scale, 1);

  const maxTorsoRadius = fittedRadius * scale;
  const torsoClearance = helmetOnly && torso?.side !== undefined
    ? availableWallClearance(maze, x, z, maxTorsoRadius) : width * fittedRadius;
  const torsoScale = torsoClearance / fittedRadius;
  const travel = (torso?.depth ?? 0) * torsoScale;
  const forwardX = Math.sin(yaw);
  const forwardZ = Math.cos(yaw);
  let travelFraction = 1;
  if (helmetOnly && travel !== 0) {
    // Limit the whole signed path so shorter poses still ease into the deepest one.
    const endTravel = (torso.depthLimit ?? torso.depth) * torsoScale;
    travelFraction = fitCompactTorsoTravel(maze, x, z, forwardX * endTravel, forwardZ * endTravel, torsoClearance);
  }
  const traveled = travel * travelFraction;
  const torsoOffset = traveled / width;
  const torsoWidth = (traveled === 0 ? torsoClearance
    : availableWallClearance(maze, x + forwardX * traveled, z + forwardZ * traveled, maxTorsoRadius)) / fittedRadius;
  captureTorso.pose({ torso, width, torsoWidth, torsoOffset, helmetOnly });
  if (helmetOnly && torso) {
    const neck = suit.helmet.getWorldPosition(new Vector3());
    const hoodFit = availableWallClearance(maze, neck.x, neck.z, compactHoodRadius) / compactHoodRadius;
    suit.helmet.scale.setScalar(hoodFit);
  }
}

function createCaptureSleeve(camera) {
  const rings = 9;
  const sides = 12;
  const angles = Array.from({ length: sides }, (_, index) => index * 2 * Math.PI / sides);
  const radial = angles.map(angle => [Math.cos(angle), Math.sin(angle)]);
  const geometry = new BufferGeometry();
  const positions = new Float32BufferAttribute(new Float32Array(rings * sides * 3), 3);
  const indices = [];
  for (let ring = 0; ring < rings - 1; ring++) {
    for (let side = 0; side < sides; side++) {
      const a = ring * sides + side;
      const b = ring * sides + (side + 1) % sides;
      indices.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
  geometry.setIndex(indices);
  geometry.setAttribute('position', positions);
  // Let the torso occlude the upper arm while the foreground cuff stays clear of walls.
  const upperIndices = 3 * sides * 6;
  geometry.addGroup(0, upperIndices, 0);
  geometry.addGroup(upperIndices, indices.length - upperIndices, 1);
  const mesh = new Mesh(geometry, null);
  mesh.visible = false;
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  camera.add(mesh);

  const curve = new CubicBezierCurve3();
  const center = new Vector3();
  const tangent = new Vector3();
  const radialX = new Vector3();
  const radialY = new Vector3();
  const vertex = new Vector3();
  const shoulderScale = new Vector3();
  const elbowControl = new Vector3();
  const lens = camera.near + strikeLensMargin;

  return {
    mesh,
    pose(shoulder, fist, wrist, side, cock, elbowRelease) {
      camera.worldToLocal(shoulder.getWorldPosition(curve.v0));
      curve.v3.copy(wrist).applyMatrix4(fist.matrix);
      shoulder.getWorldScale(shoulderScale);
      const shoulderRadius = 0.096 * Math.max(shoulderScale.x, shoulderScale.z);
      const cuffRadius = 0.054 * fist.scale.x;
      const shoulderFit = Math.min(1, shoulderRadius / 0.096);

      // The wrist end follows the cuff's axis as the elbow straightens.
      const bend = (1 - 0.78 * elbowRelease) * Math.min(1, curve.v0.distanceTo(curve.v3) / 0.36);
      curve.v1.copy(curve.v0).lerp(curve.v3, 0.42);
      curve.v1.x += side * 0.115 * bend;
      curve.v1.y -= 0.085 * bend;
      curve.v1.z += 0.060 * elbowRelease * (1 - 0.50 * shoulderFit);
      curve.v2.copy(wrist).add(vertex.set(0, 0.105, 0)).applyMatrix4(fist.matrix);
      curve.v2.z = Math.min(curve.v2.z, -lens);

      const elbowTuck = MathUtils.lerp(0.070, 0.112, shoulderFit);
      elbowControl.set(-side * 0.040 * shoulderFit, -0.050 * shoulderFit, -elbowTuck).add(curve.v0);
      // Solve the first control point so the loaded elbow sits one third along the sleeve.
      elbowControl.multiplyScalar(27).addScaledVector(curve.v0, -8).addScaledVector(curve.v2, -6)
        .sub(curve.v3).divideScalar(12);
      curve.v1.lerp(elbowControl, cock * (1 - elbowRelease));
      curve.v1.z = Math.min(curve.v1.z, -lens);

      for (let ring = 0; ring < rings; ring++) {
        const t = ring / (rings - 1);
        curve.getPoint(t, center);
        curve.getTangent(t, tangent);
        radialX.set(1, 0, 0).addScaledVector(tangent, -tangent.x);
        if (radialX.lengthSq() < 1e-4) radialX.set(0, 1, 0).addScaledVector(tangent, -tangent.y);
        radialX.normalize();
        radialY.crossVectors(tangent, radialX);
        const paddedRadius = MathUtils.lerp(shoulderRadius, cuffRadius, t) * (1 + 0.22 * Math.sin(Math.PI * t));
        const radius = Math.min(paddedRadius, Math.max(0, -center.z - lens));
        for (const [index, [x, y]] of radial.entries()) {
          vertex.copy(center).addScaledVector(radialX, x * radius).addScaledVector(radialY, y * radius);
          positions.setXYZ(ring * sides + index, vertex.x, vertex.y, vertex.z);
        }
      }
      positions.needsUpdate = true;
      geometry.computeVertexNormals();
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
    },
  };
}

export function createCaptureStrike(suit, camera, captureTorso) {
  const fist = new Group();
  fist.visible = false;
  camera.add(fist);
  const sleeve = createCaptureSleeve(camera);
  let model;

  return {
    fist,
    sleeve: sleeve.mesh,
    pose(strike) {
      fist.visible = sleeve.mesh.visible = Boolean(strike);
      if (!strike) return;
      const { raise, cock, elbowRelease, sweep, drive } = strike;
      if (!model) {
        // The screen position can cross center, but the cuff stays on this arm.
        const side = strike.side;
        const hand = createExplorationSuitFist(suit, side);
        const upperFabric = hand.fabric.clone();
        upperFabric.depthTest = true;
        model = { ...hand, upperFabric, side, shoulder: captureTorso.shoulder(side), bounds: new Box3().setFromObject(hand.root, true) };
        sleeve.mesh.material = [upperFabric, hand.fabric];
        fist.add(model.root);
      }
      const { side } = model;

      // A wall-fitted visor can need more zoom than the foreground hand does.
      const zoomFit = Math.min(1, 1.65 * Math.min(camera.aspect, 1.85) / camera.zoom);
      fist.scale.setScalar(0.82 * zoomFit);
      fist.rotation.set(
        -0.78 - 0.20 * raise + 0.10 * cock - 0.48 * sweep,
        side * (0.50 - 0.08 * raise + 0.17 * cock - 0.48 * sweep),
        side * (-0.94 + 0.18 * raise - 0.12 * cock + 0.62 * sweep),
      );
      fist.updateMatrix();
      const { min, max } = model.bounds;
      const { elements } = fist.matrix;
      // Budget for the frontmost possible point even as the fist rotates into the lens.
      const reach = Math.max(min.x * elements[2], max.x * elements[2]) +
        Math.max(min.y * elements[6], max.y * elements[6]) + Math.max(min.z * elements[10], max.z * elements[10]);
      const depth = Math.max(0.36 - 0.06 * raise + 0.10 * cock - 0.267 * drive, camera.near + strikeLensMargin + reach);
      // Use the fitted visor zoom so the hand crosses the same part of the frame at any aspect ratio.
      const halfHeight = depth * Math.tan(MathUtils.degToRad(camera.fov / 2)) / camera.zoom;
      const arc = 4 * sweep * (1 - sweep);
      const across = side * (1.55 - 0.88 * raise + 0.10 * cock - 0.86 * sweep + 0.10 * arc);
      const vertical = -0.72 + 0.36 * raise + 0.04 * cock + 0.44 * sweep - 0.09 * arc;
      fist.position.set(across * halfHeight * camera.aspect, vertical * halfHeight, -depth);
      fist.updateMatrix();
      sleeve.pose(model.shoulder, fist, model.wrist, side, cock, elbowRelease);
    },
    dispose() {
      fist.removeFromParent();
      sleeve.dispose();
      model?.upperFabric.dispose();
      model?.dispose();
      model = undefined;
    },
  };
}

export function createMazeSuitLocomotion(suit, maze, fittedRadius, { mimic = false } = {}) {
  const locomotion = createSuitLocomotion(maze, { mimic });
  const radius = fittedRadius ? Math.max(fittedRadius, gaitSuitRadius) : undefined;
  let moving = false;
  let previousX;
  let previousZ;
  let visualPosition;

  return {
    setPose({ x, z, yaw, pitch = 0, stepMode }, motion) {
      const { dx = 0, dz = 0, elapsed = 0, reposition = false, stepBeat } = motion ?? {};
      if (radius && (x !== previousX || z !== previousZ)) {
        visualPosition = wallSuitPosition(maze, x, z, radius);
        previousX = x;
        previousZ = z;
      }
      const visual = visualPosition ?? { x, z };
      const gait = locomotion.update({ ...visual, yaw, scaleX: 1, scaleZ: 1, stepMode, elapsed, dx, dz, reposition, stepBeat });
      if (gait || moving) suit.setGait(gait);
      moving = Boolean(gait);
      suit.root.position.set(visual.x, 0, visual.z);
      suit.root.rotation.y = yaw;
      suit.helmet.rotation.set(pitch, 0, 0);
    },
    reset() {
      locomotion.reset();
      suit.setGait(undefined);
      moving = false;
    },
  };
}

function mountShotgun(root) {
  const shoulder = root.getObjectByName('Right sleeve');
  const elbow = root.getObjectByName('Right elbow');
  const glove = root.getObjectByName('Right glove');
  const mount = new Group();
  const shotgun = createShotgunModel();
  for (const { material } of shotgun.children) {
    material.emissive.copy(material.color);
    material.emissiveIntensity = 0.2;
  }
  const gripScale = 0.82;
  shotgun.scale.setScalar(gripScale);
  // The suit faces +Z and the model points down -Z. Center the grip in the glove.
  shotgun.rotation.y = Math.PI;
  shotgun.position.set(0, 0.115 * gripScale, 0.115 * gripScale);
  mount.add(shotgun);
  root.add(mount);

  return {
    setPitch(pitch) {
      const aim = MathUtils.clamp(pitch, -0.68, 0.68);
      shoulder.rotation.x = -0.63 + aim * 0.5;
      elbow.rotation.x = -0.93;
      glove.getWorldPosition(mount.position);
      root.worldToLocal(mount.position);
      mount.rotation.x = aim;
    },
    dispose() {
      mount.removeFromParent();
      disposeScene(mount);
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
  const strikeRigs = new WeakMap();
  const projectedPoint = new Vector3();
  const lightAim = new Vector3();
  let fittedSuitRadius;
  let shotgunView;
  let shotTracers;
  let shotAt = -Infinity;
  let disposed = false;
  host.append(canvas);

  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    shotgunView?.resize(camera.aspect);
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

    showShotgunShot({ origin, pellets }, local) {
      if (!shotTracers) {
        shotTracers = new LineSegments(new BufferGeometry(), new LineBasicMaterial({
          color: 0xffd78a, transparent: true, depthWrite: false,
        }));
        shotTracers.geometry.setAttribute('position', new Float32BufferAttribute(pellets.length * 6, 3));
        shotTracers.frustumCulled = false;
        scene.add(shotTracers);
      }
      const muzzle = local ? new Vector3(0.12, -0.17, -0.45).applyMatrix4(camera.matrixWorld) : undefined;
      const vertices = shotTracers.geometry.getAttribute('position');
      for (const [index, end] of pellets.entries()) {
        const length = Math.hypot(end.x - origin.x, end.y - origin.y, end.z - origin.z);
        const start = muzzle && length > 0.8 ? muzzle : origin;
        vertices.setXYZ(index * 2, start.x, start.y, start.z);
        vertices.setXYZ(index * 2 + 1, end.x, end.y, end.z);
      }
      vertices.needsUpdate = true;
      shotAt = undefined;
    },

    clearShotgunShot() {
      shotAt = -Infinity;
      if (shotTracers) shotTracers.visible = false;
    },

    addSuit({ fitWalls = false, capture = false, mimic = false, holdsShotgun = false } = {}) {
      const suit = createExplorationSuit({ height: 1.7 });
      suit.helmet.rotation.order = 'YXZ';
      scene.add(suit.root);
      if (fitWalls || capture) fittedSuitRadius ??= suitFootprint(suit);
      const visor = capture ? suit.helmet.getObjectByName('Visor') : undefined;
      const captureTorso = capture ? createCaptureTorso(suit) : undefined;
      const strikeRig = capture ? createCaptureStrike(suit, camera, captureTorso) : undefined;
      if (strikeRig) strikeRigs.set(visor, strikeRig);
      const gait = capture ? undefined : createMazeSuitLocomotion(suit, maze, fitWalls ? fittedSuitRadius : undefined, { mimic });
      const heldShotgun = holdsShotgun ? mountShotgun(suit.root) : undefined;
      let glove;
      let gloveMaterial;
      const actor = {
        visor,
        setPose(pose, motion) {
          suit.root.visible = Boolean(pose);
          if (!pose) return;
          if (capture) {
            setCaptureSuitPose(suit, maze, fittedSuitRadius, pose, captureTorso);
            return;
          }
          gait.setPose(pose, motion);
          heldShotgun?.setPitch(pose.pitch);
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
          if (strikeRig) {
            strikeRigs.delete(visor);
            strikeRig.dispose();
          }
          glove?.removeFromParent();
          gloveMaterial?.dispose();
          glove = gloveMaterial = undefined;
          heldShotgun?.dispose();
          suit.dispose();
        },
      };
      suits.add(actor);
      return actor;
    },

    setAnimationLoop(callback) {
      renderer.setAnimationLoop(callback);
    },

    render({ x, z, yaw, pitch, roll = 0, visor, focus, framing = 0, zoomOut = 0, strike, showShotgun = false }) {
      if (!contextAvailable()) return false;
      camera.position.set(x, dimensions.eyeHeight, z);
      camera.rotation.set(pitch, yaw, roll);
      setZoom(1);
      const framed = visor && focus && framing > 0;
      if (framed) {
        camera.updateMatrixWorld();
        visor.updateWorldMatrix(true, false);
        setZoom(MathUtils.lerp(1, visorZoom(visor, camera, projectedPoint, zoomOut), framing));
      }
      const strikeRig = visor && strikeRigs.get(visor);
      strikeRig?.pose(strike);
      if (framed) {
        camera.worldToLocal(lightAim.copy(focus));
        if (strike && strikeRig) {
          lightAim.lerp(strikeRig.fist.position,
            0.20 * strike.raise + 0.04 * strike.cock + 0.18 * strike.sweep + 0.30 * strike.drive);
        }
        aimCaptureLight(lightAim, framing);
      } else {
        aimCaptureLight();
      }
      // Start the flash on its first rendered frame, including on slow devices.
      const now = performance.now();
      shotAt ??= now;
      const shotAge = now - shotAt;
      if (shotTracers) {
        shotTracers.visible = !strike && shotAge < 115;
        shotTracers.material.opacity = Math.max(0, 1 - shotAge / 115) * 0.85;
      }
      renderer.render(scene, camera);
      if (showShotgun) {
        if (!shotgunView) {
          shotgunView = createShotgunView(viewFov);
          shotgunView.resize(camera.aspect);
        }
        shotgunView.render(renderer, Math.max(0, 1 - shotAge / 230));
      }
      return contextAvailable();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setAnimationLoop(null);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      for (const suit of suits) suit.dispose();
      if (shotgunView) {
        disposeScene(shotgunView.scene);
        shotgunView.scene.clear();
        shotgunView = undefined;
      }
      disposeScene(scene);
      scene.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
