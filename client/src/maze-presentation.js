import { Box3, Vector3 } from 'three';
import { movePlayer } from '../../shared/maze/maze.js';

const settleDistance = 0.0001;
const fitSteps = 8;
const suitWallMargin = 0.003;

export function smoothMazePosition(maze, current, target, blend, radius) {
  const { x, z } = current;
  const dx = target.x - x;
  const dz = target.z - z;
  if (blend <= 0 || (dx === 0 && dz === 0)) return false;

  const needsSweep = Math.hypot(dx, dz) > settleDistance;
  if (needsSweep) {
    movePlayer(maze, current, dx * blend, dz * blend, radius);
    if (current.x !== x || current.z !== z) return false;
  }

  // A patch can skip the intermediate positions needed to go around a corner.
  if (maze.canOccupy(target.x, target.z, radius)) {
    current.x = target.x;
    current.z = target.z;
    return needsSweep;
  }
  return false;
}

function reach(axis, { min, max }, center) {
  return Math.max(Math.abs(min[axis] - center), Math.abs(max[axis] - center));
}

export function suitFootprint({ root, helmet }) {
  const bounds = new Box3().setFromObject(root, true);
  const bodyRadius = Math.hypot(reach('x', bounds, 0), reach('z', bounds, 0));

  // The helmet can rotate independently of the body, including pitching forward.
  const pivot = helmet.getWorldPosition(new Vector3());
  const head = new Box3().setFromObject(helmet, true);
  const headRadius = Math.hypot(reach('x', head, pivot.x), reach('y', head, pivot.y), reach('z', head, pivot.z));
  return Math.max(bodyRadius, Math.hypot(pivot.x, pivot.z) + headRadius);
}

export function availableWallClearance(maze, x, z, radius) {
  if (maze.canOccupy(x, z, radius)) return radius;

  let available = 0;
  let blocked = radius;
  for (let step = 0; step < fitSteps; step++) {
    const middle = (available + blocked) / 2;
    if (maze.canOccupy(x, z, middle)) available = middle;
    else blocked = middle;
  }
  return available;
}

export function wallSuitPosition(maze, x, z, radius) {
  const row = Math.round(2 * z / maze.spacing);
  const column = Math.round(2 * x / maze.spacing);
  let offsetX = 0;
  let offsetZ = 0;
  for (let r = Math.max(0, row - 2); r <= Math.min(row + 2, maze.rows.length - 1); r++) {
    const vertical = maze.rows[r];
    for (let c = Math.max(0, column - 2); c <= Math.min(column + 2, maze.columns.length - 1); c++) {
      if (!maze.walls[r][c]) continue;
      const horizontal = maze.columns[c];
      const dx = x - Math.max(horizontal.min, Math.min(x, horizontal.max));
      const dz = z - Math.max(vertical.min, Math.min(z, vertical.max));
      const gap = Math.hypot(dx, dz);
      if (gap <= 0 || gap >= radius) continue;
      const push = (radius - gap) / gap;
      const px = dx * push;
      const pz = dz * push;
      if (Math.abs(px) > Math.abs(offsetX)) offsetX = px;
      if (Math.abs(pz) > Math.abs(offsetZ)) offsetZ = pz;
    }
  }
  const length = Math.hypot(offsetX, offsetZ);
  if (!length) return { x, z };
  const scale = Math.min(1, 0.65 / length);
  const position = { x: x + offsetX * scale, z: z + offsetZ * scale };
  return maze.hasClearSegment({ x, z }, position) ? position : { x, z };
}

function* nearbyWallGaps(maze, x, z, radiusX, radiusZ) {
  const { rows, columns, walls } = maze;
  for (let row = 0; row < rows.length; row++) {
    const vertical = rows[row];
    if (vertical.max <= z - radiusZ) continue;
    if (vertical.min >= z + radiusZ) break;
    const dz = Math.max(vertical.min - z, z - vertical.max, 0);
    for (let column = 0; column < columns.length; column++) {
      const horizontal = columns[column];
      if (horizontal.max <= x - radiusX) continue;
      if (horizontal.min >= x + radiusX) break;
      if (walls[row][column]) {
        yield [Math.max(horizontal.min - x, x - horizontal.max, 0), dz];
      }
    }
  }
}

export function canOccupyEllipse(maze, x, z, radiusX, radiusZ) {
  if (!(radiusX > 0 && radiusZ > 0)) return false;
  if (radiusX === radiusZ || !maze.walls) return maze.canOccupy(x, z, Math.max(radiusX, radiusZ));
  const { minX, maxX, minZ, maxZ } = maze.bounds;
  if (x - radiusX < minX || x + radiusX > maxX || z - radiusZ < minZ || z + radiusZ > maxZ) return false;
  for (const [dx, dz] of nearbyWallGaps(maze, x, z, radiusX, radiusZ)) {
    if ((dx / radiusX) ** 2 + (dz / radiusZ) ** 2 < 1) return false;
  }
  return true;
}

export function fitSuitToWalls(maze, x, z, radius) {
  const { minX, maxX, minZ, maxZ } = maze.bounds;
  let scaleX = Math.min(1, (Math.min(x - minX, maxX - x) - suitWallMargin) / radius);
  let scaleZ = Math.min(1, (Math.min(z - minZ, maxZ - z) - suitWallMargin) / radius);
  const corners = [];
  for (const [wallX, wallZ] of nearbyWallGaps(maze, x, z, radius + suitWallMargin, radius + suitWallMargin)) {
    const dx = Math.max(0, wallX - suitWallMargin) / radius;
    const dz = Math.max(0, wallZ - suitWallMargin) / radius;
    if (dx ** 2 + dz ** 2 >= 1) continue;
    if (dz === 0) scaleX = Math.min(scaleX, dx);
    else if (dx === 0) scaleZ = Math.min(scaleZ, dz);
    else corners.push([dx, dz]);
  }

  // Fit against wall faces before considering adjacent tiles of the same wall.
  if (!(scaleX > 0 && scaleZ > 0)) return { scaleX: 0, scaleZ: 0 };
  for (const [gapX, gapZ] of corners) {
    const dx = gapX / scaleX;
    const dz = gapZ / scaleZ;
    if (dx ** 2 + dz ** 2 >= 1) continue;
    // At an oblique corner, blend between the two wall normals. This converges
    // to squeezing just one axis as the actor moves alongside either face.
    const gap = Math.max(dx, dz);
    const weightX = (dx / gap) ** 2;
    const weightZ = (dz / gap) ** 2;
    let clear = 0;
    let blocked = 1;
    for (let step = 0; step < fitSteps; step++) {
      const scale = (clear + blocked) / 2;
      if ((dx / scale ** weightX) ** 2 + (dz / scale ** weightZ) ** 2 >= 1) clear = scale;
      else blocked = scale;
    }
    scaleX *= clear ** weightX;
    scaleZ *= clear ** weightZ;
  }
  return { scaleX, scaleZ };
}
