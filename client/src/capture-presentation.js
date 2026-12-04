import { MathUtils, Vector3 } from 'three';
import { dimensions } from '../../shared/maze/maze.js';

const frontAngle = Math.PI / 4;
const rearAngle = 2 * Math.PI / 3;
const rearGloveAngle = 3 * Math.PI / 4;
const coincidentDistance = 0.02;
const worldLungeStart = 0.61;
const worldLungeEnd = 0.43;
const worldLungeClearance = 0.17;
const compactScale = 0.32;
// The far pose stays inside the player's clear space. The near pose leaves 12 cm before the visor.
const compactLungeStart = 0.196;
const compactLungeEnd = 0.185;
const visorHeight = 1.551;
const windupMs = 420;
const windupReadOffsetMs = 357;
const fistRaiseMs = windupMs * 0.36;
const fistCockOffsetMs = windupMs * 0.22;
const shoulderLeadMs = windupMs * 0.08;
const torsoPullback = 0.14;
const torsoOvershoot = 0.02;
const strikeMs = 130;
const strikeReadOffsetMs = 102;

function shortestTurn(from, to) {
  const difference = to - from;
  const turn = Math.atan2(Math.sin(difference), Math.cos(difference));
  return Math.abs(Math.abs(turn) - Math.PI) < 1e-9 ? Math.PI : turn;
}

function ease(progress) {
  return MathUtils.smoothstep(progress, 0, 1);
}

export function createPortraitCapturePresentation(overlay, portrait) {
  return {
    durationMs: 500,
    render() {
      if (!portrait.isConnected) {
        overlay.append(portrait);
        overlay.style.opacity = '1';
        overlay.hidden = false;
      }
      return true;
    },
    dispose() {
      portrait.remove();
    },
  };
}

function capturePlan(maze, snapshot, lastLiveView) {
  if (!snapshot) return undefined;
  const { playerX, playerZ, playerYaw, playerPitch, mimicX, mimicZ, mimicYaw, mimicPitch } = snapshot;
  const useLiveView = Number.isFinite(lastLiveView?.yaw) && Number.isFinite(lastLiveView?.pitch);
  const openingYaw = useLiveView ? lastLiveView.yaw : playerYaw;
  const openingPitch = useLiveView ? lastLiveView.pitch : playerPitch;
  if (![playerX, playerZ, openingYaw, openingPitch, mimicX, mimicZ, mimicYaw, mimicPitch].every(Number.isFinite)) return undefined;
  if (!maze.canOccupy(playerX, playerZ, dimensions.playerRadius) || !maze.canOccupy(mimicX, mimicZ, 0.001)) return undefined;

  const dx = mimicX - playerX;
  const dz = mimicZ - playerZ;
  const distance = Math.hypot(dx, dz);
  const targetYaw = distance >= coincidentDistance ? Math.atan2(-dx, -dz) : openingYaw;
  const turn = shortestTurn(openingYaw, targetYaw);
  const angle = Math.abs(turn);
  const impact = { x: playerX - Math.sin(targetYaw) * worldLungeEnd, z: playerZ - Math.cos(targetYaw) * worldLungeEnd };
  const compact = distance < worldLungeStart || !maze.hasClearSegment({ x: mimicX, z: mimicZ }, impact, worldLungeClearance);
  const side = angle > frontAngle && angle < rearAngle;
  const rear = angle >= rearAngle;
  const turnMs = rear ? MathUtils.mapLinear(angle, rearAngle, Math.PI, 150, 220)
    : side ? MathUtils.mapLinear(angle, frontAngle, rearAngle, 105, 150) : 0;
  const lungeMs = turnMs ? MathUtils.mapLinear(angle, frontAngle, Math.PI, 160, 180) : 180;
  const grabSide = turn < 0 ? 1 : -1;
  const grabStrength = MathUtils.smoothstep(angle, rearAngle, rearGloveAngle);
  return { playerX, playerZ, openingYaw, openingPitch, mimicYaw, mimicPitch, distance, targetYaw, turn, turnMs, lungeMs, compact, grabSide, grabStrength };
}

export function createCapturePresentation(view, maze, snapshot, lastLiveView) {
  const plan = capturePlan(maze, snapshot, lastLiveView);
  if (!plan || view.contextAvailable?.() === false) return undefined;
  const { playerX, playerZ, openingYaw, openingPitch, mimicYaw, mimicPitch, distance, targetYaw, turn, turnMs, lungeMs, compact, grabSide, grabStrength } = plan;
  const actor = view.addSuit({ capture: true });
  const focus = new Vector3();
  const windupStartMs = turnMs + lungeMs;
  const windupReadMs = windupStartMs + windupReadOffsetMs;
  const strikeStartMs = windupStartMs + windupMs;
  const strikeReadMs = strikeStartMs + strikeReadOffsetMs;
  const durationMs = strikeStartMs + strikeMs;
  const startDistance = compact ? compactLungeStart : distance;
  const endDistance = compact ? compactLungeEnd : worldLungeEnd;
  const mimicTurn = shortestTurn(mimicYaw, targetYaw);
  const strikeSide = -grabSide;
  const rightX = Math.cos(targetYaw);
  const rightZ = -Math.sin(targetYaw);
  actor.visor.geometry.computeBoundingBox();
  let disposed = false;

  return {
    windupStartMs,
    windupReadMs,
    strikeStartMs,
    strikeReadMs,
    durationMs,
    contextAvailable() {
      return !disposed && view.contextAvailable?.() !== false;
    },
    render(elapsedMs) {
      if (disposed || !Number.isFinite(elapsedMs)) return false;
      const elapsed = MathUtils.clamp(elapsedMs, 0, durationMs);
      const turnProgress = MathUtils.clamp(elapsed / (turnMs || lungeMs * 0.56), 0, 1);
      const turnEase = ease(turnProgress);
      const lunge = MathUtils.clamp((elapsed - turnMs) / lungeMs, 0, 1);
      const closing = MathUtils.lerp(lunge, 1, MathUtils.smoothstep(lunge, 0.8, 1));
      const depth = MathUtils.lerp(startDistance, endDistance, closing ** 2.6);
      const aim = ease(elapsed / (turnMs + lungeMs * 0.43));
      const roll = turnMs ? -Math.sign(turn) * MathUtils.degToRad(MathUtils.lerp(4, 7, grabStrength)) *
        Math.sin(Math.PI * 0.92 * turnProgress) * (1 - closing) : 0;
      const windupTime = elapsed - windupStartMs;
      const windupEase = ease(windupTime / windupMs);
      const strikeTime = elapsed - strikeStartMs;
      const raise = ease(windupTime / fistRaiseMs);
      const cock = ease((windupTime - fistCockOffsetMs) / (windupMs - fistCockOffsetMs));
      const strikeProgress = MathUtils.clamp(strikeTime / strikeMs, 0, 1);
      const hand = MathUtils.clamp((strikeProgress - 0.12) / 0.88, 0, 1);
      const sweep = hand ** 1.65;
      const drive = hand ** 2.7;
      const shoulderDrive = MathUtils.smoothstep(strikeProgress, 0, 0.74);
      const torsoDrive = 0.82 * shoulderDrive + 0.18 * drive;
      const elbowRelease = MathUtils.smoothstep(strikeProgress, 0.08, 0.81);
      const loadProgress = MathUtils.clamp((windupTime + shoulderLeadMs) / (windupMs + shoulderLeadMs), 0, 1);
      const shoulderLoad = ease(loadProgress);
      const shoulderShift = -strikeSide * (compact ? 0.014 : 0.026) * shoulderLoad * (1 - 0.22 * torsoDrive);
      const torsoDepth = -torsoPullback * windupEase + (torsoPullback + torsoOvershoot) * torsoDrive;
      const torso = shoulderLoad > 0 ? {
        depth: torsoDepth,
        depthLimit: torsoDepth < 0 ? -torsoPullback : torsoOvershoot,
        pitch: -0.24 * shoulderLoad + 0.31 * torsoDrive,
        yaw: strikeSide * (0.36 * shoulderLoad - 0.50 * torsoDrive),
        roll: strikeSide * (0.09 * shoulderLoad - 0.13 * torsoDrive),
        side: windupTime > 0 ? strikeSide : undefined,
      } : undefined;
      const impact = elapsed === durationMs ? 1 : 0;
      const shoulderFraming = 0.06 * shoulderLoad * (1 - 0.65 * torsoDrive);

      actor.setPose({
        x: playerX - Math.sin(targetYaw) * depth + rightX * shoulderShift,
        y: compact ? dimensions.eyeHeight - visorHeight * compactScale : 0,
        z: playerZ - Math.cos(targetYaw) * depth + rightZ * shoulderShift,
        yaw: compact ? targetYaw : mimicYaw + mimicTurn * aim,
        pitch: (compact ? 0.025 * closing : MathUtils.lerp(mimicPitch, 0.12, aim)) + 0.028 * shoulderLoad + 0.032 * torsoDrive,
        scale: compact ? compactScale : 1,
        helmetOnly: compact,
        torso,
      });
      actor.visor.geometry.boundingBox.getCenter(focus);
      actor.visor.localToWorld(focus);
      const baseYaw = openingYaw + turn * turnEase;
      const focusYaw = Math.atan2(playerX - focus.x, playerZ - focus.z);
      const followYaw = 0.65 * ease(windupTime / 120) * shortestTurn(baseYaw, focusYaw);
      const centerPitch = Math.atan2(focus.y - dimensions.eyeHeight, Math.hypot(focus.x - playerX, focus.z - playerZ));
      const grab = grabStrength * ease(elapsed / 43) * (1 - ease((elapsed - 48) / 66));
      actor.setGrab(grabSide, grab);

      return view.render({
        x: playerX,
        z: playerZ,
        yaw: baseYaw + followYaw + strikeSide * 0.037 * impact,
        pitch: MathUtils.lerp(openingPitch, centerPitch, turnEase) - shoulderFraming - 0.052 * impact,
        roll: roll - strikeSide * 0.066 * impact,
        visor: actor.visor,
        focus,
        framing: ease(closing),
        zoomOut: windupEase * (0.28 - 0.23 * torsoDrive),
        strike: windupTime > 0 ? { side: strikeSide, raise, cock, elbowRelease, sweep, drive } : undefined,
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      actor.dispose();
    },
  };
}
