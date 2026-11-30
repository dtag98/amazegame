import {
  BufferGeometry, CatmullRomCurve3, Float32BufferAttribute, Group, Mesh,
  MeshPhysicalMaterial, MeshStandardMaterial, Shape, ShapeGeometry, TubeGeometry, Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const BASE_HEIGHT = 1.7;
const RING_SEGMENTS = 32;
let sharedSuit;

function joint(parent, name, x, y, z = 0) {
  const group = new Group();
  group.name = name;
  group.position.set(x, y, z);
  parent.add(group);
  return group;
}

function part(parent, geometry, material, [x, y, z] = [0, 0, 0]) {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function box(parent, material, at, [width, height, depth], bevel) {
  return part(parent, new RoundedBoxGeometry(width, height, depth, 2, bevel), material, at);
}

function meshGeometry(positions, indices) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// Each cross section gives the height, two radii, forward offset, fold depth, and lateral offset.
function clothPoint([y, width, depth, centerZ = 0, fold = 0, centerX = 0], angle, phase) {
  const wave = fold * (0.62 * Math.sin(angle + phase) + 0.38 * Math.sin(3 * angle - phase));
  return [
    centerX + (width + wave) * Math.cos(angle),
    y + fold * 0.74 * Math.cos(2 * angle + phase),
    centerZ + (depth + wave) * Math.sin(angle),
  ];
}

function paddedFabric(rows, phase) {
  const positions = [];
  const indices = [];
  for (const row of rows) {
    for (let i = 0; i < RING_SEGMENTS; i++) {
      positions.push(...clothPoint(row, 2 * Math.PI * i / RING_SEGMENTS, phase));
    }
  }

  const top = (rows.length - 1) * RING_SEGMENTS;
  const bottomCenter = positions.length / 3;
  const topCenter = bottomCenter + 1;
  for (const [y, , , centerZ = 0, , centerX = 0] of [rows[0], rows.at(-1)]) {
    positions.push(centerX, y, centerZ);
  }
  for (let i = 0; i < RING_SEGMENTS; i++) {
    const next = (i + 1) % RING_SEGMENTS;
    for (let ring = 0; ring < top; ring += RING_SEGMENTS) {
      const lower = ring + i;
      const lowerNext = ring + next;
      indices.push(lower, lower + RING_SEGMENTS, lowerNext, lowerNext, lower + RING_SEGMENTS, lowerNext + RING_SEGMENTS);
    }
    indices.push(bottomCenter, i, next, topCenter, top + next, top + i);
  }
  return meshGeometry(positions, indices);
}

function badge(parent, material, outline, z) {
  const shape = new Shape();
  shape.moveTo(...outline[0]);
  for (const point of outline.slice(1)) shape.lineTo(...point);
  shape.closePath();
  const mesh = part(parent, new ShapeGeometry(shape), material, [0, 0, z]);
  mesh.castShadow = false;
  return mesh;
}

function buildTorso(root, { fabric, seam, rubber, yellow, pack }) {
  const torso = joint(root, 'Torso', 0, 0);
  const cloth = [
    [0.767, 0.081, 0.080], [0.802, 0.141, 0.107, 0.002], [0.848, 0.204, 0.131, 0.005],
    [0.882, 0.219, 0.141, 0.006, 0.008], [0.918, 0.220, 0.141, 0.007, -0.005],
    [0.954, 0.223, 0.143, 0.006, 0.007], [0.990, 0.224, 0.148, 0.005, -0.004],
    [1.035, 0.232, 0.155, 0.004], [1.114, 0.244, 0.164], [1.194, 0.250, 0.165],
    [1.262, 0.245, 0.152], [1.315, 0.224, 0.132], [1.365, 0.142, 0.098],
    [1.389, 0.084, 0.077], [1.423, 0.076, 0.072],
  ];
  part(torso, paddedFabric(cloth, 0.6), fabric);

  const zipperPath = cloth.slice(1, -1).map(row => {
    const [, y, z] = clothPoint(row, Math.PI / 2, 0.6);
    return new Vector3(0.006, y, z - 0.001);
  });
  const zipper = part(torso, new TubeGeometry(new CatmullRomCurve3(zipperPath), 40, 0.0032, 5, false), seam);
  zipper.name = 'Zipper seam';
  zipper.castShadow = false;
  box(torso, seam, [0.006, 1.345, 0.115], [0.012, 0.023, 0.008], 0.003);

  const warning = joint(torso, 'Warning patch', 0.122, 1.223, 0.143);
  warning.rotation.set(-0.16, 0.37, 0);
  badge(warning, rubber, [[-0.027, -0.021], [0.027, -0.021], [0, 0.030]], 0);
  badge(warning, yellow, [[-0.021, -0.017], [0.021, -0.017], [0, 0.023]], 0.0008);
  badge(warning, rubber, [[-0.004, -0.005], [0.004, -0.005], [0.005, 0.011], [-0.005, 0.011]], 0.0016);
  badge(warning, rubber, [[-0.004, -0.013], [0.004, -0.013], [0.004, -0.008], [-0.004, -0.008]], 0.0016);

  const backpack = joint(root, 'Compact backpack', 0, 1.151, -0.179);
  box(backpack, seam, [0, 0, 0.016], [0.240, 0.331, 0.067], 0.029);
  box(backpack, pack, [0, 0, -0.028], [0.256, 0.355, 0.124], 0.044);
  box(backpack, fabric, [0, -0.046, -0.077], [0.180, 0.150, 0.046], 0.020);
  box(backpack, seam, [0, -0.002, -0.099], [0.115, 0.005, 0.003], 0.001);
  for (const x of [-0.080, 0.080]) {
    box(backpack, seam, [x, 0.146, 0.021], [0.032, 0.032, 0.115], 0.009);
  }
}

function buildLimbs(root, { fabric, seam, rubber, sole }) {
  for (const [side, name] of [[-1, 'Right'], [1, 'Left']]) {
    const shoulder = joint(root, name + ' sleeve', side * 0.254, 1.308);
    // The sleeve bends forward around the padded torso, then narrows into the glove.
    const sleeve = [
      [-0.425, 0.059, 0.055, 0.055, 0, 0.066], [-0.404, 0.071, 0.069, 0.056, 0.005, 0.070],
      [-0.378, 0.082, 0.083, 0.057, 0.005, 0.075], [-0.336, 0.091, 0.092, 0.058, 0, 0.082],
      [-0.287, 0.095, 0.096, 0.059, 0.007, 0.087], [-0.254, 0.090, 0.089, 0.066, -0.008, 0.089],
      [-0.225, 0.101, 0.098, 0.075, 0.008, 0.088], [-0.196, 0.09603, 0.09021, 0.076, -0.007, 0.085],
      [-0.157, 0.09964, 0.09588, 0.057, 0, 0.078], [-0.106, 0.10396, 0.09844, 0.029, 0, 0.062],
      [-0.054, 0.10208, 0.09504, 0.008, 0, 0.042], [-0.009, 0.09416, 0.08888, -0.004, 0, 0.013],
      [0.023, 0.066, 0.06336, -0.005, 0, -0.020], [0.046, 0.03256, 0.03608, -0.005, 0, -0.037],
    ].map(([y, width, depth, centerZ, fold, offset]) => [y, width, depth, centerZ, fold, side * offset]);
    part(shoulder, paddedFabric(sleeve, side * 0.85), fabric);
    box(shoulder, seam, [side * 0.066, -0.420, 0.055], [0.118, 0.026, 0.114], 0.011);
    const glove = joint(shoulder, name + ' glove', side * 0.066, -0.466, 0.060);
    box(glove, rubber, [0, -0.004, 0], [0.091, 0.123, 0.072], 0.031);
    const thumb = box(glove, rubber, [-side * 0.042, 0.001, 0.018], [0.029, 0.064, 0.036], 0.013);
    thumb.rotation.z = -side * 0.33;

    const leg = joint(root, name + ' trouser leg', side * 0.134, 0);
    const trouser = [
      [0.137, 0.068, 0.072], [0.156, 0.079, 0.084, 0.002, -0.005],
      [0.178, 0.093, 0.101, 0.008, 0.011], [0.199, 0.085, 0.092, 0.005, -0.008],
      [0.226, 0.097, 0.109, 0.009, 0.013], [0.249, 0.092, 0.105, 0.006, -0.007],
      [0.292, 0.098, 0.108, 0.004], [0.361, 0.104, 0.111, 0.003],
      [0.411, 0.104, 0.109, 0.006, -0.011], [0.447, 0.113, 0.118, 0.011, 0.014],
      [0.484, 0.108, 0.110, 0.008, -0.009], [0.529, 0.115, 0.120, 0.003, 0.008],
      [0.598, 0.121, 0.125], [0.690, 0.129, 0.131], [0.779, 0.130, 0.134],
      [0.848, 0.119, 0.129], [0.888, 0.066, 0.071],
    ];
    part(leg, paddedFabric(trouser, side * 1.13), fabric);

    const boot = joint(leg, name + ' boot', 0, 0);
    boot.rotation.y = -side * 0.085;
    boot.scale.set(1.10, 1, 1.04);
    part(boot, paddedFabric([
      [0.033, 0.070, 0.103, 0.051], [0.048, 0.077, 0.111, 0.052],
      [0.073, 0.075, 0.104, 0.051], [0.096, 0.071, 0.089, 0.036],
      [0.121, 0.064, 0.073, 0.013], [0.158, 0.064, 0.074, 0.003],
      [0.187, 0.066, 0.070, 0.002],
    ], 0), rubber);
    box(boot, sole, [0, 0.020, 0.052], [0.157, 0.040, 0.229], 0.018).name = 'Boot sole';
    box(boot, sole, [0, 0.134, 0.071], [0.104, 0.013, 0.028], 0.005);
  }
}

function faceplateGeometry(width, height, forward, bow, thickness) {
  const positions = [0, 0, forward + bow];
  const indices = [];
  const layers = 5;
  for (let layer = 1; layer <= layers; layer++) {
    const radius = layer / layers;
    for (let i = 0; i < RING_SEGMENTS; i++) {
      const angle = 2 * Math.PI * i / RING_SEGMENTS;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const x = radius * Math.sign(cosine) * Math.abs(cosine) ** 0.76;
      const y = radius * Math.sign(sine) * Math.abs(sine) ** 0.72;
      positions.push(width * x * (0.98 + 0.13 * y), height * y, forward + bow * (1 - radius ** 2) - 0.045 * x ** 2);
    }
  }

  const rim = 1 + (layers - 1) * RING_SEGMENTS;
  const back = rim + RING_SEGMENTS;
  for (let i = 0; i < RING_SEGMENTS; i++) {
    const offset = (rim + i) * 3;
    positions.push(positions[offset], positions[offset + 1], positions[offset + 2] - thickness);
  }
  const backCenter = back + RING_SEGMENTS;
  positions.push(0, 0, forward - thickness);
  for (let i = 0; i < RING_SEGMENTS; i++) {
    const next = (i + 1) % RING_SEGMENTS;
    indices.push(0, i + 1, next + 1);
    for (let ring = 1; ring < rim; ring += RING_SEGMENTS) {
      const a = ring + i;
      const b = ring + next;
      indices.push(a, a + RING_SEGMENTS, b, b, a + RING_SEGMENTS, b + RING_SEGMENTS);
    }
    indices.push(rim + i, back + i, rim + next, rim + next, back + i, back + next);
    indices.push(backCenter, back + next, back + i);
  }
  return meshGeometry(positions, indices);
}

function buildHelmet(root, { fabric, seam, rubber, visor }) {
  const helmet = joint(root, 'Helmet', 0, BASE_HEIGHT - 0.293, -0.004);
  const hood = [
    [-0.017, 0.079, 0.077], [0.004, 0.100, 0.092], [0.023, 0.123, 0.109, -0.004, 0.004],
    [0.065, 0.136, 0.122, -0.005], [0.122, 0.146, 0.131, -0.005],
    [0.169, 0.147, 0.130, -0.008], [0.213, 0.136, 0.118, -0.011],
    [0.249, 0.113, 0.096, -0.012], [0.274, 0.078, 0.068, -0.013],
    [0.288, 0.043, 0.039, -0.014], [0.293, 0.013, 0.016, -0.015],
  ];
  part(helmet, paddedFabric(hood, 1.3), fabric);
  part(helmet, paddedFabric([
    [-0.014, 0.089, 0.083], [-0.006, 0.107, 0.096], [0.009, 0.113, 0.103],
    [0.024, 0.107, 0.096], [0.030, 0.091, 0.087],
  ], 0), seam);
  part(helmet, faceplateGeometry(0.133, 0.085, 0.120, 0.031, 0.053), rubber, [0, 0.142, 0]).name = 'Visor seal';
  part(helmet, faceplateGeometry(0.119, 0.069, 0.135, 0.030, 0.018), visor, [0, 0.144, 0]).name = 'Visor';
}

function buildSharedSuit() {
  const materials = {
    fabric: new MeshStandardMaterial({ color: 0x858886, roughness: 0.94 }),
    seam: new MeshStandardMaterial({ color: 0x666966, roughness: 0.96 }),
    rubber: new MeshStandardMaterial({ color: 0x181a1b, roughness: 0.90 }),
    sole: new MeshStandardMaterial({ color: 0x131516, roughness: 0.95 }),
    pack: new MeshStandardMaterial({ color: 0x777c79, roughness: 0.91 }),
    yellow: new MeshStandardMaterial({ color: 0xc19b31, roughness: 0.89 }),
    visor: new MeshPhysicalMaterial({
      color: 0x2e5472, roughness: 0.39, specularIntensity: 0.31,
      clearcoat: 0.10, clearcoatRoughness: 0.43,
    }),
  };
  const template = new Group();
  template.name = 'Exploration suit';
  buildTorso(template, materials);
  buildLimbs(template, materials);
  buildHelmet(template, materials);
  return { template, materials, users: 0 };
}

export function createExplorationSuit({ height = BASE_HEIGHT } = {}) {
  const assets = sharedSuit ??= buildSharedSuit();
  assets.users++;
  const root = assets.template.clone();
  root.scale.setScalar(height / BASE_HEIGHT);
  const helmet = root.getObjectByName('Helmet');
  let disposed = false;
  return {
    root,
    helmet,
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      if (--assets.users > 0) return;
      assets.template.traverse(object => object.geometry?.dispose());
      for (const material of Object.values(assets.materials)) material.dispose();
      sharedSuit = undefined;
    },
  };
}

