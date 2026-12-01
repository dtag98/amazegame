import { distanceBetween, routeDistance, sameCell } from './navigation.js';

export function sampleRange([min, max], random) {
  return min + (max - min) * random();
}

export function selectAction(actions, previous, random) {
  const enabled = Object.entries(actions).filter(([, { weight }]) => weight > 0);
  const alternatives = enabled.filter(([name]) => name !== previous);
  const candidates = alternatives.length ? alternatives : enabled;
  if (candidates.length === 0) return 'observing';
  let roll = random() * candidates.reduce((total, [, { weight }]) => total + weight, 0);
  for (const [name, { weight }] of candidates) {
    if (roll < weight) return name;
    roll -= weight;
  }
  return candidates.at(-1)[0];
}

export function keepsSeparation(from, to, player, separation) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const lengthSquared = dx * dx + dz * dz;
  const dot = (player.x - from.x) * dx + (player.z - from.z) * dz;
  const startDistance = distanceBetween(from, player);
  if (startDistance < separation) return dot <= 0 && lengthSquared > 0;
  const t = lengthSquared ? Math.max(0, Math.min(1, dot / lengthSquared)) : 0;
  return Math.hypot(from.x + t * dx - player.x, from.z + t * dz - player.z) >= separation;
}

export function findPassingRoute(maze, position, player, settings) {
  const distance = distanceBetween(position, player);
  const { passRange, passOffset, passBeyond, separation } = settings;
  if (distance < separation || distance > passRange || !maze.hasClearSegment(position, player)) return null;

  const dx = (player.x - position.x) / distance;
  const dz = (player.z - position.z) / distance;
  for (const side of [1, -1]) {
    const sx = -dz * passOffset * side;
    const sz = dx * passOffset * side;
    const beyond = { x: player.x + dx * passBeyond, z: player.z + dz * passBeyond };
    const route = [
      { x: position.x + sx, z: position.z + sz },
      { x: beyond.x + sx, z: beyond.z + sz },
      beyond,
    ];
    let from = position;
    const clear = route.every(to => {
      const valid = maze.hasClearSegment(from, to, settings.radius) &&
        keepsSeparation(from, to, player, separation);
      from = to;
      return valid;
    });
    if (clear) return route.map(point => ({ point }));
  }
  return null;
}

// Include the distance from the player's actual position to its grid anchor.
export function playerDistances(navigation, player, cache = {}) {
  const anchor = navigation.cellAt(player);
  if (!cache.search || !sameCell(anchor, cache.anchor)) {
    cache.anchor = anchor;
    cache.search = navigation.search(anchor);
  }
  const search = cache.search;
  const offset = anchor ? distanceBetween(navigation.center(anchor), player) : 0;
  return cell => cell ? search.distanceTo(cell) + offset : Infinity;
}

export function refineMimicRoute(route, maze, position, player, settings, random) {
  if (!settings.freeMovement.enabled || !maze.hasClearSegment(position, player) || route.length === 0) return route;

  const clear = (from, to) => maze.hasClearSegment(from, to, settings.radius) &&
    keepsSeparation(from, to, player, settings.separation);
  const destination = route.at(-1);
  const previous = route.at(-2)?.point ?? position;
  const length = distanceBetween(previous, destination.point);
  if (length > 0) {
    const x = (destination.point.z - previous.z) / length;
    const z = (previous.x - destination.point.x) / length;
    const sign = random() < 0.5 ? -1 : 1;
    const offset = [sampleRange(settings.freeMovement.lateralOffset, random), settings.freeMovement.fallbackOffset]
      .flatMap(amount => [amount * sign, -amount * sign])
      .map(amount => ({ x: destination.point.x + x * amount, z: destination.point.z + z * amount }))
      .find(point => clear(previous, point));
    if (offset) route = [...route.slice(0, -1), { ...destination, point: offset }];
  }

  const refined = [];
  let from = position;
  for (let index = 0; index < route.length;) {
    let next = route.length - 1;
    while (next > index && !clear(from, route[next].point)) next--;
    const waypoint = route[next];
    refined.push(waypoint);
    from = waypoint.point;
    index = next + 1;
  }
  return refined;
}

function findLeadingRoute({ maze, navigation, position, player, playerYaw, fromPlayer, settings, random }) {
  const { radius, separation, mimicLeash, leading } = settings;
  const ahead = point => -(point.x - player.x) * Math.sin(playerYaw) - (point.z - player.z) * Math.cos(playerYaw);
  const safe = (from, to) => maze.hasClearSegment(from, to, radius) && keepsSeparation(from, to, player, separation);
  const passing = ahead(position) < 1 ? findPassingRoute(maze, position, player, settings) : null;
  const prefix = passing && ahead(passing.at(-1).point) >= 1 &&
    passing.every(({ point }) => fromPlayer(navigation.cellAt(point)) <= mimicLeash) ? passing : [];
  const start = prefix.at(-1)?.point ?? position;
  const anchor = navigation.cellAt(start, radius);
  if (!anchor) return null;
  const routes = navigation.search(anchor, (cell, from) => fromPlayer(cell) <= mimicLeash &&
    safe(sameCell(from, anchor) ? start : navigation.center(from), navigation.center(cell)));
  const destinations = routes.cells().filter(cell => {
    const distance = routes.distanceTo(cell);
    const point = navigation.center(cell);
    return distance >= leading.distance[0] && distance <= leading.distance[1] && ahead(point) >= 1;
  });
  const priority = cell => {
    const exits = navigation.exits(cell);
    if (exits.length === 1) return 2;
    if (exits.length === 2 && (exits[0][0] !== -exits[1][0] || exits[0][1] !== -exits[1][1])) return 1;
    return 0;
  };
  if (!destinations.length) return prefix.length ? prefix : null;
  const best = Math.max(...destinations.map(priority));
  const choices = destinations.filter(cell => priority(cell) === best);
  const goal = choices[Math.floor(random() * choices.length)];
  return [...prefix, ...routes.routeTo(goal).slice(1).map(cell => ({ cell, point: navigation.center(cell) }))];
}

export function createMimicAction({
  name, maze, navigation, position, player, playerYaw = 0, fromPlayer, settings, random, strict = false, destination = null,
}) {
  const action = settings.actions[name];
  const makeAction = (selected, route = []) => ({
    name: selected,
    route,
    remaining: sampleRange(settings.actions[selected].duration, random),
    blocked: 0,
    recoveryAttempted: false,
  });
  if (name === 'observing') return makeAction(name);
  if (name === 'following') {
    return { ...makeAction(name), gap: sampleRange(action.distance, random) };
  }
  if (name === 'leading') {
    const route = findLeadingRoute({ maze, navigation, position, player, playerYaw, fromPlayer, settings, random });
    if (!route) return null;
    const lead = makeAction(name, route);
    lead.remaining = Math.max(lead.remaining, routeDistance(position, route) / settings.walkSpeed);
    lead.waited = 0;
    lead.playerYaw = playerYaw;
    lead.unseen = 0;
    lead.lookBacks = 1 + Math.floor(random() * 3);
    lead.lookBackIn = 0;
    lead.lookBackRemaining = 0;
    return lead;
  }

  if (name === 'passing') {
    const route = findPassingRoute(maze, position, player, settings);
    if (route?.every(({ point }) => fromPlayer(navigation.cellAt(point)) <= settings.mimicLeash)) {
      const passing = makeAction(name, route);
      passing.remaining = Math.max(passing.remaining, routeDistance(position, route) / settings.walkSpeed);
      return passing;
    }
    if (strict) return null;
    name = 'exploring';
  }

  const anchor = navigation.cellAt(position, settings.radius);
  const minimumDistance = name === 'retreating' ? fromPlayer(anchor) : 0;
  const routes = navigation.search(anchor, (cell, from) => {
    const distance = fromPlayer(cell);
    return distance >= minimumDistance && distance <= settings.mimicLeash &&
      keepsSeparation(navigation.center(from), navigation.center(cell), player, settings.separation);
  });
  const [min, max] = settings.actions[name].distance;
  const candidates = routes.cells().filter(cell => {
    const distance = routes.distanceTo(cell);
    if (destination) return sameCell(cell, destination);
    if (!(distance > 0 && distance >= min && distance <= max)) return false;
    if (name === 'hesitating') return navigation.isIntersection(cell);
    if (name === 'retreating') return fromPlayer(cell) > fromPlayer(anchor);
    return true;
  });
  if (candidates.length === 0) return strict ? null : makeAction('observing');

  const goal = candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];
  const route = routes.routeTo(goal).map(cell => ({ cell, point: navigation.center(cell) }));
  const selected = makeAction(name, route);
  return {
    ...selected,
    route: refineMimicRoute(route, maze, position, player, settings, random),
    destination: goal,
  };
}
