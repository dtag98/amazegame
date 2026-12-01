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

function shortestTurn(from, to) {
  const difference = to - from;
  const turn = Math.atan2(Math.sin(difference), Math.cos(difference));
  return Math.abs(Math.abs(turn) - Math.PI) < 1e-9 ? Math.PI : turn;
}

function ease(progress) {
  return MathUtils.smoothstep(progress, 0, 1);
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
  const durationMs = turnMs + lungeMs;
  const startDistance = compact ? compactLungeStart : distance;
  const endDistance = compact ? compactLungeEnd : worldLungeEnd;
  const mimicTurn = shortestTurn(mimicYaw, targetYaw);
  actor.visor.geometry.computeBoundingBox();
  let disposed = false;

  return {
    durationMs,
    render(elapsedMs) {
      if (disposed || !Number.isFinite(elapsedMs)) return false;
      const elapsed = MathUtils.clamp(elapsedMs, 0, durationMs);
      const turnProgress = MathUtils.clamp(elapsed / (turnMs || lungeMs * 0.56), 0, 1);
      const lunge = MathUtils.clamp((elapsed - turnMs) / lungeMs, 0, 1);
      const depth = MathUtils.lerp(startDistance, endDistance, lunge ** 2.6);
      const aim = ease(elapsed / (turnMs + lungeMs * 0.43));
      const roll = turnMs ? -Math.sign(turn) * MathUtils.degToRad(MathUtils.lerp(4, 7, grabStrength)) *
        Math.sin(Math.PI * 0.92 * turnProgress) * (1 - lunge) : 0;

      actor.setPose({
        x: playerX - Math.sin(targetYaw) * depth,
        y: compact ? dimensions.eyeHeight - visorHeight * compactScale : 0,
        z: playerZ - Math.cos(targetYaw) * depth,
        yaw: compact ? targetYaw : mimicYaw + mimicTurn * aim,
        pitch: compact ? 0.025 * lunge : MathUtils.lerp(mimicPitch, 0.12, aim),
        scale: compact ? compactScale : 1,
        helmetOnly: compact,
      });
      actor.visor.geometry.boundingBox.getCenter(focus);
      actor.visor.localToWorld(focus);
      const centerPitch = Math.atan2(focus.y - dimensions.eyeHeight, Math.hypot(focus.x - playerX, focus.z - playerZ));
      const grab = grabStrength * ease(elapsed / 43) * (1 - ease((elapsed - 48) / 66));
      actor.setGrab(grabSide, grab);

      return view.render({
        x: playerX,
        z: playerZ,
        yaw: openingYaw + turn * ease(turnProgress),
        pitch: MathUtils.lerp(openingPitch, centerPitch, ease(turnProgress)),
        roll,
        visor: actor.visor,
        focus,
        framing: ease(lunge),
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      actor.dispose();
    },
  };
}
