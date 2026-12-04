import { dimensions } from './maze.js';

export const shotgunCooldownMs = 5000;
const range = 8;
const spread = 0.055;
const pelletOffsets = [[0, 0], ...Array.from({ length: 6 }, (_, index) => {
  const angle = index * Math.PI / 3;
  return [Math.cos(angle) * spread, Math.sin(angle) * spread];
})];

function pointAlong(origin, ray, distance) {
  return {
    x: origin.x + ray.x * distance,
    y: origin.y + ray.y * distance,
    z: origin.z + ray.z * distance,
  };
}

function surfaceDistance(maze, origin, ray) {
  const verticalLimit = ray.y > 0 ? (dimensions.wallHeight - origin.y) / ray.y
    : ray.y < 0 ? -origin.y / ray.y : Infinity;
  let far = Math.min(range, verticalLimit);
  if (maze.hasClearSegment(origin, pointAlong(origin, ray, far))) return far;
  let near = 0;
  for (let step = 0; step < 13; step++) {
    const midpoint = (near + far) / 2;
    if (maze.hasClearSegment(origin, pointAlong(origin, ray, midpoint))) near = midpoint;
    else far = midpoint;
  }
  return near;
}

function playerDistance(origin, ray, player) {
  const dx = origin.x - player.x;
  const dz = origin.z - player.z;
  const a = ray.x ** 2 + ray.z ** 2;
  const b = dx * ray.x + dz * ray.z;
  const c = dx ** 2 + dz ** 2 - dimensions.playerRadius ** 2;
  const discriminant = b ** 2 - a * c;
  if (a < 1e-10 || discriminant < 0) return Infinity;
  const width = Math.sqrt(discriminant);
  let entry = Math.max(0, (-b - width) / a);
  let exit = (-b + width) / a;
  if (ray.y !== 0) {
    const floor = -origin.y / ray.y;
    const head = (1.7 - origin.y) / ray.y;
    entry = Math.max(entry, Math.min(floor, head));
    exit = Math.min(exit, Math.max(floor, head));
  }
  return entry <= exit ? entry : Infinity;
}

export function traceShotgun(maze, host, players, { yaw, pitch }) {
  const origin = { x: host.x, y: dimensions.eyeHeight, z: host.z };
  let target;
  let closest = Infinity;
  const pellets = pelletOffsets.map(([horizontal, vertical]) => {
    const angle = yaw + horizontal;
    const tilt = pitch + vertical;
    const ray = {
      x: -Math.sin(angle) * Math.cos(tilt),
      y: Math.sin(tilt),
      z: -Math.cos(angle) * Math.cos(tilt),
    };
    let distance = surfaceDistance(maze, origin, ray);
    for (const player of players) {
      if (player === host || player.caught) continue;
      const hit = playerDistance(origin, ray, player);
      if (hit >= distance) continue;
      distance = hit;
      if (hit < closest) {
        closest = hit;
        target = player;
      }
    }
    return pointAlong(origin, ray, distance);
  });
  return { origin, pellets, target };
}
