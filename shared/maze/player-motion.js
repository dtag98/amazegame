import { movementVector } from './keyboard-motion.js';
import { dimensions, movePlayer } from './maze.js';

export function stepPlayer(maze, position, sprint, elapsed, { forward, strafe, sprintHeld, yaw }, canOccupyBody) {
  const direction = movementVector(forward, strafe, yaw);
  const move = forward || strafe ? distance => {
    const { x, z } = position;
    movePlayer(maze, position, direction.x * distance, direction.z * distance, dimensions.playerRadius, canOccupyBody);
    return position.x !== x || position.z !== z;
  } : undefined;
  return sprint.update(elapsed, sprintHeld, move);
}
