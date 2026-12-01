const directions = [[-1, 0], [0, -1], [0, 1], [1, 0]];

export function distanceBetween(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function routeDistance(position, route) {
  let distance = 0;
  let previous = position;
  for (const { point } of route) {
    distance += distanceBetween(previous, point);
    previous = point;
  }
  return distance;
}

export function sameCell(a, b) {
  return a?.row === b?.row && a?.column === b?.column;
}

export function createNavigation(layout, maze) {
  const width = layout[0].length;
  const isWalkable = (row, column) => layout[row]?.[column] === '.';
  const indexOf = ({ row, column }) => row * width + column;
  const cell = index => ({ row: Math.floor(index / width), column: index % width });
  const center = ({ row, column }) => maze.cellCenter(row, column);

  function cellAt(position, clearance = 0) {
    const row = Math.floor(position.z / maze.spacing);
    const column = Math.floor(position.x / maze.spacing);
    let closest = null;
    let bestDistance = Infinity;
    for (let r = row; r <= row + 1; r++) {
      for (let c = column; c <= column + 1; c++) {
        if (!isWalkable(r, c)) continue;
        const point = maze.cellCenter(r, c);
        const distance = distanceBetween(position, point);
        if (distance < bestDistance && maze.hasClearSegment(position, point, clearance)) {
          closest = { row: r, column: c };
          bestDistance = distance;
        }
      }
    }
    return closest;
  }

  function search(start, allows = () => true) {
    const previous = new Int32Array(layout.length * width).fill(-1);
    const steps = new Int32Array(previous.length).fill(-1);
    const queue = [];
    if (start && isWalkable(start.row, start.column)) {
      queue.push(indexOf(start));
      steps[queue[0]] = 0;
    }

    for (let head = 0; head < queue.length; head++) {
      const current = queue[head];
      const { row, column } = cell(current);
      for (const [dr, dc] of directions) {
        const r = row + dr;
        const c = column + dc;
        if (!isWalkable(r, c)) continue;
        const next = indexOf({ row: r, column: c });
        if (steps[next] !== -1 || !allows({ row: r, column: c }, { row, column })) continue;
        previous[next] = current;
        steps[next] = steps[current] + 1;
        queue.push(next);
      }
    }

    return {
      cells: () => queue.map(cell),
      distanceTo(target) {
        if (!isWalkable(target.row, target.column)) return Infinity;
        const stepCount = steps[indexOf(target)];
        return stepCount >= 0 ? stepCount * maze.spacing : Infinity;
      },
      routeTo(target) {
        if (!isWalkable(target.row, target.column)) return null;
        const route = [];
        let index = indexOf(target);
        if (!(steps[index] >= 0)) return null;
        for (; index !== -1; index = previous[index]) route.push(cell(index));
        return route.reverse();
      },
    };
  }

  function selectTarget(start, players) {
    const routes = search(start);
    let best = null;
    for (const player of players) {
      const goal = cellAt(player);
      if (!goal) continue;
      const distance = routes.distanceTo(goal) + distanceBetween(center(goal), player);
      if (distance < (best?.distance ?? Infinity)) {
        best = { player, goal, distance };
      }
    }
    return best && { ...best, route: routes.routeTo(best.goal) };
  }

  const exits = ({ row, column }) => directions.filter(([dr, dc]) => isWalkable(row + dr, column + dc));
  const isIntersection = cell => exits(cell).length >= 3;

  return { cellAt, center, exits, isIntersection, search, selectTarget };
}
