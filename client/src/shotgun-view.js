import {
  BoxGeometry, DirectionalLight, ExtrudeGeometry, Group, HemisphereLight, LatheGeometry,
  Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Shape, Vector2,
} from 'three';

function finish(color, roughness, metalness = 0) {
  return new MeshStandardMaterial({ color, roughness, metalness, flatShading: true });
}

function addPart(model, name, geometry, material, x, y, z) {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(x, y, z);
  model.add(mesh);
  return mesh;
}

function profile(points, width) {
  const outline = new Shape(points.map(([z, y]) => new Vector2(z, y)));
  outline.closePath();
  const geometry = new ExtrudeGeometry(outline, {
    depth: width, bevelEnabled: true, bevelSize: 0.009, bevelThickness: 0.009, bevelSegments: 1,
  });
  geometry.translate(0, 0, -width / 2);
  geometry.rotateY(-Math.PI / 2);
  return geometry;
}

function barrel(length, radius) {
  const bore = radius * 0.69;
  const geometry = new LatheGeometry([
    new Vector2(bore, 0), new Vector2(radius, 0), new Vector2(radius, length - 0.024),
    new Vector2(radius * 1.13, length - 0.024), new Vector2(radius * 1.13, length),
    new Vector2(bore, length), new Vector2(bore, 0),
  ], 10);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

export function createShotgunModel() {
  const model = new Group();
  model.name = 'Shotgun';
  const steel = finish(0x53606a, 0.53, 0.3);
  const darkSteel = finish(0x252f36, 0.69, 0.18);
  const polymer = finish(0x292e34, 0.88);
  const rubber = finish(0x15191d, 0.98);
  const amber = finish(0xc18039, 0.66);
  const box = (name, material, x, y, z, w, h, d) =>
    addPart(model, name, new BoxGeometry(w, h, d), material, x, y, z);

  addPart(model, 'Upper barrel', barrel(0.59, 0.029), steel, 0, 0.065, -0.106);
  addPart(model, 'Lower barrel', barrel(0.53, 0.028), darkSteel, 0, 0.007, -0.108);
  box('Barrel rib', darkSteel, 0, 0.095, -0.382, 0.023, 0.015, 0.55);
  box('Front sight', amber, 0, 0.107, -0.646, 0.013, 0.018, 0.024);
  box('Rear sight', darkSteel, 0, 0.106, -0.036, 0.039, 0.023, 0.026);

  addPart(model, 'Receiver', profile([
    [-0.17, -0.054], [-0.17, 0.051], [-0.102, 0.086], [0.075, 0.086],
    [0.129, 0.028], [0.089, -0.054],
  ], 0.094), steel, 0, 0, 0);
  addPart(model, 'Fore-end', profile([
    [-0.48, -0.058], [-0.43, -0.021], [-0.18, -0.021], [-0.142, -0.045],
    [-0.19, -0.091], [-0.41, -0.091],
  ], 0.077), polymer, 0, 0, 0);
  addPart(model, 'Grip', profile([
    [0.028, -0.016], [0.112, 0.017], [0.182, -0.144], [0.165, -0.18],
    [0.09, -0.176], [0.049, -0.092],
  ], 0.071), polymer, 0, 0, 0);
  addPart(model, 'Grip pad', profile([
    [0.071, -0.148], [0.173, -0.134], [0.179, -0.169], [0.106, -0.192],
  ], 0.08), rubber, 0, 0, 0);

  for (const side of [-1, 1]) {
    box('Receiver side plate', darkSteel, side * 0.054, 0.014, -0.023, 0.012, 0.062, 0.141);
    box('Amber inset', amber, side * 0.061, 0.023, -0.058, 0.006, 0.023, 0.053);
    for (let index = 0; index < 4; index++) {
      const rib = box('Fore-end rib', rubber, side * 0.041, -0.055, -0.365 + index * 0.033, 0.012, 0.038, 0.012);
      rib.rotation.x = -0.22;
    }
  }
  box('Guard front', darkSteel, 0, -0.081, -0.065, 0.037, 0.068, 0.017).rotation.x = -0.32;
  box('Guard bottom', darkSteel, 0, -0.114, -0.015, 0.037, 0.016, 0.095);
  box('Trigger', steel, 0, -0.067, 0.008, 0.015, 0.042, 0.015).rotation.x = 0.35;
  return model;
}

export function createShotgunView(fov) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(fov, 1, 0.05, 4);
  const model = createShotgunModel();
  const depth = 0.62;
  model.rotation.set(-0.08, 0.56, -0.11);
  camera.add(model);
  scene.add(camera, new HemisphereLight(0xddeaff, 0x7e6250, 1.35));
  const key = new DirectionalLight(0xffebcc, 2.1);
  key.position.set(-2, 3, -3);
  scene.add(key);

  return {
    scene,
    resize(aspect) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      const halfHeight = depth * Math.tan(fov * Math.PI / 360);
      model.position.set(halfHeight * aspect * 0.48, -halfHeight * 0.40, -depth);
      model.scale.setScalar(0.87 * Math.min(1, aspect / 0.95));
    },
    render(renderer, recoil) {
      model.rotation.x = -0.08 + recoil * 0.18;
      model.position.z = -depth + recoil * 0.055;
      const { autoClear } = renderer;
      // Keep the viewmodel depth-tested against itself, including when facing a wall.
      renderer.autoClear = false;
      try {
        renderer.clearDepth();
        renderer.render(scene, camera);
      } finally {
        renderer.autoClear = autoClear;
      }
    },
  };
}
