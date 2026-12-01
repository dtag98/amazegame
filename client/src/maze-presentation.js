import { Box3, Vector3 } from 'three';
import { movePlayer } from '../../shared/maze/maze.js';

const settleDistance = 0.0001;
const fitSteps = 8;

export function smoothMazePosition(maze, current, target, blend, radius) {
  const { x, z } = current;
  const dx = target.x - x;
  const dz = target.z - z;
  if (blend <= 0 || (dx === 0 && dz === 0)) return;

  if (Math.hypot(dx, dz) > settleDistance) {
    movePlayer(maze, current, dx * blend, dz * blend, radius);
    if (current.x !== x || current.z !== z) return;
  }

  // A patch can skip the intermediate positions needed to go around a corner.
  if (maze.canOccupy(target.x, target.z, radius)) {
    current.x = target.x;
    current.z = target.z;
  }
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
