import { distanceBetween } from './navigation.js';

export const searchSettings = Object.freeze({
  escapeDistance: 12,
  lostSightDelay: 3,
  duration: [8, 12],
  radius: 8,
  minDestinationDistance: 2,
});

export function createSearch({ navigation, maze, position, lastKnown, settings, random }) {
  const origin = navigation.cellAt(lastKnown ?? position);
  const nearby = navigation.search(origin);
  const visited = new Set();
  let visitLastKnown = Boolean(origin);
  const key = ({ row, column }) => `${row},${column}`;

  return {
    nextRoute() {
      const from = navigation.cellAt(position, settings.radius);
      if (!from) return [];
      if (visitLastKnown) {
        visitLastKnown = false;
        visited.add(key(origin));
        const first = navigation.search(from).routeTo(origin)
          ?.map(cell => ({ cell, point: navigation.center(cell) })) ?? [];
        const end = first.at(-1)?.point;
        if (lastKnown && end && distanceBetween(end, lastKnown) > 1e-7 &&
            maze.hasClearSegment(end, lastKnown, settings.radius)) first.push({ point: lastKnown });
        if (first.some(({ point }) => distanceBetween(position, point) > 1e-7)) return first;
      }

      const paths = navigation.search(from, (cell, previous) =>
        nearby.distanceTo(cell) <= settings.search.radius || nearby.distanceTo(cell) < nearby.distanceTo(previous));
      const candidates = nearby.cells().filter(cell => {
        const distance = nearby.distanceTo(cell);
        return !visited.has(key(cell)) && distance >= settings.search.minDestinationDistance &&
          distance <= settings.search.radius && paths.distanceTo(cell) > 0 &&
          Number.isFinite(paths.distanceTo(cell));
      });
      const intersections = candidates.filter(navigation.isIntersection);
      const choices = intersections.length ? intersections : candidates;
      if (!choices.length) return [];
      const destination = choices[Math.floor(random() * choices.length)];
      visited.add(key(destination));
      return paths.routeTo(destination).map(cell => ({ cell, point: navigation.center(cell) }));
    },
  };
}
