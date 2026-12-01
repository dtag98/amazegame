import { enemySettings } from './enemy.js';
import { createNavigation } from './navigation.js';

const headings = [
  { dr: -1, dc: 0, yaw: 0 },
  { dr: 0, dc: 1, yaw: -Math.PI / 2 },
  { dr: 1, dc: 0, yaw: Math.PI },
  { dr: 0, dc: -1, yaw: Math.PI / 2 },
];

function spawnCandidates(layout, maze, radius) {
  const candidates = [];
  for (const [row, line] of layout.entries()) {
    for (let column = 0; column < line.length; column++) {
      if (line[column] !== '.') continue;
      const position = maze.cellCenter(row, column);
      if (!maze.canOccupy(position.x, position.z, radius)) continue;
      const exits = headings.filter(({ dr, dc }) => layout[row + dr]?.[column + dc] === '.' &&
        maze.hasClearSegment(position, maze.cellCenter(row + dr, column + dc), radius));
      if (exits.length > 0) candidates.push({ row, column, position, exits });
    }
  }
  if (!candidates.length) throw new Error('The maze has no valid player spawn.');
  return candidates;
}

function withHeading({ row, column, position, exits }, random) {
  const { yaw } = exits[Math.floor(random() * exits.length)];
  return { row, column, position, yaw };
}

export function choosePlayerSpawn(layout, maze, radius, random = Math.random, previous = null) {
  const candidates = spawnCandidates(layout, maze, radius);
  const alternatives = previous
    ? candidates.filter(({ row, column }) => row !== previous.row || column !== previous.column)
    : candidates;
  const choices = alternatives.length ? alternatives : candidates;
  return withHeading(choices[Math.floor(random() * choices.length)], random);
}

export function choosePlayerSpawns(layout, maze, radius, count, random = Math.random, mimic = enemySettings) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('A match must have at least one player.');
  const candidates = spawnCandidates(layout, maze, radius);
  const navigation = createNavigation(layout, maze);
  const offset = Math.floor(random() * candidates.length);
  for (let index = 0; index < candidates.length; index++) {
    const reserved = candidates[(offset + index) % candidates.length];
    const { position } = reserved;
    if (!maze.canOccupy(position.x, position.z, mimic.radius)) continue;
    const route = navigation.search(reserved);
    let pool = candidates.filter(candidate => {
      const distance = route.distanceTo(candidate);
      return Number.isFinite(distance) && distance > 0 && distance >= mimic.spawnPathDistance &&
        Math.hypot(candidate.position.x - position.x, candidate.position.z - position.z) >= mimic.spawnStraightDistance;
    });
    if (pool.length < count) continue;
    const chosen = [];
    const routes = [];
    while (chosen.length < count) {
      const separated = pool.filter(candidate => routes.every(search => search.distanceTo(candidate) >= 3));
      const lessCrowded = separated.length ? separated : pool.filter(candidate => routes.every(search => search.distanceTo(candidate) >= 2));
      const choices = lessCrowded.length ? lessCrowded : pool;
      const spawn = choices[Math.floor(random() * choices.length)];
      chosen.push(withHeading(spawn, random));
      routes.push(navigation.search(spawn));
      pool = pool.filter(candidate => candidate !== spawn);
    }
    return chosen;
  }
  throw new Error('The maze has too few connected player spawns clear of the mimic.');
}
