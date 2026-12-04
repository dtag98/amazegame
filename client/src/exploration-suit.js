import {
  Bone, BufferGeometry, CatmullRomCurve3, Float32BufferAttribute, Group, MathUtils, Mesh,
  MeshPhysicalMaterial, MeshStandardMaterial, Quaternion, Shape, ShapeGeometry, Skeleton, SkinnedMesh,
  TubeGeometry, Uint16BufferAttribute, Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

const BASE_HEIGHT = 1.7;
const RING_SEGMENTS = 32;
const hipHeight = 0.855;
const kneeHeight = 0.484;
const ankleHeight = 0.16;
const thighLength = hipHeight - kneeHeight;
const shinLength = kneeHeight - ankleHeight;
const limbSides = [[-1, 'Right'], [1, 'Left']];
const down = new Vector3(0, -1, 0);
const forward = new Vector3(0, 0, 1);
const pitchAxis = new Vector3(1, 0, 0);
let sharedSuit;

function placeJoint(parent, group, name, x, y, z) {
  group.name = name;
  group.position.set(x, y, z);
  parent.add(group);
  return group;
}

function joint(parent, name, x, y, z = 0) {
  return placeJoint(parent, new Group(), name, x, y, z);
}

function bone(parent, name, x, y, z = 0) {
  return placeJoint(parent, new Bone(), name, x, y, z);
}

function part(parent, geometry, material, [x, y, z] = [0, 0, 0]) {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function skinFabric(parent, geometry, material, bones, lowerWeight, ankleWeight = () => 0) {
  const positions = geometry.getAttribute('position');
  const indices = [];
  const weights = [];
  for (let index = 0; index < positions.count; index++) {
    const y = positions.getY(index);
    const lower = lowerWeight(y);
    const ankle = ankleWeight(y);
    indices.push(0, 1, bones.length - 1, 0);
    weights.push(1 - lower, lower * (1 - ankle), lower * ankle, 0);
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  const mesh = new SkinnedMesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // The per-actor pose can move the padded limbs well beyond their rest bounds.
  mesh.frustumCulled = false;
  parent.add(mesh);
  parent.updateWorldMatrix(true, true);
  mesh.bind(new Skeleton(bones), mesh.matrixWorld);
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

function buildLimbs(root, body, { fabric, seam, rubber, sole }) {
  for (const [side, name] of limbSides) {
    const shoulder = bone(body, name + ' sleeve', side * 0.254, 1.308);
    const elbow = bone(shoulder, name + ' elbow', side * 0.087, -0.225, 0.075);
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
    skinFabric(shoulder, paddedFabric(sleeve, side * 0.85), fabric, [shoulder, elbow],
      y => 1 - MathUtils.smoothstep(y, -0.3, -0.15));
    box(elbow, seam, [side * (0.066 - 0.087), -0.420 + 0.225, 0.055 - 0.075], [0.118, 0.026, 0.114], 0.011).name = name + ' cuff';
    const glove = joint(elbow, name + ' glove', side * (0.066 - 0.087), -0.466 + 0.225, 0.060 - 0.075);
    box(glove, rubber, [0, -0.004, 0], [0.091, 0.123, 0.072], 0.031);
    const thumb = box(glove, rubber, [-side * 0.042, 0.001, 0.018], [0.029, 0.064, 0.036], 0.013);
    thumb.rotation.z = -side * 0.33;

    const leg = joint(root, name + ' trouser leg', side * 0.134, 0);
    const hip = bone(leg, name + ' hip', 0, hipHeight);
    const knee = bone(hip, name + ' knee', 0, -thighLength);
    const ankle = bone(knee, name + ' ankle', 0, -shinLength);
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
    skinFabric(leg, paddedFabric(trouser, side * 1.13), fabric, [hip, knee, ankle],
      y => 1 - MathUtils.smoothstep(y, kneeHeight - 0.1, kneeHeight + 0.1),
      y => 1 - MathUtils.smoothstep(y, ankleHeight, ankleHeight + 0.09));

    const boot = joint(ankle, name + ' boot', 0, -ankleHeight);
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
    fabric: new MeshStandardMaterial({ color: 0xb4a453, roughness: 0.94 }),
    seam: new MeshStandardMaterial({ color: 0x746936, roughness: 0.96 }),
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
  const hinge = joint(template, 'Upper body pivot', 0, hipHeight);
  const body = joint(hinge, 'Upper body', 0, -hipHeight);
  buildTorso(body, materials);
  buildLimbs(template, body, materials);
  buildHelmet(template, materials);
  return { template, materials, users: 0 };
}

function soleProfile(boot) {
  const sole = boot.getObjectByName('Boot sole');
  const positions = sole.geometry.getAttribute('position');
  const values = new Float32Array(positions.count * 2);
  const point = new Vector3();
  boot.updateMatrix();
  sole.updateMatrix();
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index).applyMatrix4(sole.matrix).applyMatrix4(boot.matrix);
    values[index * 2] = point.y;
    values[index * 2 + 1] = point.z;
  }
  return values;
}

function floorSafeAnkle(y, pitch, profile) {
  if (pitch === 0) return Math.max(ankleHeight, y);
  const cos = Math.cos(pitch);
  const sin = Math.sin(pitch);
  let lowest = 0;
  for (let index = 0; index < profile.length; index += 2) {
    lowest = Math.min(lowest, profile[index] * cos - profile[index + 1] * sin);
  }
  return Math.max(y, -lowest);
}

function createGaitRig(root, helmet) {
  const hinge = root.getObjectByName('Upper body pivot');
  const helmetRest = helmet.position.clone();
  const helmetOffset = helmetRest.clone().sub(hinge.position);
  const limbs = limbSides.map(([side, name]) => ({
    x: side * 0.134,
    hip: root.getObjectByName(name + ' hip'),
    knee: root.getObjectByName(name + ' knee'),
    ankle: root.getObjectByName(name + ' ankle'),
    shoulder: root.getObjectByName(name + ' sleeve'),
    elbow: root.getObjectByName(name + ' elbow'),
    sole: soleProfile(root.getObjectByName(name + ' boot')),
  }));
  const ankleTarget = new Vector3();
  const kneeTarget = new Vector3();
  const reach = new Vector3();
  const bend = new Vector3();
  const shin = new Vector3();
  const shinRotation = new Quaternion();
  const footRotation = new Quaternion();

  return gait => {
    if (!gait) {
      hinge.position.set(0, hipHeight, 0);
      hinge.rotation.set(0, 0, 0);
      helmet.position.copy(helmetRest);
      for (const { hip, knee, ankle, shoulder, elbow } of limbs) {
        hip.position.set(0, hipHeight, 0);
        knee.position.y = -thighLength;
        ankle.position.y = -shinLength;
        hip.quaternion.identity();
        knee.quaternion.identity();
        ankle.quaternion.identity();
        shoulder.rotation.x = elbow.rotation.x = 0;
      }
      return;
    }

    const { hipX, hipY, lean, roll, feet, arms } = gait;
    hinge.position.set(hipX, hipHeight + hipY, 0);
    hinge.rotation.set(lean, 0, roll);
    helmet.position.copy(helmetOffset).applyQuaternion(hinge.quaternion).add(hinge.position);

    for (const [index, { x, hip, knee, ankle, shoulder, elbow, sole }] of limbs.entries()) {
      const foot = feet[index];
      hip.position.set(hipX, hipHeight + hipY, 0);
      ankleTarget.set(foot.x - x, floorSafeAnkle(foot.y, foot.pitch, sole), foot.z);
      reach.subVectors(ankleTarget, hip.position);
      // Bring an overextended horizontal target into reach at the same sole height.
      const horizontal = Math.hypot(reach.x, reach.z);
      const limit = Math.sqrt(Math.max(0, (thighLength + shinLength) ** 2 - reach.y ** 2));
      const fit = Math.min(1, limit / Math.max(1e-9, horizontal));
      reach.x *= fit;
      reach.z *= fit;
      ankleTarget.copy(hip.position).add(reach);
      const distance = reach.length();
      reach.multiplyScalar(1 / distance);
      const along = (distance ** 2 + thighLength ** 2 - shinLength ** 2) / (2 * distance);
      const rise = Math.sqrt(Math.max(0, thighLength ** 2 - along ** 2));
      bend.copy(forward).addScaledVector(reach, -reach.dot(forward)).normalize();
      kneeTarget.copy(hip.position).addScaledVector(reach, along).addScaledVector(bend, rise);
      hip.quaternion.setFromUnitVectors(down, bend.subVectors(kneeTarget, hip.position).normalize());
      shin.subVectors(ankleTarget, kneeTarget);
      const lowerLength = shin.length();
      shinRotation.setFromUnitVectors(down, shin.multiplyScalar(1 / lowerLength));
      knee.position.y = -thighLength;
      knee.quaternion.copy(hip.quaternion).invert().multiply(shinRotation);
      ankle.position.y = -shinLength;
      footRotation.setFromAxisAngle(pitchAxis, foot.pitch);
      ankle.quaternion.copy(shinRotation).invert().multiply(footRotation);
      shoulder.rotation.x = arms[index].pitch;
      elbow.rotation.x = -arms[index].elbow;
    }
  };
}

export function createCaptureTorso({ root, helmet }) {
  const bodySpace = new Group();
  const hinge = root.getObjectByName('Upper body pivot');
  const left = root.getObjectByName('Left sleeve');
  const right = root.getObjectByName('Right sleeve');
  const helmetRest = helmet.position.clone();
  const helmetOffset = helmetRest.clone().sub(hinge.position);
  root.add(bodySpace);
  bodySpace.add(hinge);

  return {
    shoulder(side) { return side > 0 ? left : right; },
    pose({ torso, width, torsoWidth = width, torsoOffset = 0, helmetOnly }) {
      const bodyFit = torsoWidth / width;
      bodySpace.scale.set(bodyFit, 1, bodyFit);
      bodySpace.position.z = torsoOffset;
      for (const part of root.children) {
        part.visible = !helmetOnly || part === helmet || (part === bodySpace && Boolean(torso?.side));
      }
      left.visible = torso?.side !== 1;
      right.visible = torso?.side !== -1;
      if (torso) {
        hinge.rotation.set(torso.pitch, torso.yaw, torso.roll, 'YXZ');
        helmet.position.copy(helmetOffset).applyQuaternion(hinge.quaternion)
          .add(hinge.position).multiply(bodySpace.scale).add(bodySpace.position);
        // Set the total yaw in suit space while the hood rides the torso pivot.
        helmet.rotation.set(torso.pitch + helmet.rotation.x, 0.40 * torso.yaw, torso.roll, 'YXZ');
      } else {
        hinge.rotation.set(0, 0, 0);
        helmet.position.copy(helmetRest);
      }
    },
  };
}

export function createExplorationSuitFist({ root }, side) {
  const name = side > 0 ? 'Left' : 'Right';
  const glove = root.getObjectByName(name + ' glove').clone();
  const cuff = root.getObjectByName(name + ' cuff').clone();
  const rubber = glove.children[0].material.clone();
  const seam = cuff.material.clone();
  const fabric = root.getObjectByName(name + ' sleeve').children.find(object => object.isSkinnedMesh).material.clone();
  const knuckle = new RoundedBoxGeometry(0.025, 0.028, 0.054, 2, 0.009);
  const knuckles = [-0.032, -0.011, 0.011, 0.032].map((x, index) =>
    part(glove, knuckle, rubber, [x, -0.059 + Math.abs(index - 1.5) * 0.004, 0.008]));
  const fill = 0x242b33;
  rubber.emissive.setHex(fill);
  rubber.emissiveIntensity = 0.82;
  rubber.roughness = 0.68;
  seam.emissive.setHex(fill);
  fabric.emissive.setHex(0x3a3320);
  for (const material of [rubber, seam, fabric]) {
    material.transparent = true;
    material.depthTest = false;
    material.depthWrite = false;
  }

  glove.position.set(0, 0, 0);
  glove.children[0].scale.y = 0.86;
  cuff.position.set(0, 0.052, 0);
  cuff.material = seam;
  glove.add(cuff);
  for (const mesh of glove.children) {
    if (mesh !== cuff) mesh.material = rubber;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 3;
  }
  cuff.renderOrder = 2;
  for (const mesh of knuckles) mesh.renderOrder = 4;

  return {
    root: glove,
    wrist: cuff.position.clone(),
    fabric,
    dispose() {
      glove.removeFromParent();
      knuckle.dispose();
      for (const material of [rubber, seam, fabric]) material.dispose();
    },
  };
}

export function createExplorationSuit({ height = BASE_HEIGHT } = {}) {
  const assets = sharedSuit ??= buildSharedSuit();
  assets.users++;
  const root = clone(assets.template);
  root.scale.setScalar(height / BASE_HEIGHT);
  const helmet = root.getObjectByName('Helmet');
  root.updateMatrixWorld(true);
  let poseGait;
  let disposed = false;
  return {
    root,
    helmet,
    setGait(gait) {
      if (gait) poseGait ??= createGaitRig(root, helmet);
      poseGait?.(gait);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      root.traverse(object => object.skeleton?.dispose());
      if (--assets.users > 0) return;
      assets.template.traverse(object => {
        object.geometry?.dispose();
        object.skeleton?.dispose();
      });
      for (const material of Object.values(assets.materials)) material.dispose();
      sharedSuit = undefined;
    },
  };
}

