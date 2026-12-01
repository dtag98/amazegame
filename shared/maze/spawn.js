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

export function choosePlayerSpawns(layout, maze, radius, count, random = Math.random) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('A match must have at least one player.');
  const candidates = spawnCandidates(layout, maze, radius);
  const anchor = candidates[Math.floor(random() * candidates.length)];
  const cellKey = ({ row, column }) => row * layout[0].length + column;
  const byCell = new Map(candidates.map(candidate => [cellKey(candidate), candidate]));
  const nearbySpawns = createNavigation(layout, maze).search(anchor).cells()
    .map(cell => byCell.get(cellKey(cell)))
    .filter(Boolean);
  if (nearbySpawns.length < count) throw new Error('The maze has too few connected player spawns.');
  return nearbySpawns.slice(0, count).map(spawn => withHeading(spawn, random));
}
