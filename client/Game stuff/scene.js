import * as THREE from 'three';
import { createCeilingTexture, createFloorMaps, createWallTexture, wallTextureUV } from './materials.js';

const flashlightSettings = Object.freeze({
  color: 0xfff4df,
  intensity: 90,
  distance: 12,
  angle: Math.PI / 8,
  penumbra: 0.35,
  decay: 2,
});

export function createEnemyModel() {
  const height = 1.7;
  const geometry = new THREE.CylinderGeometry(0.08, 0.08, height, 8);
  const vertices = geometry.getAttribute('position');
  const colors = [];
  for (let i = 0; i < vertices.count; i++) {
    const shade = vertices.getZ(i) >= 0.05 ? 1 : 0.55;
    colors.push(shade, shade, shade);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const model = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ color: 0xec303e, vertexColors: true }),
  );
  model.position.y = height / 2;
  return model;
}

function wallGeometry({ bounds, columns, rows, walls }, height) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const cornerDistances = Array.from({ length: 4 }, () => new Set());

  // Each straight wall face shares a strip so texture details cross quad edges.
  const stripFor = (line, side) => Math.imul(line + side * 69, 2654435761) >>> 30;

  function quad(vertices, uAxis, strip, topEdge) {
    const start = positions.length / 3;
    const origin = uAxis === 0 ? bounds.minX : bounds.minZ;
    for (const vertex of vertices) {
      positions.push(...vertex);
      const heightFraction = topEdge === undefined
        ? vertex[1] / height
        : 0.4 + (vertex[2] - topEdge) / height;
      uvs.push(...wallTextureUV(vertex[uAxis] - origin, heightFraction, strip));
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }

  function recordCorner(x, z, horizontalStrip, verticalStrip) {
    cornerDistances[horizontalStrip].add(x - bounds.minX);
    cornerDistances[verticalStrip].add(z - bounds.minZ);
  }

  for (let row = 0; row < rows.length; row++) {
    const { min: north, max: south } = rows[row];
    for (let column = 0; column < columns.length; column++) {
      if (!walls[row][column]) continue;
      const { min: west, max: east } = columns[column];
      const bottomNW = [west, 0, north];
      const bottomNE = [east, 0, north];
      const bottomSE = [east, 0, south];
      const bottomSW = [west, 0, south];
      const topNW = [west, height, north];
      const topNE = [east, height, north];
      const topSE = [east, height, south];
      const topSW = [west, height, south];

      const northFace = !walls[row - 1]?.[column];
      const southFace = !walls[row + 1]?.[column];
      const westFace = !walls[row][column - 1];
      const eastFace = !walls[row][column + 1];
      const northStrip = stripFor(row, 1);
      const southStrip = stripFor(row, 2);
      const westStrip = stripFor(column, 3);
      const eastStrip = stripFor(column, 4);

      quad([topSW, topSE, topNE, topNW], 0, stripFor(row, 0), north);
      if (northFace) quad([bottomNE, bottomNW, topNW, topNE], 0, northStrip);
      if (southFace) quad([bottomSW, bottomSE, topSE, topSW], 0, southStrip);
      if (westFace) quad([bottomNW, bottomSW, topSW, topNW], 2, westStrip);
      if (eastFace) quad([bottomSE, bottomNE, topNE, topSE], 2, eastStrip);

      if (northFace && westFace) recordCorner(west, north, northStrip, westStrip);
      if (northFace && eastFace) recordCorner(east, north, northStrip, eastStrip);
      if (southFace && westFace) recordCorner(west, south, southStrip, westStrip);
      if (southFace && eastFace) recordCorner(east, south, southStrip, eastStrip);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return { geometry, cornerDistances: cornerDistances.map((distances) => [...distances]) };
}

export function createScene(maze, wallHeight, camera) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x07090c);
  scene.add(new THREE.AmbientLight(0xffffff, 0.015));

  const { color, intensity, distance, angle, penumbra, decay } = flashlightSettings;
  const flashlight = new THREE.SpotLight(color, intensity, distance, angle, penumbra, decay);
  const eyeOffset = -0.12;
  flashlight.position.set(0, eyeOffset, 0);
  flashlight.target.position.set(0, eyeOffset, -1);
  flashlight.castShadow = true;
  flashlight.shadow.mapSize.set(1024, 1024);
  flashlight.shadow.camera.near = 0.1;
  flashlight.shadow.bias = -0.0001;
  flashlight.shadow.normalBias = 0.01;
  camera.add(flashlight, flashlight.target);
  scene.add(camera);

  const { geometry, cornerDistances } = wallGeometry(maze, wallHeight);
  const wallMaterial = new THREE.MeshStandardMaterial({
    map: createWallTexture(cornerDistances),
    roughness: 1,
    shadowSide: THREE.DoubleSide,
  });
  const walls = new THREE.Mesh(geometry, wallMaterial);
  walls.castShadow = true;
  walls.receiveShadow = true;
  scene.add(walls);

  const { minX, maxX, minZ, maxZ } = maze.bounds;
  const width = maxX - minX;
  const length = maxZ - minZ;
  const floorMaterial = new THREE.MeshPhysicalMaterial({
    ...createFloorMaps(width, length),
    roughness: 1,
    clearcoat: 1,
    clearcoatRoughness: 0.86,
    bumpScale: 0.06,
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, length), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
  floor.receiveShadow = true;
  scene.add(floor);

  const ceilingMaterial = new THREE.MeshStandardMaterial({
    map: createCeilingTexture(maze),
    roughness: 1,
  });
  const ceiling = new THREE.Mesh(floor.geometry, ceilingMaterial);
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.copy(floor.position);
  ceiling.position.y = wallHeight;
  ceiling.receiveShadow = true;
  scene.add(ceiling);

  return scene;
}
