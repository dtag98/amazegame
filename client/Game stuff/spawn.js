const headings = [
  { dr: -1, dc: 0, yaw: 0 },
  { dr: 0, dc: 1, yaw: -Math.PI / 2 },
  { dr: 1, dc: 0, yaw: Math.PI },
  { dr: 0, dc: -1, yaw: Math.PI / 2 },
];

export function choosePlayerSpawn(layout, maze, radius, random = Math.random, previous = null) {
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
  if (candidates.length === 0) throw new Error('The maze has no valid player spawn.');
  const alternatives = previous
    ? candidates.filter(({ row, column }) => row !== previous.row || column !== previous.column)
    : candidates;
  const choices = alternatives.length > 0 ? alternatives : candidates;
  const { row, column, position, exits } = choices[Math.floor(random() * choices.length)];
  const { yaw } = exits[Math.floor(random() * exits.length)];
  return { row, column, position, yaw };
}
