import * as THREE from 'three';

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

function tileTexture(background, grout, columns, rows, staggered = false) {
  const tile = document.createElement('canvas');
  tile.width = 128;
  tile.height = 128;
  const context = tile.getContext('2d');
  const width = tile.width / columns;
  const height = tile.height / rows;

  context.fillStyle = grout;
  context.fillRect(0, 0, tile.width, tile.height);
  context.fillStyle = background;
  for (let row = 0; row < rows; row++) {
    const offset = staggered && row % 2 ? width / 2 : 0;
    for (let column = -1; column < columns; column++) {
      context.fillRect(column * width + offset + 1, row * height + 1, width - 2, height - 2);
    }
  }

  const texture = new THREE.CanvasTexture(tile);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

function wallGeometry({ columns, rows, walls }, height) {
  const positions = [];
  const uvs = [];
  const indices = [];

  function quad(vertices, uAxis, vAxis) {
    const start = positions.length / 3;
    for (const vertex of vertices) {
      positions.push(...vertex);
      uvs.push(vertex[uAxis], vertex[vAxis]);
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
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

      quad([topSW, topSE, topNE, topNW], 0, 2);
      if (!walls[row - 1]?.[column]) quad([bottomNE, bottomNW, topNW, topNE], 0, 1);
      if (!walls[row + 1]?.[column]) quad([bottomSW, bottomSE, topSE, topSW], 0, 1);
      if (!walls[row][column - 1]) quad([bottomNW, bottomSW, topSW, topNW], 2, 1);
      if (!walls[row][column + 1]) quad([bottomSE, bottomNE, topNE, topSE], 2, 1);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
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

  const wallTexture = tileTexture('#b4a089', '#796a5d', 2, 4, true);
  const wallMaterial = new THREE.MeshStandardMaterial({
    map: wallTexture,
    roughness: 1,
    shadowSide: THREE.DoubleSide,
  });
  const walls = new THREE.Mesh(wallGeometry(maze, wallHeight), wallMaterial);
  walls.castShadow = true;
  walls.receiveShadow = true;
  scene.add(walls);

  const { minX, maxX, minZ, maxZ } = maze.bounds;
  const width = maxX - minX;
  const length = maxZ - minZ;
  const floorTexture = tileTexture('#5c7780', '#344d55', 2, 2);
  floorTexture.repeat.set(width, length);
  const floorMaterial = new THREE.MeshStandardMaterial({ map: floorTexture, roughness: 1 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, length), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
  floor.receiveShadow = true;
  scene.add(floor);

  const ceilingMaterial = new THREE.MeshStandardMaterial({ color: 0xd8d5ce, roughness: 1 });
  const ceiling = new THREE.Mesh(floor.geometry, ceilingMaterial);
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.copy(floor.position);
  ceiling.position.y = wallHeight;
  ceiling.receiveShadow = true;
  scene.add(ceiling);

  return scene;
}
