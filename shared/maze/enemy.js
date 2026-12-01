import { movePlayer } from './maze.js';
import { createMimicAction, keepsSeparation, playerDistances, sampleRange, selectAction } from './mimic-actions.js';
import { createNavigation, distanceBetween, routeDistance, sameCell } from './navigation.js';
import { createSearch, searchSettings } from './search.js';
import { createMotionHistory, createSocialAction, socialSettings, socialTravelTime } from './social.js';
import { approximateJiggle, createInputHistory, hasReversals } from './keyboard-motion.js';
import { createGaze, createTrackingAim, gazeSettings, trackingSettings } from './gaze.js';
import { sprintSettings } from './sprint.js';
import { aggressiveSpeed, catchUpBonus, progressionSettings } from './round-progression.js';

export const enemySettings = Object.freeze({
  hearing: { clearRange: 8, aroundCornerRange: 5, attentionTime: 0.8, yawLimit: Math.PI * 0.42, turnSpeed: 4 },
  radius: 0.18,
  spawnPathDistance: 18,
  spawnStraightDistance: 8,
  repathInterval: 0.25,
  farApproachSpeed: 2,
  walkSpeed: sprintSettings.walkSpeed,
  sprintSpeed: sprintSettings.sprintSpeed,
  fastApproachDistance: 5,
  slowApproachDistance: 20,
  hunt: { stepSeconds: 5, speedBonus: 0.65, maxSteps: 3, patience: [1, 0.8, 0.6] },
  cautious: { entryRange: 6, contactRange: 5, gap: [3.5, 4.25], trustTime: 2.5, lostContact: 1.5 },
  trustedCopy: { strafe: 0.65, forward: 0.45, cooldown: 3, quiet: 0.35 },
  idle: { after: 0.75, tolerance: 0.08 },
  followSprint: { chance: 0.5, duration: [0.25, 0.45], cooldown: 12 },
  leading: { chance: 0.65, cooldown: 6, retry: 2, distance: [2, 7], waitGap: 4.5, waitTime: 1.5,
    recentMovement: 1.25, cornerGrace: 0.65, lookBackEvery: 1, lookBackTime: 0.55 },
  followOffset: { enabled: true, lateral: [0.25, 0.55], forward: 1.15 },
  mimicDurationMin: 5,
  mimicDurationMax: 15,
  attackDistance: 5,
  attackWait: 5,
  ambush: { distance: 1.5, chance: 0.25, wait: 2 },
  mimicLeash: 12,
  separation: 0.65,
  blockedTimeout: 0.75,
  turnSpeed: Math.PI * 2,
  passRange: 4,
  passOffset: 0.75,
  passBeyond: 2,
  actions: {
    following: { weight: 25, duration: [1.5, 3], distance: [2, 4] },
    exploring: { weight: 25, duration: [2, 4], distance: [3, 8] },
    passing: { weight: 10, duration: [2, 4] },
    observing: { weight: 15, duration: [0.5, 1.3] },
    hesitating: { weight: 10, duration: [3, 3], distance: [0, 6], pause: [0.4, 1] },
    retreating: { weight: 10, duration: [1, 2.5], distance: [1.5, 6] },
    sprinting: { weight: 5, duration: [0.5, 1.25], distance: [1.5, 6] },
    leading: { weight: 0, duration: [2, 4] },
  },
  chaseSpeed: 6,
  chaseStopDistance: 0.65,
  captureDistance: 0.9,
  social: socialSettings,
  search: searchSettings,
  gaze: gazeSettings,
  tracking: trackingSettings,
  following: { stopInside: 0.25, resumeOutside: 0.45, slowDistance: 0.9, minimumSpeedScale: 0.35 },
  drift: { distance: [0.25, 0.55], pause: [0.6, 1.2], speedScale: 0.4 },
  freeMovement: { enabled: true, lateralOffset: [0.35, 0.72], fallbackOffset: 0.25 },
});

const waypointTolerance = 1e-7;

export function approachSpeed(distance, settings = enemySettings) {
  const range = settings.slowApproachDistance - settings.fastApproachDistance;
  const progress = Math.max(0, Math.min(1, (settings.slowApproachDistance - distance) / range));
  return settings.farApproachSpeed + progress * (settings.walkSpeed - settings.farApproachSpeed);
}

function chooseSpawn(navigation, player, settings, random) {
  const playerCell = navigation.cellAt(player);
  const search = navigation.search(playerCell);
  const candidates = [];
  let fallback = null;
  let farthest = 0;
  for (const cell of search.cells()) {
    const pathDistance = search.distanceTo(cell);
    if (pathDistance === 0) continue;
    const center = navigation.center(cell);
    if (pathDistance > farthest) {
      fallback = center;
      farthest = pathDistance;
    }
    if (pathDistance >= settings.spawnPathDistance &&
        distanceBetween(center, player) >= settings.spawnStraightDistance) candidates.push(center);
  }
  return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))] ?? fallback;
}

function chooseGroupSpawn(navigation, maze, players, settings, random) {
  if (!players.length) throw new Error('The mimic needs at least one player spawn.');
  const routes = players.map(player => navigation.search(navigation.cellAt(player)));
  const candidates = [];
  for (const cell of routes[0].cells()) {
    const center = navigation.center(cell);
    if (!maze.canOccupy(center.x, center.z, settings.radius)) continue;
    const separated = players.every((player, index) => {
      const distance = routes[index].distanceTo(cell);
      return Number.isFinite(distance) && distance > 0 && distance >= settings.spawnPathDistance &&
        distanceBetween(center, player) >= settings.spawnStraightDistance;
    });
    if (separated) candidates.push(center);
  }
  if (!candidates.length) throw new Error('The maze has no mimic spawn clear of every player.');
  return candidates[Math.floor(random() * candidates.length)];
}

function followRoute(maze, position, route, budget, radius, canStep, canOccupyBody, stop) {
  let moved = 0;
  while (route.length > 0) {
    const { point } = route[0];
    const distance = distanceBetween(position, point);
    if (distance <= waypointTolerance) {
      route.shift();
      continue;
    }
    if (budget <= waypointTolerance) break;

    let step = Math.min(distance, budget);
    const before = { ...position };
    const endpoint = length => ({
      x: before.x + (point.x - before.x) * length / distance,
      z: before.z + (point.z - before.z) * length / distance,
    });
    if (canStep && !canStep(before, endpoint(step))) {
      let low = 0;
      let high = step;
      while (high - low > waypointTolerance) {
        const middle = (low + high) / 2;
        if (canStep(before, endpoint(middle))) low = middle;
        else high = middle;
      }
      step = low;
    }
    const end = endpoint(step);
    if (step <= waypointTolerance) return { moved, blocked: true };
    movePlayer(maze, position, end.x - before.x, end.z - before.z, radius, canOccupyBody, stop);
    if (canStep && !canStep(before, position)) {
      Object.assign(position, before);
      return { moved, blocked: true };
    }
    const progress = distanceBetween(before, position);
    moved += progress;
    if (stop?.()) return { moved, blocked: false };
    if (distanceBetween(position, point) > waypointTolerance) {
      return { moved, blocked: progress <= waypointTolerance };
    }
    route.shift();
    budget -= step;
  }
  return { moved, blocked: false };
}

export const enemyStates = Object.freeze(['approaching', 'cautious', 'trusted', 'chasing', 'searching']);

const cautiousActions = ['a-d-spam', 'w-s-spam', 'backing-away'];

export function createEnemy({
  layout, maze, player, players, onCapture, canOccupyBody, getProgression, settings = enemySettings,
  random = Math.random, gazeRandom = Math.random, trackingRandom = Math.random,
}) {
  const navigation = createNavigation(layout, maze);
  const multiplayer = players !== undefined;
  const position = multiplayer
    ? chooseGroupSpawn(navigation, maze, players, settings, random)
    : chooseSpawn(navigation, player, settings, random);
  if (!position) return null;

  let state = 'approaching';
  let huntTime = 0;
  let impatience = 0;
  let cautiousGap = 0;
  let cautiousTime = 0;
  let contactLost = 0;
  let checkedPlayer = false;
  let copyIn = 0;
  let copyBurst = false;
  let copyQuiet = 0;
  let leadIn = 0;
  let idleAnchor;
  let idleTime = 0;
  let targetMoved = false;
  let wasSprinting = false;
  let sprintIn = 0;
  let sprintRemaining = 0;
  let sideRoute = [];
  let sidePause = null;
  let sidestep = false;
  let mimicDuration = 0;
  let mimicElapsed = 0;
  let ambush = null;
  let ambushTime = 0;
  let caught = false;
  let untilRepath = 0;
  let target = null;
  let trackedTarget = null;
  let route = [];
  let pathGoal = null;
  let routeDirty = true;
  let directRoute = false;
  let action = null;
  let previousAction = null;
  let fromPlayer = null;
  let distanceSource = null;
  let yaw = 0;
  let pitch = 0;
  let voiceYaw = 0;
  let voiceAttention = 0;
  let lastHeard = null;
  let override = null;
  let frozen = false;
  let retryIn = 0;
  let blocked = false;
  let speed = 0;
  let diagnosticPath = null;
  const leashField = {};
  let motion = createMotionHistory(settings.social);
  let inputs = createInputHistory(settings.social.history);
  let observingInput = false;
  let gaze = createGaze(settings.gaze, gazeRandom);
  let trackingAim = null;
  let trackingBearing = null;
  let moveHeading = null;
  let lastKnown = null;
  let lostSight = 0;
  let searchTime = 0;
  let searchBlocked = 0;
  let searchPlan = null;
  let searchExhausted = false;
  let reason = 'Spawned and began approaching';
  const huntStep = () => Math.min(settings.hunt.maxSteps, Math.floor((huntTime + waypointTolerance) / settings.hunt.stepSeconds));
  let phase;
  let approachStarted;
  let recoverUntil = 0;
  let groupUntil = 0;
  let encounterRoll = 0;
  let attackReadyAt = 0;
  let cautiousSince;
  let speedPlan;
  const multiplier = () => phase?.multiplier ?? 1;
  const patience = () => phase?.aggression.patience ?? settings.hunt.patience[impatience] ?? settings.hunt.patience.at(-1);
  const canAttack = () => !override && !phase?.graceRemaining;
  const withinCapture = () => target && distanceBetween(position, target) <= settings.captureDistance &&
    maze.hasClearSegment(position, target);
  const disguised = () => state === 'cautious' || state === 'trusted';

  function resetTargetHistory() {
    idleAnchor = undefined;
    idleTime = 0;
    targetMoved = wasSprinting = false;
    sprintRemaining = 0;
    motion = createMotionHistory(settings.social);
    inputs = createInputHistory(settings.social.history);
    observingInput = false;
    fromPlayer = null;
    distanceSource = null;
  }

  function releaseTarget(why) {
    target = trackedTarget = null;
    pathGoal = null;
    huntTime = 0;
    ambush = null;
    ambushTime = 0;
    groupUntil = 0;
    resetTargetHistory();
    changeState('approaching', why);
  }

  function updateRoute(check, target = trackedTargetForRoute()) {
    if (!target) {
      route = [];
      routeDirty = true;
      return;
    }
    const directTarget = directRoute && route[0]?.point;
    if (!check && !routeDirty && (!directTarget || distanceBetween(directTarget, target) === 0)) return;

    if (maze.hasClearSegment(position, target, settings.radius)) {
      route = [{ point: { ...target } }];
      directRoute = true;
      routeDirty = false;
      return;
    }

    const goal = navigation.cellAt(target);
    const next = route[0];
    const keepLeg = next?.cell && maze.hasClearSegment(position, next.point, settings.radius);
    if (routeDirty || directRoute || !sameCell(goal, pathGoal) || next && !keepLeg) {
      const anchor = navigation.cellAt(position, settings.radius);
      let cells = goal && navigation.search(anchor).routeTo(goal);
      if (goal && keepLeg && !sameCell(anchor, next.cell)) {
        const committed = navigation.search(next.cell).routeTo(goal);
        if (committed && (!cells || committed.length <= cells.length)) cells = committed;
      }
      route = cells?.map(cell => ({ cell, point: navigation.center(cell) })) ?? [];
      pathGoal = goal;
    } else if (route.length > 0 && !route.at(-1).cell) {
      route.pop();
    }
    const last = route.at(-1)?.point;
    if (last && maze.hasClearSegment(last, target, settings.radius)) route.push({ point: { ...target } });
    directRoute = false;
    routeDirty = false;
  }

  function trackedTargetForRoute() {
    return phase && state === 'chasing' && lostSight > 0 && phase.tier < 3 && !phase.lms && !override ? lastKnown : target;
  }

  function face(dx, dz, elapsed) {
    if (Math.hypot(dx, dz) <= waypointTolerance) return;
    const desired = Math.atan2(dx, dz);
    const difference = Math.atan2(Math.sin(desired - yaw), Math.cos(desired - yaw));
    const limit = settings.turnSpeed * elapsed;
    yaw += Math.max(-limit, Math.min(limit, difference));
    yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  }

  function trackPlayer(elapsed) {
    trackingAim ??= createTrackingAim(settings.tracking, trackingRandom);
    trackingBearing = trackingAim(elapsed, position, target, yaw);
    face(Math.sin(trackingBearing), Math.cos(trackingBearing), elapsed);
  }

  function changeState(next, why) {
    const prior = state;
    state = next;
    if (phase && prior !== next) approachStarted = next === 'approaching' ? phase.now : undefined;
    reason = why;
    voiceYaw = 0;
    voiceAttention = 0;
    lastHeard = null;
    action = null;
    trackingAim = null;
    previousAction = null;
    fromPlayer = null;
    route = [];
    sideRoute = [];
    sidePause = null;
    sidestep = false;
    directRoute = false;
    routeDirty = true;
    retryIn = 0;
    blocked = false;
    pitch = 0;
    gaze = createGaze(settings.gaze, gazeRandom);
    searchBlocked = 0;
    searchPlan = null;
    searchTime = 0;
    searchExhausted = false;
    if (next !== 'searching') lostSight = 0;
    if (next === 'approaching') {
      lastKnown = null;
      impatience = 0;
    }
    if (next === 'cautious') {
      cautiousSince = phase?.now;
      cautiousGap = sampleRange(settings.cautious.gap, random);
      cautiousTime = contactLost = 0;
      checkedPlayer = false;
    } else if (next === 'trusted') {
      encounterRoll = random();
      mimicDuration = (settings.mimicDurationMin + (settings.mimicDurationMax - settings.mimicDurationMin) * encounterRoll) * patience();
      mimicElapsed = 0;
      copyIn = 0;
      copyBurst = false;
      copyQuiet = 0;
      leadIn = 0;
      sprintRemaining = 0;
      if (prior !== 'trusted') {
        motion = createMotionHistory(settings.social);
        inputs = createInputHistory(settings.social.history);
        observingInput = false;
      }
      ambush = null;
      ambushTime = 0;
    } else if (next === 'searching') {
      if (prior !== 'searching') huntTime = 0;
      motion = createMotionHistory(settings.social);
      inputs = createInputHistory(settings.social.history);
      observingInput = false;
      searchTime = sampleRange(settings.search.duration, random);
      searchPlan = createSearch({ navigation, maze, position, lastKnown, settings, random });
    }
  }

  function beginAction(name, strict = false, destination, why = null, { probe, copy, playerYaw } = {}) {
    if (name !== 'following') {
      sideRoute = [];
      sidePause = null;
      sidestep = false;
    }
    if (Object.hasOwn(settings.social.actions, name)) {
      const visible = distanceBetween(position, target) <= settings.social.range &&
        maze.hasClearSegment(position, target);
      action = visible ? createSocialAction({
        name, maze, navigation, position, player: target, copy: copy ?? inputs.recent(settings.social.copyTime), settings, random, probe,
      }) : null;
      if (action) previousAction = action.name;
      else if (!strict) {
        beginAction('following', false, null, `No safe ${name} interaction; resumed following`);
        return;
      } else retryIn = settings.social.cooldown;
      reason = !action || action.name !== name ? `No safe ${name} interaction` : (why ?? `Selected ${name}`);
      return;
    }
    action = createMimicAction({
      name, maze, navigation, position, player: target, playerYaw, fromPlayer, settings, random, strict, destination,
    });
    if (action) previousAction = action.name;
    if (!action) retryIn = settings.repathInterval;
    if (name === 'following') routeDirty = true;
    reason = !action || action.name !== name ? `No safe ${name} route` : (why ?? `Selected ${name}`);
  }

  function updateDistanceSource() {
    if (!distanceSource || distanceBetween(distanceSource, target) > 0.05 || !fromPlayer) {
      fromPlayer = playerDistances(navigation, target, leashField);
      distanceSource = { ...target };
    }
  }

  function move(routeToFollow, budget, elapsed, separate, faceMovement = true) {
    const before = { ...position };
    const canStep = separate ? (from, to) => keepsSeparation(from, to, target, settings.separation) : undefined;
    const stop = phase && state === 'chasing' && canAttack() ? withinCapture : undefined;
    const result = followRoute(maze, position, routeToFollow, budget, settings.radius, canStep, canOccupyBody, stop);
    speed = elapsed > 0 ? result.moved / elapsed : 0;
    blocked = result.blocked && result.moved <= waypointTolerance;
    if (result.moved > waypointTolerance) moveHeading = Math.atan2(position.x - before.x, position.z - before.z);
    if (faceMovement) face(position.x - before.x, position.z - before.z, elapsed);
  }

  function runKeyboard(elapsed) {
    const gesture = action;
    let time = elapsed;
    let traveled = 0;
    while (time > waypointTolerance && gesture.route.length) {
      const beat = gesture.route[0];
      const step = Math.min(time, beat.duration);
      if (distanceBetween(position, beat.point) > waypointTolerance) {
        move([beat], gesture.speed * multiplier() * step, step, true, false);
        traveled += speed * step;
        if (blocked) {
          action = null;
          retryIn = settings.social.cooldown;
          reason = 'Keyboard movement obstructed';
          break;
        }
      }
      time -= step;
      beat.duration -= step;
      gesture.remaining -= step;
      if (beat.duration <= waypointTolerance) gesture.route.shift();
    }
    speed = elapsed > 0 ? traveled / elapsed : 0;
    face(Math.sin(gesture.bodyYaw), Math.cos(gesture.bodyYaw), elapsed);
    if (!gesture.route.length) action = null;
  }

  function runSocial(elapsed) {
    const gesture = action;
    const { name } = gesture;
    const canLoseSight = name === 'peeking' || name === 'fake-departure' || name === 'startled-sprint';
    const heading = () => face(target.x - position.x, target.z - position.z, elapsed);
    if (!canLoseSight && !maze.hasClearSegment(position, target)) {
      action = null;
      retryIn = settings.social.cooldown;
      reason = 'Lost sight during a social interaction';
      return;
    }
    if (gesture.keyboard) {
      runKeyboard(elapsed);
      return;
    }
    gesture.elapsed += elapsed;
    gesture.remaining -= elapsed;
    if (gesture.route.length || gesture.wait > 0) {
      const travelTime = Math.max(0, elapsed - gesture.wait);
      gesture.wait = Math.max(0, gesture.wait - elapsed);
      const beat = gesture.route[0];
      if (beat && travelTime > 0) {
        const leg = [beat];
        move(leg, (beat.speed ?? gesture.speed) * multiplier() * travelTime, elapsed, true, canLoseSight);
        if (leg.length === 0) {
          gesture.route.shift();
          gesture.wait = beat.pause;
        }
        if (blocked) {
          action = null;
          retryIn = settings.social.cooldown;
          reason = 'Social movement obstructed';
          return;
        }
      }
      if (name === 'circling') trackPlayer(elapsed);
      else if (!canLoseSight) heading();
      gesture.remaining = gesture.wait + socialTravelTime(position, gesture.route, gesture.speed);
      if (!gesture.route.length && gesture.wait <= 0) action = null;
      return;
    }
    const progress = Math.min(1, gesture.elapsed / gesture.duration);
    const wave = Math.sin(progress * Math.PI * 2 * gesture.repetitions + Math.sin(progress * 6) * 0.18) *
      Math.sin(Math.PI * progress) * gesture.amplitude;
    if (name === 'spinning') {
      gesture.baseYaw ??= yaw;
      yaw = gesture.baseYaw + gesture.direction * progress * Math.PI * 2;
    } else {
      yaw -= gesture.yawOffset ?? 0;
      heading();
      if (name === 'nodding') pitch = wave;
      if (name === 'head-shaking') {
        gesture.yawOffset = wave;
        yaw += wave;
      }
    }
    if (gesture.remaining <= waypointTolerance) action = null;
  }

  function recoverAction(forcedAction, following) {
    const failed = action;
    if (forcedAction) {
      action = null;
      retryIn = settings.repathInterval;
      return;
    }
    if (!failed.recoveryAttempted) {
      if (following) {
        routeDirty = true;
        action.blocked = 0;
      } else {
        beginAction(failed.name, true, failed.destination);
      }
      if (action) {
        const minimumTime = action.name === 'passing' ? action.remaining : settings.blockedTimeout;
        action.remaining = Math.max(failed.remaining, minimumTime);
        action.recoveryAttempted = true;
        return;
      }
    }
    beginAction('observing', false, null, 'Pausing after blocked movement');
    action.recovering = true;
  }

  function checkPlayer(elapsed, check, visible, distance) {
    const config = settings.cautious;
    const inContact = visible && distance <= config.entryRange;
    contactLost = inContact ? 0 : contactLost + elapsed;
    if (!override && contactLost > config.lostContact) {
      changeState('approaching', 'Lost contact during the cautious meeting');
      return;
    }
    const close = inContact && distance <= config.contactRange;
    if (!close) cautiousTime = 0;
    if (close && !checkedPlayer && distance <= cautiousGap + waypointTolerance) {
      checkedPlayer = true;
      if (settings.social.enabled) {
        const name = distance < settings.social.personal ? 'backing-away' :
          cautiousActions[Math.min(cautiousActions.length - 1, Math.floor(random() * cautiousActions.length))];
        beginAction(name, true, null, 'Testing the player cautiously', { probe: true });
      }
    }
    if (action) {
      runSocial(elapsed);
      if (!action && reason === 'Testing the player cautiously') reason = 'Watching the player after the check';
      return;
    }
    if (close && checkedPlayer) {
      cautiousTime += elapsed;
      if (!override && cautiousTime >= config.trustTime * patience()) {
        changeState('trusted', 'The player stayed nearby after the check');
        return;
      }
    }
    if (inContact) {
      updateRoute(check);
      const budget = Math.max(0, Math.min(settings.walkSpeed * multiplier() * elapsed, routeDistance(position, route) - cautiousGap));
      move(route, budget, elapsed, true, false);
      trackPlayer(elapsed);
    }
  }

  function followOffCenter(elapsed, gap, excess, holding, budget) {
    const config = settings.followOffset;
    const drift = settings.drift;
    if (!config.enabled || !directRoute) {
      sideRoute = [];
      sidePause = null;
      return false;
    }
    if (sidestep !== holding) {
      sideRoute = [];
      sidePause = null;
      sidestep = holding;
    }
    const distance = distanceBetween(position, target);
    if (distance <= waypointTolerance) return false;
    const clearance = Math.max(settings.separation, Math.min(gap, distance) - 0.02);
    const clear = point => maze.hasClearSegment(position, point, settings.radius) &&
      keepsSeparation(position, point, target, clearance) &&
      maze.hasClearSegment(point, target, settings.radius);
    if (sideRoute.length && !clear(sideRoute[0].point)) sideRoute = [];
    if (!sideRoute.length) {
      if (holding) sidePause ??= sampleRange(drift.pause, random);
      if (sidePause !== null) {
        sidePause -= elapsed;
        if (sidePause > 0) return false;
        sidePause = null;
      }
      const dx = (target.x - position.x) / distance;
      const dz = (target.z - position.z) / distance;
      const forward = holding ? 0 : Math.min(config.forward, excess);
      const lateral = sampleRange(holding ? drift.distance : config.lateral, random) * (random() < 0.5 ? -1 : 1);
      const point = [1, -1].map(sign => ({
        x: position.x + dx * forward - dz * lateral * sign,
        z: position.z + dz * forward + dx * lateral * sign,
      })).find(clear);
      if (!point) {
        sidePause = holding ? sampleRange(drift.pause, random) : settings.repathInterval;
        return false;
      }
      sideRoute = [{ point }];
    }
    move(sideRoute, holding ? settings.walkSpeed * multiplier() * drift.speedScale * elapsed : budget, elapsed, true, false);
    if (blocked) {
      sideRoute = [];
      sidePause = settings.repathInterval;
      return false;
    }
    return true;
  }

  function tryCopy(elapsed, eligible) {
    copyIn = Math.max(0, copyIn - elapsed);
    if (!eligible) {
      if (action?.name === 'copying') action = null;
      copyQuiet += elapsed;
      if (copyQuiet >= settings.trustedCopy.quiet) copyBurst = false;
      return;
    }
    const patterns = motion.detect(position).patterns;
    const keys = patterns.length ? inputs.recent(settings.social.copyTime) : [];
    const axis = patterns.includes('strafing') && hasReversals(keys, 'strafe', settings.social.reversals) ? 'strafe' :
      patterns.includes('forward/backward') && hasReversals(keys, 'forward', settings.social.reversals) ? 'forward' : null;
    if (!axis) {
      copyQuiet += elapsed;
      if (copyQuiet >= settings.trustedCopy.quiet) copyBurst = false;
      return;
    }
    copyQuiet = 0;
    if (copyBurst) return;
    copyBurst = true;
    if (copyIn > waypointTolerance || (action && !['following', 'leading'].includes(action.name))) return;
    copyIn = settings.trustedCopy.cooldown;
    if (random() >= settings.trustedCopy[axis]) return;
    const copy = approximateJiggle(keys, axis, settings.social.keyboard, random);
    const reply = createSocialAction({ name: 'copying', maze, navigation, position, player: target, copy, settings, random });
    if (!reply) return;
    action = reply;
    previousAction = action.name;
    sideRoute = [];
    sidePause = null;
    sidestep = false;
    reason = 'Copied the player’s movement';
  }

  function runLeading(elapsed, visible) {
    const lead = action;
    const config = settings.leading;
    lead.unseen = visible ? 0 : lead.unseen + elapsed;
    const roundingCorner = !visible && lead.unseen <= config.cornerGrace;
    if (!lead.route.length || (!visible && !roundingCorner) || distanceBetween(position, target) > config.waitGap) {
      lead.waited += elapsed;
      face(target.x - position.x, target.z - position.z, elapsed);
      if (lead.waited >= settings.leading.waitTime) {
        action = null;
        reason = 'Stopped leading and returned to following';
      }
      return;
    }
    lead.waited = 0;
    const inView = visible && -(position.x - target.x) * Math.sin(lead.playerYaw) -
      (position.z - target.z) * Math.cos(lead.playerYaw) >= 1;
    if (inView && lead.lookBacks && lead.lookBackIn <= 0 && lead.lookBackRemaining <= 0) {
      lead.lookBacks--;
      lead.lookBackRemaining = config.lookBackTime;
    }
    if (lead.lookBackRemaining > 0 && visible) {
      lead.lookBackRemaining -= elapsed;
      face(target.x - position.x, target.z - position.z, elapsed);
      if (lead.lookBackRemaining <= 0) lead.lookBackIn = config.lookBackEvery;
      return;
    }
    lead.lookBackRemaining = 0;
    lead.lookBackIn = Math.max(0, lead.lookBackIn - elapsed);
    const activeTime = Math.min(elapsed, lead.remaining);
    move(lead.route, settings.walkSpeed * multiplier() * activeTime, elapsed, true);
    lead.remaining -= activeTime;
    lead.blocked = blocked ? lead.blocked + elapsed : 0;
    if (lead.blocked >= settings.blockedTimeout || (lead.remaining <= waypointTolerance && lead.route.length)) {
      action = null;
      reason = 'The leading route was blocked';
    }
  }

  function mimic(elapsed, check, visible, playerYaw, sprintOnset) {
    if (!target) return;
    if (!idleAnchor) idleAnchor = { ...target };
    else if (distanceBetween(idleAnchor, target) >= settings.idle.tolerance) {
      idleAnchor = { ...target };
      idleTime = 0;
      targetMoved = true;
    } else idleTime += elapsed;
    sprintIn = Math.max(0, sprintIn - elapsed);
    const forcedAction = override?.action;
    if (!action && retryIn > 0) {
      retryIn = Math.max(0, retryIn - elapsed);
      if (retryIn > waypointTolerance) {
        blocked = Boolean(forcedAction);
        return;
      }
    }
    if (check || !action) updateDistanceSource();
    const closing = canAttack() && mimicElapsed >= mimicDuration;
    if (closing && action?.name !== 'following' && !action?.recovering) {
      beginAction('following', false, null, 'Closed the gap before revealing');
    }
    leadIn = Math.max(0, leadIn - elapsed);
    const canCopy = !override && !closing && settings.social.enabled && visible &&
      distanceBetween(position, target) <= settings.social.range;
    if (!override) tryCopy(elapsed, canCopy);
    if ((check || !action) && !action?.recovering && action?.name !== 'following' &&
        forcedAction !== 'following' && forcedAction !== 'observing') {
      const anchor = navigation.cellAt(position, settings.radius);
      const beyondLeash = fromPlayer(anchor) > settings.mimicLeash;
      const routeBeyondLeash = action?.route.some(({ cell, point }) =>
        fromPlayer(cell ?? navigation.cellAt(point)) > settings.mimicLeash);
      if (beyondLeash || routeBeyondLeash) {
        if (forcedAction) {
          action = null;
          retryIn = settings.repathInterval;
          blocked = true;
          return;
        }
        beginAction('following', false, null, 'Returning inside the mimic leash');
      }
    }
    if (!action) {
      beginAction(forcedAction ?? (settings.actions.following.weight > 0 ? 'following' :
        selectAction(settings.actions, previousAction, random)),
        Boolean(forcedAction), null, forcedAction ? `Forced ${forcedAction}` : null, { playerYaw });
      if (!action) {
        blocked = Boolean(forcedAction);
        return;
      }
    }

    if (action.name === 'leading') {
      sprintRemaining = 0;
      runLeading(elapsed, visible);
      return;
    }
    if (action.social) {
      sprintRemaining = 0;
      runSocial(elapsed);
      return;
    }
    const activeTime = Math.min(elapsed, Math.max(0, action.remaining));
    action.remaining -= elapsed;
    if (action.name === 'observing') {
      if (maze.hasClearSegment(position, target)) trackPlayer(activeTime);
      else {
        trackingAim = null;
        face(target.x - position.x, target.z - position.z, activeTime);
      }
      if (action.remaining <= 0) action = null;
      return;
    }

    const following = action.name === 'following';
    const moveSpeed = action.name === 'sprinting' ? settings.sprintSpeed : settings.walkSpeed;
    if (following) updateRoute(check);
    const waypoints = following ? route : action.route;
    let budget = moveSpeed * multiplier() * activeTime;
    let offsetMoved = false;
    const tracking = following && visible;
    if (following) {
      const { stopInside, resumeOutside, slowDistance, minimumSpeedScale } = settings.following;
      const distance = waypoints.length ? routeDistance(position, waypoints) : distanceBetween(position, target);
      const gap = closing ? settings.ambush.distance : action.gap;
      const stopGap = Math.max(settings.separation, gap - stopInside);
      const resumeGap = closing ? gap : gap + resumeOutside;
      action.holdingGap = distance <= (action.holdingGap ? resumeGap : stopGap + waypointTolerance);
      const excess = Math.max(0, distance - stopGap);
      const scale = Math.min(1, minimumSpeedScale + (1 - minimumSpeedScale) * excess / slowDistance);
      budget = action.holdingGap ? 0 : Math.min(budget * scale, excess);
      const canMatchSprint = !override && !closing && tracking && distance > resumeGap && !action.holdingGap;
      if (canMatchSprint && sprintOnset && sprintIn <= waypointTolerance) {
        sprintIn = settings.followSprint.cooldown;
        if (random() < settings.followSprint.chance) sprintRemaining = sampleRange(settings.followSprint.duration, random);
      }
      if (!canMatchSprint) sprintRemaining = 0;
      const sprintTime = Math.min(activeTime, sprintRemaining);
      if (sprintTime > 0) {
        budget = Math.min(excess, multiplier() * (sprintTime * settings.sprintSpeed + (activeTime - sprintTime) * settings.walkSpeed));
        sprintRemaining -= sprintTime;
      }
      const settling = !override && !closing && idleTime >= settings.idle.after && distance <= gap + stopInside;
      if (settling) {
        action.remaining = Math.max(action.remaining, elapsed);
        budget = 0;
      }
      if (!closing && tracking && !settling && sprintTime === 0) {
        offsetMoved = followOffCenter(activeTime, stopGap, excess, action.holdingGap, budget);
      } else {
        sideRoute = [];
        sidePause = null;
        sidestep = false;
      }
      if (!tracking) trackingAim = null;
    }
    if (!offsetMoved) move(waypoints, budget, elapsed, true, !tracking);
    if (blocked) sprintRemaining = 0;
    if (tracking) trackPlayer(activeTime);
    if (following && budget > waypointTolerance && waypoints.length === 0 &&
        distanceBetween(position, target) > settings.separation) blocked = true;

    if (!following && waypoints.length === 0) {
      if (action.name !== 'hesitating') {
        action = null;
        return;
      }
      if (!action.pausing) {
        action.pausing = true;
        action.remaining = sampleRange(settings.actions.hesitating.pause, random);
      }
    } else if (blocked) {
      action.blocked += activeTime;
      if (action.blocked >= settings.blockedTimeout) {
        recoverAction(forcedAction, following);
        return;
      }
    } else {
      action.blocked = 0;
    }
    if (action.remaining <= 0) {
      action = null;
      if (following && !override && !closing && visible && targetMoved &&
          idleTime <= settings.leading.recentMovement && leadIn <= waypointTolerance) {
        leadIn = settings.leading.retry;
        if (random() < settings.leading.chance) {
          beginAction('leading', true, null, 'Moved ahead to lead the player', { playerYaw });
          if (action) leadIn = settings.leading.cooldown;
          else {
            retryIn = 0;
            beginAction('following', false, null, 'No safe lead route; resumed following');
          }
        }
      }
    }
  }

  function mazeDistanceTo(player) {
    if (maze.hasClearSegment(position, player, settings.radius)) return distanceBetween(position, player);
    const start = navigation.cellAt(position);
    const end = navigation.cellAt(player);
    if (!diagnosticPath || !sameCell(diagnosticPath.start, start) || !sameCell(diagnosticPath.end, end)) {
      const distance = start && end ? navigation.search(start).distanceTo(end) : Infinity;
      diagnosticPath = { start, end, distance };
    }
    if (!Number.isFinite(diagnosticPath.distance)) return Infinity;
    return diagnosticPath.distance + distanceBetween(position, navigation.center(start)) +
      distanceBetween(player, navigation.center(end));
  }

  function canHear(point) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) return false;
    const { clearRange, aroundCornerRange } = settings.hearing;
    const distance = distanceBetween(position, point);
    if (distance > Math.max(clearRange, aroundCornerRange)) return false;
    return maze.hasClearSegment(position, point) ? distance <= clearRange :
      distance <= aroundCornerRange && mazeDistanceTo(point) <= aroundCornerRange;
  }

  function hearVoice(point) {
    if (!canHear(point)) return false;
    lastHeard = { x: point.x, z: point.z };
    return true;
  }

  function listenWhileSearching(voice) {
    if (!hearVoice(voice)) return false;
    searchPlan = createSearch({ navigation, maze, position, lastKnown: lastHeard, settings, random });
    route = [];
    searchExhausted = false;
    searchBlocked = 0;
    reason = 'Heard a voice; checking the sound';
    return true;
  }

  function lookTowardVoice(elapsed, voice) {
    voiceAttention = Math.max(0, voiceAttention - elapsed);
    const { attentionTime, yawLimit, turnSpeed } = settings.hearing;
    const heard = hearVoice(voice);
    if (heard) voiceAttention = attentionTime;
    let desired = 0;
    if (voiceAttention > 0) {
      const direction = Math.atan2(lastHeard.x - position.x, lastHeard.z - position.z) - yaw;
      const relative = Math.atan2(Math.sin(direction), Math.cos(direction));
      desired = Math.max(-yawLimit, Math.min(yawLimit, relative)) - gaze.yaw;
    }
    const limit = turnSpeed * elapsed;
    voiceYaw += Math.max(-limit, Math.min(limit, desired - voiceYaw));
    return heard;
  }

  function searchNearby(elapsed) {
    if (!route.length && !searchExhausted) {
      route = searchPlan.nextRoute();
      searchExhausted = route.length === 0;
    }
    move(route, (settings.walkSpeed + (phase ? 0 : huntStep() * settings.hunt.speedBonus)) * multiplier() * elapsed, elapsed, false);
    searchBlocked = blocked ? searchBlocked + elapsed : 0;
    if (searchBlocked >= settings.blockedTimeout) {
      route = [];
      searchBlocked = 0;
      reason = 'Search route blocked; checking another corridor';
    }
  }

  function updateGaze(elapsed, visible, sprinted, deliberate, tracking) {
    gaze.update(elapsed, {
      position, player: target, bodyYaw: yaw, visible, sprinted, deliberate, tracking, trackingBearing,
      canLook(angle) {
        const reach = settings.gaze.glanceClearance;
        return maze.hasClearSegment(position, { x: position.x + Math.sin(angle) * reach, z: position.z + Math.cos(angle) * reach });
      },
      candidates() {
        const anchor = navigation.cellAt(position, settings.radius);
        if (!anchor) return [];
        const { row, column } = anchor;
        return [[0, 2], [0, -2], [2, 0], [-2, 0], [1, 1], [-1, -1], [1, -1], [-1, 1]]
          .map(([dr, dc]) => ({ row: row + dr, column: column + dc }))
          .filter(cell => layout[cell.row]?.[cell.column] === '.')
          .flatMap(cell => navigation.isIntersection(cell) ? [navigation.center(cell), navigation.center(cell)] : [navigation.center(cell)])
          .filter(point => maze.hasClearSegment(position, point));
      },
    });
  }

  function revealIfReady(elapsed, distance, visible, playerYaw) {
    if (!visible || distance > settings.ambush.distance) {
      ambushTime = 0;
      if (visible && distance <= settings.attackDistance && mimicElapsed >= mimicDuration + settings.attackWait) {
        changeState('chasing', 'Revealed after waiting for a close opening');
      }
      return;
    }
    ambush ??= random() < settings.ambush.chance;
    const facing = (position.x - target.x) * -Math.sin(playerYaw) + (position.z - target.z) * -Math.cos(playerYaw);
    if (ambush && facing < -waypointTolerance) {
      changeState('chasing', 'Ambushed the player from outside their view');
      return;
    }
    ambushTime += Math.min(elapsed, mimicElapsed - mimicDuration);
    if (!ambush || ambushTime >= settings.ambush.wait) {
      changeState('chasing', 'Revealed at close range');
    }
  }

  function selectRoundTarget(players, canSee, elapsed) {
    if (phase.lms) return players[0];
    if (state !== 'searching' && (override || (trackedTarget && untilRepath > elapsed))) return trackedTarget ?? players[0];
    const from = navigation.search(navigation.cellAt(position, settings.radius));
    const pathDistance = player => {
      const cell = navigation.cellAt(player);
      return cell ? from.distanceTo(cell) + distanceBetween(navigation.center(cell), player) : Infinity;
    };
    let best;
    let bestDistance = Infinity;
    for (const player of players) {
      if (state === 'searching' && !canSee(player)) continue;
      if (player !== trackedTarget && state !== 'approaching' && !canSee(player)) continue;
      const distance = pathDistance(player);
      if (distance < bestDistance) {
        best = player;
        bestDistance = distance;
      }
    }
    if (state === 'searching') return best;
    if (!trackedTarget || trackedTarget === best || !Number.isFinite(pathDistance(trackedTarget))) return best;
    const rules = progressionSettings.targeting;
    if (state === 'chasing') return best && !canSee(trackedTarget) &&
      lostSight >= rules.chaseLost && distanceBetween(position, best) <= rules.chaseOpportunity ? best : trackedTarget;
    const committed = pathDistance(trackedTarget);
    if (state === 'approaching') return bestDistance + 0.5 < committed ? best : trackedTarget;
    return bestDistance <= committed - rules.improvement && bestDistance <= committed * rules.ratio ? best : trackedTarget;
  }

  function updateEncounter(players, canSee, check) {
    const config = progressionSettings.encounter;
    if (check && target && canSee(target)) {
      const from = navigation.search(navigation.cellAt(target));
      if (players.some(other => {
        const cell = other !== target && navigation.cellAt(other);
        return cell && distanceBetween(target, other) <= config.groupRange &&
          from.distanceTo(cell) <= config.groupRange && maze.hasClearSegment(target, other) && canSee(other);
      })) groupUntil = phase.now + config.groupHold * 1000;
    }
    const window = phase.now < groupUntil ? config.group : config.isolated;
    mimicDuration = (window[0] + (window[1] - window[0]) * encounterRoll) * patience();
  }

  return {
    position,
    get state() { return state; },
    get chaseTarget() { return state === 'chasing' && !caught ? target ?? null : null; },
    get action() {
      if (state === 'cautious') return action?.name ?? null;
      return disguised() ? (override?.action ?? action?.name ?? previousAction) : null;
    },
    get yaw() { return yaw; },
    get movementSpeed() { return speed; },
    get facingYaw() { return Math.atan2(Math.sin(yaw + gaze.yaw + voiceYaw), Math.cos(yaw + gaze.yaw + voiceYaw)); },
    get pitch() { return pitch; },
    get lookPitch() { return pitch + gaze.pitch; },
    get frozen() { return frozen; },
    canHear,
    get caught() { return caught; },
    forceState(next) {
      if (!enemyStates.includes(next)) return;
      huntTime = impatience = 0;
      changeState(next, `Forced ${next}`);
      override = { state: next };
    },
    forceAction(name) {
      if (!Object.hasOwn(settings.actions, name) && !Object.hasOwn(settings.social.actions, name)) return;
      huntTime = impatience = 0;
      changeState('trusted', `Forced ${name}`);
      override = { state: 'trusted', action: name };
    },
    automatic() {
      override = null;
      changeState(state, 'Returned to automatic behavior');
    },
    setFrozen(value) {
      frozen = value;
      speed = 0;
    },
    debugSnapshot(player, playing = true) {
      const waypoints = action?.route && action.name !== 'following' ? action.route :
        sideRoute.length ? sideRoute : route;
      const lineOfSight = maze.hasClearSegment(position, player);
      return {
        path: waypoints.map(({ point }) => ({ ...point })),
        speed: playing && !frozen ? speed : 0,
        straightDistance: distanceBetween(position, player),
        mazeDistance: mazeDistanceTo(player),
        lineOfSight,
        actionTime: action ? Math.max(0, action.remaining) : null,
        disguiseTime: state === 'trusted' ? Math.max(0, mimicDuration - mimicElapsed) : null,
        huntStep: huntStep(),
        impatience,
        searchTime: state === 'searching' ? searchTime : null,
        lostSight: state === 'chasing' || state === 'searching' ? lostSight : null,
        lastKnown: lastKnown && { ...lastKnown },
        lastHeard: lastHeard && { ...lastHeard },
        patterns: motion.detect(position).patterns,
        reason,
        moveHeading,
        lookHeading: this.facingYaw,
        progression: phase && {
          grace: phase.graceRemaining, bloodlust: phase.bloodlust, tier: phase.tier,
          target: target?.username ?? target?.id, strategy: phase.lms ? 'LMS' : phase.now < groupUntil ? 'Group' : 'Isolated',
          catchUp: approachStarted === undefined ? 0 : catchUpBonus((phase.now - approachStarted) / 1000),
          multiplier: phase.multiplier, stepRange: phase.stepRange, stepGain: phase.stepGain,
          bonus: speedPlan?.bonus ?? 0, bonusKind: speedPlan?.kind ?? 'none', lms: phase.secondsInLms,
        },
        glanceReason: gaze.reason,
        blocked,
        frozen,
        override,
      };
    },
    update(elapsed, players, playerYaw = 0, input = null, voice = null, getPlayerControls) {
      const previousPhase = phase;
      phase = getProgression?.();
      if (frozen || caught) return;
      speed = 0;
      blocked = false;
      moveHeading = null;
      trackingBearing = null;
      pitch = 0;
      speedPlan = undefined;
      if (phase) {
        if (previousPhase?.graceRemaining && !phase.graceRemaining) {
          attackReadyAt = phase.now + progressionSettings.encounter.graceRevealDelay * 1000;
        }
        if (phase.lms && (state !== 'chasing' || !previousPhase?.lms)) {
          override = null;
          releaseTarget('Final survivor identified');
          changeState('chasing', 'Last Man Standing');
        }
        if (!phase.lms && phase.now < recoverUntil && !override) return;
        if (state === 'approaching') approachStarted ??= phase.now;
      }
      if (multiplayer && trackedTarget && !players.includes(trackedTarget)) {
        releaseTarget('The target left the maze');
      }
      const canSee = player => maze.hasClearSegment(position, player);
      if (phase) {
        target = selectRoundTarget(players, canSee, elapsed);
      } else if (state === 'searching') {
        target = players.find(canSee);
      } else if (multiplayer && trackedTarget && state !== 'approaching') {
        target = trackedTarget;
      } else {
        target = players.length <= 1 ? players[0] :
          navigation.selectTarget(navigation.cellAt(position), players)?.player;
      }
      if (multiplayer && target && target !== trackedTarget) {
        if (trackedTarget) {
          resetTargetHistory();
          lastKnown = null;
          if (phase) {
            groupUntil = 0;
            lostSight = 0;
            if (disguised() && !override) changeState('cautious', 'A closer player offered a better opening');
          }
          routeDirty = true;
        }
        trackedTarget = target;
      }
      if (target && getPlayerControls) {
        input = getPlayerControls(target);
        playerYaw = input?.yaw ?? 0;
      }
      const visible = Boolean(target && (state === 'searching' || canSee(target)));
      if (state !== 'searching' && target && settings.social.enabled) {
        if (visible && distanceBetween(position, target) <= settings.social.range) {
          observingInput = true;
          motion.record(elapsed, target, playerYaw);
          inputs.record(elapsed, input ?? { forward: 0, strafe: 0 });
        } else if (observingInput) {
          observingInput = false;
          motion = createMotionHistory(settings.social);
          inputs = createInputHistory(settings.social.history);
        }
      }
      if (visible && state !== 'searching') lastKnown = { ...target };
      untilRepath -= elapsed;
      const check = untilRepath <= waypointTolerance;
      if (check) untilRepath = settings.repathInterval;

      const straightDistance = target ? distanceBetween(position, target) : Infinity;
      const spotted = visible && straightDistance <= settings.cautious.entryRange;
      if (!phase && ((state === 'approaching' && !spotted) || (state === 'searching' && !visible))) {
        huntTime = Math.min(huntTime + elapsed, settings.hunt.stepSeconds * settings.hunt.maxSteps);
      }
      if (state === 'searching') {
        searchTime = Math.max(0, searchTime - elapsed);
        if (visible) huntTime = 0;
        if (canAttack() && visible) {
          lastKnown = { ...target };
          changeState('chasing', 'Rediscovered the player');
        } else if (!override && searchTime <= waypointTolerance) {
          changeState('approaching', 'Search expired');
          // Resume pursuit only after the search has ended.
          target = phase ? selectRoundTarget(players, canSee, Infinity) : players[0];
        } else {
          lostSight = visible ? 0 : lostSight + elapsed;
          const heard = listenWhileSearching(voice);
          searchNearby(elapsed);
          return heard;
        }
      } else if (state === 'approaching' && spotted) {
        const step = huntStep();
        huntTime = 0;
        if (!override) {
          impatience = step;
          if (canAttack() && (phase ? phase.tier === 3 : step > 0 && step === settings.hunt.maxSteps)) {
            changeState('chasing', 'Too impatient to disguise');
          }
          else changeState('cautious', 'Spotted a player and approached cautiously');
        }
      } else if (state === 'trusted') {
        if (phase) updateEncounter(players, canSee, check);
        if (!phase?.graceRemaining) mimicElapsed += elapsed;
        if (canAttack() && (!phase || phase.now >= attackReadyAt) && mimicElapsed >= mimicDuration) {
          revealIfReady(elapsed, straightDistance, visible, playerYaw);
        }
      } else if (state === 'chasing') {
        const previousLost = lostSight;
        lostSight = visible ? 0 : lostSight + elapsed;
        const delay = phase?.aggression.escapeDelay ?? settings.search.lostSightDelay;
        if (!phase?.lms && canAttack() && !visible && target && lostSight + waypointTolerance >= delay &&
            (check || previousLost < delay)) {
          const distance = mazeDistanceTo(target);
          if ((Number.isFinite(distance) && distance >= settings.search.escapeDistance) ||
              (phase && lostSight >= delay * 2)) {
            changeState('searching', 'Lost sight of the player at escape distance');
            const heard = listenWhileSearching(voice);
            searchNearby(0);
            return heard;
          }
        }
      }

      if (phase?.tier === 3 && disguised() && canAttack() && spotted) {
        changeState('chasing', 'Bloodlust overcame the disguise');
      } else if (phase && state === 'cautious' && canAttack() && spotted &&
          phase.now >= attackReadyAt && (phase.now - Math.max(cautiousSince ?? phase.now, attackReadyAt)) / 1000 >=
          progressionSettings.encounter.cautiousFallback * patience()) {
        updateEncounter(players, canSee, check);
        if (phase.now >= groupUntil) changeState('chasing', 'The isolated player would not approach');
      }
      const previous = action?.name;
      const sprinted = Boolean(input?.sprinted);
      const sprintOnset = sprinted && !wasSprinting;
      wasSprinting = sprinted;
      if (state === 'cautious') checkPlayer(elapsed, check, visible, straightDistance);
      if (state === 'trusted') mimic(elapsed, check, visible, playerYaw, sprintOnset);
      if (disguised()) {
        const name = action?.name ?? previous;
        const deliberate = ['spinning', 'nodding', 'head-shaking', 'staring', 'leading'].includes(name);
        updateGaze(elapsed, visible, sprinted, deliberate,
          name === 'following' || name === 'observing' || state === 'cautious');
        return lookTowardVoice(elapsed, voice);
      }
      updateRoute(check);
      const remaining = routeDistance(position, route);
      let budget;
      if (state === 'approaching') {
        const base = approachSpeed(remaining, settings);
        speedPlan = aggressiveSpeed(base, phase, state, (phase?.now - approachStarted) / 1000);
        budget = (speedPlan.speed + (phase ? 0 : huntStep() * settings.hunt.speedBonus)) * elapsed;
      } else {
        speedPlan = aggressiveSpeed(settings.chaseSpeed, phase, state, 0);
        budget = speedPlan.speed * elapsed;
        if (straightDistance <= settings.chaseStopDistance + budget && visible) {
          budget = Math.min(budget, straightDistance - settings.chaseStopDistance);
        }
      }
      move(route, budget, elapsed, false);
      if (state === 'chasing' && canAttack() && withinCapture()) {
        if (onCapture) {
          const capturedPlayer = target;
          const pose = { x: position.x, z: position.z, yaw: this.facingYaw, pitch: this.lookPitch };
          if (phase) recoverUntil = phase.now + progressionSettings.encounter.recovery * 1000;
          releaseTarget('Caught the player and resumed approaching');
          onCapture(capturedPlayer, pose);
          return;
        }
        caught = true;
        reason = 'Caught the player';
      }
      if (target && budget > waypointTolerance && route.length === 0 &&
          straightDistance > settings.chaseStopDistance) blocked ||= speed === 0;
      if (blocked && check && route.length > 0) routeDirty = true;
    },
  };
}
