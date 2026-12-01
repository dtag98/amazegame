export const dimensions = Object.freeze({
  corridorWidth: 2,
  wallThickness: 1,
  wallHeight: 2.5,
  eyeHeight: 1.6,
  playerRadius: 0.25,
});

// Each maze sample owns a center strip. The narrower strips between
// samples are open wherever either of their neighboring samples is open.
function makeAxis(cellCount, spacing, wallThickness) {
  const halfWall = wallThickness / 2;
  const segments = [];
  for (let cell = 0; cell < cellCount; cell++) {
    const center = cell * spacing;
    if (cell > 0) {
      segments.push({
        min: segments.at(-1).max,
        max: center - halfWall,
        firstCell: cell - 1,
        lastCell: cell,
      });
    }
    segments.push({
      min: center - halfWall,
      max: center + halfWall,
      firstCell: cell,
      lastCell: cell,
    });
  }
  return segments;
}

function isWall(layout, horizontal, vertical) {
  for (let row = vertical.firstCell; row <= vertical.lastCell; row++) {
    for (let column = horizontal.firstCell; column <= horizontal.lastCell; column++) {
      if (layout[row][column] === '.') return false;
    }
  }
  return true;
}

function makeWallRuns(walls, columns) {
  return walls.map(row => {
    const runs = [];
    let column = 0;
    while (column < row.length) {
      if (!row[column]) {
        column++;
        continue;
      }
      const start = column;
      while (row[column]) column++;
      runs.push({ min: columns[start].min, max: columns[column - 1].max });
    }
    return runs;
  });
}

function intersectsRectangle(from, to, minX, maxX, minZ, maxZ) {
  let entry = 0;
  let exit = 1;
  for (const [start, end, min, max] of [
    [from.x, to.x, minX, maxX],
    [from.z, to.z, minZ, maxZ],
  ]) {
    const delta = end - start;
    if (delta === 0) {
      if (start < min || start > max) return false;
      continue;
    }
    const a = (min - start) / delta;
    const b = (max - start) / delta;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (entry > exit) return false;
  }
  return true;
}

export function createMaze(layout, config = dimensions) {
  const { corridorWidth, wallThickness } = config;
  if (!(corridorWidth > wallThickness && wallThickness > 0)) {
    throw new RangeError('Corridor width must exceed positive wall thickness.');
  }

  const spacing = (corridorWidth + wallThickness) / 2;
  const columns = makeAxis(layout[0].length, spacing, wallThickness);
  const rows = makeAxis(layout.length, spacing, wallThickness);
  const walls = rows.map(row => columns.map(column => isWall(layout, column, row)));
  const wallRuns = makeWallRuns(walls, columns);
  const bounds = {
    minX: columns[0].min,
    maxX: columns.at(-1).max,
    minZ: rows[0].min,
    maxZ: rows.at(-1).max,
  };

  function canOccupy(x, z, radius) {
    if (x - radius < bounds.minX || x + radius > bounds.maxX ||
        z - radius < bounds.minZ || z + radius > bounds.maxZ) return false;

    const radiusSquared = radius * radius;
    for (let row = 0; row < rows.length; row++) {
      const { min, max } = rows[row];
      if (max <= z - radius) continue;
      if (min >= z + radius) break;

      const distanceZ = Math.max(min - z, z - max, 0);
      for (const run of wallRuns[row]) {
        if (run.max <= x - radius) continue;
        if (run.min >= x + radius) break;
        const distanceX = Math.max(run.min - x, x - run.max, 0);
        if (distanceX ** 2 + distanceZ ** 2 < radiusSquared) return false;
      }
    }
    return true;
  }

  function hasClearSegment(from, to, clearance = 0) {
    const lowZ = Math.min(from.z, to.z);
    const highZ = Math.max(from.z, to.z);
    const lowX = Math.min(from.x, to.x);
    const highX = Math.max(from.x, to.x);
    if (lowX < bounds.minX + clearance || highX > bounds.maxX - clearance ||
        lowZ < bounds.minZ + clearance || highZ > bounds.maxZ - clearance) return false;

    for (let row = 0; row < rows.length; row++) {
      const { min, max } = rows[row];
      if (max + clearance < lowZ) continue;
      if (min - clearance > highZ) break;
      for (const run of wallRuns[row]) {
        if (run.max + clearance < lowX) continue;
        if (run.min - clearance > highX) break;
        if (intersectsRectangle(from, to, run.min - clearance, run.max + clearance,
          min - clearance, max + clearance)) return false;
      }
    }
    return true;
  }

  return {
    columns, rows, walls, bounds, spacing, canOccupy, hasClearSegment,
    cellCenter: (row, column) => ({ x: column * spacing, z: row * spacing }),
  };
}

export function circlesOverlap(x, z, radius, other, otherRadius) {
  return (x - other.x) ** 2 + (z - other.z) ** 2 < (radius + otherRadius) ** 2;
}

export function movePlayer(maze, position, dx, dz, radius, canOccupyBody, stop) {
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (radius / 2)));
  const stepX = dx / steps;
  const stepZ = dz / steps;

  for (let step = 0; step < steps; step++) {
    const x = position.x + stepX;
    if (maze.canOccupy(x, position.z, radius) && (!canOccupyBody || canOccupyBody(x, position.z))) position.x = x;
    if (stop?.()) return;
    const z = position.z + stepZ;
    if (maze.canOccupy(position.x, z, radius) && (!canOccupyBody || canOccupyBody(position.x, z))) position.z = z;
    if (stop?.()) return;
  }
}
