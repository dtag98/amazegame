import * as THREE from 'three';

const WALL_WIDTH = 4096;
const WALL_STRIP_COUNT = 4;
const WALL_STRIP_HEIGHT = 256;
const WALL_PADDING = 8;
const WALL_PAINT_HEIGHT = WALL_STRIP_HEIGHT - 2 * WALL_PADDING;
const WALL_HEIGHT = WALL_STRIP_COUNT * WALL_STRIP_HEIGHT;
const WALL_WORLD_LENGTH = 52;
const PLASTER_END = WALL_PAINT_HEIGHT * 0.75;

function seededRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

function plasterNoise(random, stepX, stepY) {
  const columns = Math.ceil(WALL_WIDTH / stepX) + 1;
  const rows = Math.ceil(PLASTER_END / stepY) + 1;
  const field = Float32Array.from({ length: columns * rows }, random);
  const smooth = (value) => value * value * (3 - 2 * value);

  return (x, y) => {
    const ix = x / stepX;
    const iy = y / stepY;
    const column = Math.floor(ix);
    const row = Math.floor(iy);
    const offset = row * columns + column;
    const tx = smooth(ix - column);
    const ty = smooth(iy - row);
    const north = field[offset] + tx * (field[offset + 1] - field[offset]);
    const south = field[offset + columns] + tx * (field[offset + columns + 1] - field[offset + columns]);
    return north + ty * (south - north);
  };
}

function paintPlasterBase(context, random) {
  const clouds = plasterNoise(random, 138, 48);
  const mottling = plasterNoise(random, 26, 20);
  const grit = plasterNoise(random, 5, 4);
  const image = context.createImageData(WALL_WIDTH, PLASTER_END);
  const pixels = image.data;
  const dampHeights = Float32Array.from({ length: WALL_WIDTH },
    (_, x) => 10 + 46 * clouds(x, PLASTER_END - 1));

  for (let y = 0; y < PLASTER_END; y++) {
    for (let x = 0; x < WALL_WIDTH; x++) {
      const broad = clouds(x, y);
      const local = mottling(x, y);
      const grain = grit(x, y);
      const damp = Math.max(0, 1 - (PLASTER_END - y) / dampHeights[x]) * (0.42 + grain * 0.58);
      const value = broad * 29 + local * 18 + grain * 13 + random() * 15 - 38;
      const index = (y * WALL_WIDTH + x) * 4;
      pixels[index] = 110 + value - damp * 31;
      pixels[index + 1] = 113 + value - damp * 28;
      pixels[index + 2] = 100 + value - damp * 25;
      pixels[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
}

function paintPlasterChips(context, random) {
  for (let chip = 0; chip < 375; chip++) {
    const large = random() < 0.14;
    const radiusX = large ? 6 + 19 * random() : 1 + 4 * random();
    const radiusY = radiusX * (0.26 + 0.51 * random());
    const x = random() * WALL_WIDTH;
    const y = PLASTER_END * (1 - random() ** 1.4);

    context.beginPath();
    for (let i = 0; i < 9; i++) {
      const angle = i * (2 * Math.PI / 9);
      const jagged = 0.46 + random() * 0.64;
      const nextX = x + Math.cos(angle) * radiusX * jagged;
      const nextY = y + Math.sin(angle) * radiusY * jagged;
      if (i === 0) context.moveTo(nextX, nextY);
      else context.lineTo(nextX, nextY);
    }
    context.closePath();
    context.fillStyle = large
      ? (random() < 0.62 ? 'rgba(56, 54, 43, 0.31)' : 'rgba(157, 155, 133, 0.29)')
      : (random() < 0.55 ? 'rgba(48, 48, 37, 0.32)' : 'rgba(166, 161, 143, 0.38)');
    context.fill();
  }
}

function paintPlasterStreaks(context, random) {
  for (let stain = 0; stain < 51; stain++) {
    const x = random() * WALL_WIDTH;
    const rise = 10 + 73 * random() ** 2;
    const halfWidth = 1 + 11 * random() ** 2;
    const top = PLASTER_END - rise;
    const fade = context.createLinearGradient(0, top, 0, PLASTER_END);
    fade.addColorStop(0, 'rgba(49, 54, 34, 0)');
    fade.addColorStop(0.42, 'rgba(56, 62, 40, 0.15)');
    fade.addColorStop(1, 'rgba(42, 47, 31, 0.43)');

    context.beginPath();
    context.moveTo(x + (random() - 0.5) * halfWidth, top);
    context.lineTo(x - halfWidth * 0.35, top + rise * 0.38);
    context.lineTo(x - halfWidth * 0.5, top + rise * 0.71);
    context.lineTo(x - halfWidth, PLASTER_END);
    context.lineTo(x + halfWidth, PLASTER_END);
    context.lineTo(x + halfWidth * 0.32, top + rise * 0.68);
    context.lineTo(x + halfWidth * 0.55, top + rise * 0.48);
    context.closePath();
    context.fillStyle = fade;
    context.fill();
  }
}

function fracturePoints(random, origin, heading, length, segments) {
  const points = [origin];
  const step = length / segments;
  let [x, y] = origin;
  for (let i = 0; i < segments; i++) {
    const direction = heading + (random() - 0.5) * 1.65;
    const distance = step * (0.6 + 0.8 * random());
    x += Math.cos(direction) * distance;
    y += Math.sin(direction) * distance;
    points.push([x, y]);
  }
  return points;
}

function strokeFracture(context, points, width, color) {
  context.beginPath();
  context.moveTo(...points[0]);
  for (const point of points.slice(1)) context.lineTo(...point);
  context.lineWidth = width;
  context.strokeStyle = color;
  context.stroke();
}

function paintPlasterCracks(context, random) {
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (let crack = 0; crack < 43; crack++) {
    const origin = [random() * WALL_WIDTH, 6 + random() * (PLASTER_END - 12)];
    const heading = random() * 2 * Math.PI;
    const length = 10 + 56 * random() ** 1.7;
    const main = fracturePoints(random, origin, heading, length, 5 + Math.floor(length / 7));
    strokeFracture(context, main, 0.65 + random() * 0.72, 'rgba(40, 42, 32, 0.53)');
    if (random() < 0.68) {
      const junction = main[2 + Math.floor(random() * (main.length - 3))];
      const direction = heading + (random() < 0.5 ? -1 : 1) * (0.65 + 0.8 * random());
      const branch = fracturePoints(random, junction, direction, length * (0.22 + 0.42 * random()), 4);
      strokeFracture(context, branch, 0.64, 'rgba(44, 45, 35, 0.43)');
    }
  }
}

function paintPanelKnot(context, random, x, top, width, height) {
  if (random() >= 0.22) return;

  const centerX = x + width * (0.28 + random() * 0.44);
  const centerY = top + height * (0.22 + random() * 0.48);
  const angle = (random() - 0.5) * 0.42;
  context.beginPath();
  context.ellipse(centerX, centerY, 1.1, 2.8, angle, 0, 2 * Math.PI);
  context.fillStyle = 'rgba(20, 13, 9, 0.68)';
  context.fill();
  context.beginPath();
  context.ellipse(centerX, centerY, 2.1, 5.2, angle, 0.1, 5.7);
  context.lineWidth = 0.65;
  context.strokeStyle = 'rgba(26, 17, 13, 0.50)';
  context.stroke();
}

function paintWainscot(context, random) {
  const capHeight = 6;
  const baseHeight = 6;
  const boardTop = PLASTER_END + capHeight;
  const boardBottom = WALL_PAINT_HEIGHT - baseHeight;
  const boardHeight = boardBottom - boardTop;

  context.fillStyle = '#211811';
  context.fillRect(0, PLASTER_END, WALL_WIDTH, WALL_PAINT_HEIGHT - PLASTER_END);
  for (let x = 0; x < WALL_WIDTH;) {
    const width = 13 + Math.floor(random() * 9);
    const tone = 33 + Math.floor(random() * 17);
    context.fillStyle = `rgb(${tone + 12}, ${tone + 1}, ${tone - 9})`;
    context.fillRect(x + 1, boardTop, width - 1, boardHeight);

    const darkGrain = new Path2D();
    const lightGrain = new Path2D();
    for (let grain = 0; grain < 14; grain++) {
      const startX = x + 2 + random() * (width - 3);
      const startY = boardTop + random() * boardHeight * 0.72;
      const endY = Math.min(boardBottom, startY + 5 + random() * boardHeight * 0.82);
      const controlX = startX + (random() - 0.5) * 3;
      const path = random() < 0.68 ? darkGrain : lightGrain;
      path.moveTo(startX, startY);
      path.quadraticCurveTo(controlX, (startY + endY) / 2, startX, endY);
    }
    context.lineWidth = 0.68;
    context.strokeStyle = 'rgba(22, 15, 10, 0.43)';
    context.stroke(darkGrain);
    context.strokeStyle = 'rgba(122, 99, 74, 0.30)';
    context.stroke(lightGrain);
    if (random() < 0.48) {
      context.fillStyle = 'rgba(125, 106, 84, 0.28)';
      context.fillRect(x + width * 0.32, boardTop + random() * 24, 0.9, 8 + random() * 8);
    }
    paintPanelKnot(context, seededRandom(0x17fc15de ^ Math.imul(x + 1, width * 947)), x,
      boardTop, width, boardHeight);
    x += width;
  }

  const baseGrime = context.createLinearGradient(0, boardBottom - 16, 0, boardBottom);
  baseGrime.addColorStop(0, 'rgba(40, 33, 22, 0)');
  baseGrime.addColorStop(1, 'rgba(24, 17, 12, 0.58)');
  context.fillStyle = baseGrime;
  context.fillRect(0, boardBottom - 16, WALL_WIDTH, 16);
  context.fillStyle = '#392f26';
  context.fillRect(0, PLASTER_END, WALL_WIDTH, 4);
  context.fillStyle = '#2b211a';
  context.fillRect(0, PLASTER_END + 4, WALL_WIDTH, 2);
  context.fillStyle = '#2a1f17';
  context.fillRect(0, boardBottom, WALL_WIDTH, 4);
  context.fillStyle = '#18110d';
  context.fillRect(0, boardBottom + 4, WALL_WIDTH, 2);

  for (let mark = 0; mark < 320; mark++) {
    const x = random() * WALL_WIDTH;
    const y = random() < 0.66 ? PLASTER_END + random() * 3 : boardBottom + random() * 4;
    context.fillStyle = random() < 0.42 ? 'rgba(124, 102, 77, 0.32)' : 'rgba(25, 18, 13, 0.39)';
    context.fillRect(x, y, 1 + 17 * random() ** 2, 0.6 + random() * 0.7);
  }
}

function paintBaseboardGap(context, random, center, width) {
  const left = center - width * 0.5;
  const edge = Array.from({ length: 8 }, (_, index) => [
    left + width * index / 7,
    WALL_PAINT_HEIGHT - (index === 0 || index === 7 ? 2 : 6 + random() * 7),
  ]);
  const opening = new Path2D();
  opening.moveTo(...edge[0]);
  for (const point of edge.slice(1)) opening.lineTo(...point);
  opening.lineTo(left + width - 2, WALL_PAINT_HEIGHT);
  opening.lineTo(left + 1, WALL_PAINT_HEIGHT);
  opening.closePath();

  const oldPlaster = random() < 0.55;
  const backing = context.createLinearGradient(0, WALL_PAINT_HEIGHT - 13, 0, WALL_PAINT_HEIGHT);
  backing.addColorStop(0, '#211b15');
  backing.addColorStop(0.48, oldPlaster ? '#605746' : '#634b34');
  backing.addColorStop(1, oldPlaster ? '#41392e' : '#3b2c23');
  context.fillStyle = backing;
  context.fill(opening);

  context.save();
  context.clip(opening);
  for (let fleck = 0; fleck < width * 1.6; fleck++) {
    const x = left + random() * width;
    const y = WALL_PAINT_HEIGHT - 12 * random();
    context.fillStyle = random() < 0.58 ? 'rgba(32, 26, 18, 0.55)' : 'rgba(151, 138, 107, 0.38)';
    context.fillRect(x, y, 0.4 + random() * (oldPlaster ? 1.5 : 4), 0.5 + random() * 1.3);
  }
  context.restore();

  strokeFracture(context, edge, 1.2, 'rgba(22, 15, 10, 0.89)');
  strokeFracture(context, edge.map(([x, y]) => [x, y - 0.9]), 1.05, 'rgba(153, 124, 88, 0.68)');
}

function paintClusterScrapes(context, random, center, width, rise, baseTop) {
  const gougeWidth = width * (0.61 + random() * 0.47);
  const gougeLeft = center - gougeWidth * (0.37 + random() * 0.25);
  const gougeY = baseTop + 2 + random() * 2;
  const gouge = Array.from({ length: 7 }, (_, index) => [
    gougeLeft + gougeWidth * index / 6,
    gougeY + (random() - 0.5) * 1.7,
  ]);
  strokeFracture(context, gouge, 1.7, 'rgba(16, 11, 8, 0.94)');
  strokeFracture(context, gouge.slice(1, -1).map(([x, y]) => [x, y - 0.85]),
    1.1, 'rgba(139, 110, 79, 0.72)');

  for (let scrape = 0; scrape < 3; scrape++) {
    const origin = [center + width * (random() * 0.2 - 0.45), baseTop - rise * (0.16 + random() * 0.7)];
    const points = fracturePoints(random, origin, -0.28 + random() * 0.34,
      width * (0.21 + random() * 0.54), 7);
    const thickness = 1.05 + random() * 0.85;
    strokeFracture(context, points, thickness, 'rgba(24, 16, 11, 0.68)');
    strokeFracture(context, points.map(([x, y]) => [x, y - 0.7]),
      thickness * 0.57, 'rgba(152, 123, 93, 0.58)');
  }
}

function paintWoodworkDecay(context, random, cornerDistances) {
  const candidates = [...new Set(cornerDistances)]
    .filter((distance) => distance > 0.25 && distance < WALL_WORLD_LENGTH - 0.25)
    .map((distance) => ({ distance, order: random() }));
  candidates.sort((a, b) => a.order - b.order);

  const inspectionCorner = candidates.find(({ distance }) => Math.abs(distance - 3) < 0.24);
  const clusters = inspectionCorner ? [inspectionCorner.distance] : [];
  const addCluster = (distance) => {
    if (clusters.every((existing) => Math.abs(distance - existing) > 3.4)) {
      clusters.push(distance);
    }
  };
  for (const { distance } of candidates) {
    if (clusters.length >= 6) break;
    addCluster(distance);
  }
  for (let attempt = 0; attempt < 16 && clusters.length < 11; attempt++) {
    addCluster(1 + random() * (WALL_WORLD_LENGTH - 2));
  }

  const boardTop = PLASTER_END + 6;
  const baseTop = WALL_PAINT_HEIGHT - 6;
  context.save();
  context.beginPath();
  context.rect(0, boardTop, WALL_WIDTH, WALL_PAINT_HEIGHT - boardTop);
  context.clip();

  for (const [index, distance] of clusters.entries()) {
    const center = distance * WALL_WIDTH / WALL_WORLD_LENGTH;
    const width = 32 + random() * 71;
    const rise = 13 + random() * 17;
    const grime = context.createLinearGradient(0, WALL_PAINT_HEIGHT - rise, 0, WALL_PAINT_HEIGHT);
    grime.addColorStop(0, 'rgba(25, 29, 20, 0)');
    grime.addColorStop(0.55, 'rgba(29, 27, 18, 0.43)');
    grime.addColorStop(1, 'rgba(18, 15, 10, 0.76)');
    context.beginPath();
    context.moveTo(center - width * 0.63, WALL_PAINT_HEIGHT);
    for (let lobe = 0; lobe <= 8; lobe++) {
      const fade = Math.sin(lobe * Math.PI / 8);
      context.lineTo(center + width * (lobe / 8 - 0.5), baseTop - fade * rise * (0.32 + random() * 0.64));
    }
    context.lineTo(center + width * 0.57, WALL_PAINT_HEIGHT);
    context.closePath();
    context.fillStyle = grime;
    context.fill();

    for (let chip = 0; chip < 20; chip++) {
      const x = center + (random() - 0.5) * width;
      const nearFloor = random() < 0.72;
      const y = nearFloor ? baseTop + random() * 5 : baseTop - random() * rise;
      const chipWidth = nearFloor ? 1 + random() * 13 : 1 + random() * 5;
      const chipHeight = nearFloor ? 0.9 + random() * 2.7 : 1 + random() * 8;
      const peel = new Path2D();
      peel.moveTo(x, y);
      peel.lineTo(x + chipWidth * 0.77, y - chipHeight * 0.32);
      peel.lineTo(x + chipWidth, y + chipHeight * 0.15);
      peel.lineTo(x + chipWidth * 0.43, y + chipHeight);
      peel.lineTo(x + chipWidth * 0.15, y + chipHeight * 0.62);
      peel.closePath();
      context.fillStyle = random() < 0.56 ? 'rgba(143, 115, 84, 0.62)' : 'rgba(22, 15, 11, 0.70)';
      context.fill(peel);
    }

    for (let split = 0; split < 4; split++) {
      const x = center + (random() - 0.5) * width * 0.8;
      const horizontal = split < 2;
      const origin = [x, horizontal ? baseTop + 2 + random() * 3 : baseTop + 1];
      const heading = horizontal ? (split === 0 ? 0 : Math.PI) : -Math.PI / 2;
      const length = horizontal ? 9 + random() * 17 : 7 + random() * 19;
      const points = fracturePoints(random, origin, heading, length, 7);
      strokeFracture(context, points, 0.9 + random() * 0.65, 'rgba(25, 19, 13, 0.73)');
      strokeFracture(context, points.map(([x, y]) => [x, y + 0.8]), 0.6, 'rgba(150, 120, 82, 0.38)');
    }

    const scrapeRandom = seededRandom(0x4f14aa31 ^ Math.round(center * 4096) ^ Math.round(width * 1024));
    paintClusterScrapes(context, scrapeRandom, center, width, rise, baseTop);

    if (index === 0 || random() < 0.55) {
      paintBaseboardGap(context, random, center + (random() - 0.5) * 7, 17 + random() * 24);
    }
  }
  context.restore();
}

export function wallTextureUV(distance, heightFraction, strip) {
  const y = strip * WALL_STRIP_HEIGHT + WALL_PADDING + (1 - heightFraction) * WALL_PAINT_HEIGHT;
  return [distance / WALL_WORLD_LENGTH, 1 - y / WALL_HEIGHT];
}

export function createWallTexture(cornerDistances = []) {
  const atlas = document.createElement('canvas');
  atlas.width = WALL_WIDTH;
  atlas.height = WALL_HEIGHT;
  const context = atlas.getContext('2d', { alpha: false, willReadFrequently: true });

  const surface = document.createElement('canvas');
  surface.width = WALL_WIDTH;
  surface.height = WALL_PAINT_HEIGHT;
  const paint = surface.getContext('2d', { alpha: false, willReadFrequently: true });

  for (let strip = 0; strip < WALL_STRIP_COUNT; strip++) {
    const random = seededRandom(0x1d9a8b71 + 0x8f33 * strip);
    paintPlasterBase(paint, random);
    paint.save();
    paint.beginPath();
    paint.rect(0, 0, WALL_WIDTH, PLASTER_END);
    paint.clip();
    paintPlasterStreaks(paint, random);
    paintPlasterChips(paint, random);
    paintPlasterCracks(paint, random);
    paint.restore();
    paintWainscot(paint, random);
    paintWoodworkDecay(paint, seededRandom(0x7d4f5a9d + 0x8147 * strip), cornerDistances[strip] ?? []);

    const y = strip * WALL_STRIP_HEIGHT;
    context.drawImage(surface, 0, y + WALL_PADDING);
    // Extend both outer rows so mipmaps and filtering stay inside this strip.
    context.imageSmoothingEnabled = false;
    context.drawImage(surface, 0, 0, WALL_WIDTH, 1, 0, y, WALL_WIDTH, WALL_PADDING);
    context.drawImage(surface, 0, WALL_PAINT_HEIGHT - 1, WALL_WIDTH, 1,
      0, y + WALL_PADDING + WALL_PAINT_HEIGHT, WALL_WIDTH, WALL_PADDING);
  }

  const texture = new THREE.CanvasTexture(atlas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  return texture;
}

const CEILING_TEXTURE_SIZE = 2048;

function paintCeilingBase(context, random) {
  const size = CEILING_TEXTURE_SIZE;
  const spacing = 64;
  const gridSize = size / spacing + 1;
  const mottling = Float32Array.from({ length: gridSize ** 2 }, () => random() * 32 - 16);
  const plaster = context.createImageData(size, size);
  const pixels = plaster.data;

  for (let y = 0; y < size; y++) {
    const top = Math.floor(y / spacing) * gridSize;
    const amountY = (y % spacing) / spacing;
    for (let x = 0; x < size; x++) {
      const index = top + Math.floor(x / spacing);
      const amountX = (x % spacing) / spacing;
      const upper = mottling[index] + (mottling[index + 1] - mottling[index]) * amountX;
      const lower = mottling[index + gridSize] +
        (mottling[index + gridSize + 1] - mottling[index + gridSize]) * amountX;
      const tone = upper + (lower - upper) * amountY + random() * 11 - 5.5;
      const pixel = (y * size + x) * 4;
      pixels[pixel] = 132 + tone;
      pixels[pixel + 1] = 125 + tone;
      pixels[pixel + 2] = 113 + tone;
      pixels[pixel + 3] = 255;
    }
  }
  context.putImageData(plaster, 0, 0);
}

function ceilingDamageCenters({ columns, rows, walls }, random) {
  const centers = [
    // Give nearby parts of the long corridor and first corner visible damage.
    { x: 1.2, z: 4.65, width: 1.25, length: 1.5 },
    { x: 2.12, z: 2.05, width: 0.8, length: 0.88 },
  ];
  const wallEdges = [];
  for (let row = 1; row < rows.length - 1; row++) {
    for (let column = 1; column < columns.length - 1; column++) {
      if (walls[row][column]) continue;
      const west = walls[row][column - 1];
      const east = walls[row][column + 1];
      const north = walls[row - 1][column];
      const south = walls[row + 1][column];
      if (!west && !east && !north && !south) continue;
      const { min: minX, max: maxX } = columns[column];
      const { min: minZ, max: maxZ } = rows[row];
      const x = west ? minX + 0.18 : east ? maxX - 0.18 : (minX + maxX) / 2;
      const z = north ? minZ + 0.18 : south ? maxZ - 0.18 : (minZ + maxZ) / 2;
      wallEdges.push({ x, z });
    }
  }

  while (centers.length < 22 && wallEdges.length) {
    const [candidate] = wallEdges.splice(Math.floor(random() * wallEdges.length), 1);
    if (centers.some(({ x, z }) => Math.hypot(candidate.x - x, candidate.z - z) < 4)) continue;
    centers.push({
      ...candidate,
      width: 0.48 + 1.03 * random(),
      length: 0.62 + 1.26 * random(),
    });
  }
  return centers;
}

function ceilingPatchPath(random, x, y, radiusX, radiusY, vertices, smooth) {
  const points = Array.from({ length: vertices }, (_, index) => {
    const angle = index * 2 * Math.PI / vertices;
    const radius = 0.58 + 0.47 * random();
    return [
      x + Math.cos(angle) * radiusX * radius,
      y + Math.sin(angle) * radiusY * radius,
    ];
  });
  const path = new Path2D();
  if (smooth) {
    const first = points[0];
    const last = points.at(-1);
    path.moveTo((first[0] + last[0]) / 2, (first[1] + last[1]) / 2);
    for (let index = 0; index < points.length; index++) {
      const [px, py] = points[index];
      const [nextX, nextY] = points[(index + 1) % points.length];
      path.quadraticCurveTo(px, py, (px + nextX) / 2, (py + nextY) / 2);
    }
  } else {
    path.moveTo(...points[0]);
    for (const point of points.slice(1)) path.lineTo(...point);
  }
  path.closePath();
  return path;
}

function paintCeilingDamage(context, random, x, y, radiusX, radiusY) {
  const stain = ceilingPatchPath(random, x, y, radiusX, radiusY, 23, true);
  context.fillStyle = 'rgba(89, 67, 47, 0.26)';
  context.fill(stain);
  context.lineWidth = 0.9;
  context.strokeStyle = 'rgba(82, 62, 45, 0.20)';
  context.stroke(stain);

  for (let patch = 0; patch < 5; patch++) {
    const offsetX = (random() - 0.5) * radiusX;
    const offsetY = (random() - 0.5) * radiusY;
    const scale = 0.20 + 0.36 * random();
    const inner = ceilingPatchPath(random, x + offsetX, y + offsetY,
      radiusX * scale, radiusY * scale, 13, true);
    context.fillStyle = 'rgba(75, 54, 38, 0.20)';
    context.fill(inner);
  }

  for (let flake = 0; flake < 30; flake++) {
    const angle = random() * 2 * Math.PI;
    const distance = 0.22 + 0.85 * Math.sqrt(random());
    const cx = x + Math.cos(angle) * distance * radiusX;
    const cy = y + Math.sin(angle) * distance * radiusY;
    const size = 0.9 + random() ** 2 * 9;
    const chip = ceilingPatchPath(random, cx, cy, size, size * (0.45 + 0.49 * random()), 8, false);
    context.fillStyle = random() < 0.72 ? 'rgba(83, 68, 54, 0.52)' : 'rgba(164, 154, 137, 0.45)';
    context.fill(chip);
    if (size > 4) {
      context.lineWidth = 0.64;
      context.strokeStyle = 'rgba(177, 166, 145, 0.31)';
      context.stroke(chip);
    }
  }

  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (let crack = 0; crack < 5; crack++) {
    const origin = [x + (random() - 0.5) * 1.8 * radiusX, y + (random() - 0.5) * 1.8 * radiusY];
    const direction = random() * 2 * Math.PI;
    const length = 9 + 27 * random();
    const fracture = fracturePoints(random, origin, direction, length, 7);
    strokeFracture(context, fracture, 0.74 + 0.4 * random(), 'rgba(55, 48, 40, 0.53)');
    if (crack % 2 === 0) {
      const branch = fracturePoints(random, fracture[3], direction + 1.0, length * 0.48, 4);
      strokeFracture(context, branch, 0.66, 'rgba(63, 54, 46, 0.43)');
    }
  }
}

export function createCeilingTexture(maze) {
  const canvas = document.createElement('canvas');
  canvas.width = CEILING_TEXTURE_SIZE;
  canvas.height = CEILING_TEXTURE_SIZE;
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  const random = seededRandom(0x6e5217fc);
  const centers = ceilingDamageCenters(maze, random);
  paintCeilingBase(context, random);

  const { minX, maxX, minZ, maxZ } = maze.bounds;
  const texelsX = canvas.width / (maxX - minX);
  const texelsZ = canvas.height / (maxZ - minZ);
  // Ceiling V points toward +Z, opposite to the floor's V axis.
  for (const { x, z, width, length } of centers) {
    paintCeilingDamage(context, random, (x - minX) * texelsX, (maxZ - z) * texelsZ,
      width * texelsX, length * texelsZ);
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 4;
  return map;
}

const FLOOR_ACROSS = 8;
const FLOOR_ALONG = 40;
const FLOOR_PIXELS_ACROSS = 1024;
const FLOOR_PIXELS_ALONG = 4096;
const FLOOR_LANES = 40;
const BOARDS_PER_LANE = 16;
const BOARD_TONES = [
  [42, 32, 26], [47, 38, 32], [39, 34, 31], [42, 36, 32], [37, 29, 25],
];

function woodColor([red, green, blue], variation, opacity = 1) {
  return `rgba(${red + variation}, ${green + variation}, ${blue + variation}, ${opacity})`;
}

function paintWear(context, x, y, radiusX, radiusY, centerColor, edgeColor) {
  context.save();
  context.translate(x, y);
  context.scale(radiusX, radiusY);
  const wear = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  wear.addColorStop(0, centerColor);
  wear.addColorStop(0.55, centerColor);
  wear.addColorStop(1, edgeColor);
  context.fillStyle = wear;
  context.fillRect(-1, -1, 2, 2);
  context.restore();
}

function strokeFloorWear(albedo, finish, bump, path, width, deep = false) {
  for (const [context, color] of [
    [albedo, deep ? 'rgba(132, 113, 94, 0.43)' : 'rgba(122, 104, 85, 0.37)'],
    [finish, 'rgba(0, 237, 0, 0.81)'],
    [bump, deep ? '#606060' : '#747474'],
  ]) {
    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = width;
    context.strokeStyle = color;
    context.stroke(path);
    context.restore();
  }
  if (deep) {
    albedo.save();
    albedo.lineCap = 'round';
    albedo.lineWidth = width * 0.38;
    albedo.strokeStyle = 'rgba(30, 24, 20, 0.53)';
    albedo.stroke(path);
    albedo.restore();
  }
}

function boardWearPatch(random, x, y, radiusX, radiusY) {
  const patch = new Path2D();
  for (let index = 0; index < 20; index++) {
    const angle = index * 2 * Math.PI / 20;
    const radius = 0.57 + random() * 0.45;
    const pointX = x + Math.cos(angle) * radiusX * radius;
    const pointY = y + Math.sin(angle) * radiusY * radius;
    if (index === 0) patch.moveTo(pointX, pointY);
    else patch.lineTo(pointX, pointY);
  }
  patch.closePath();
  return patch;
}

function paintExposedFibers(albedo, finish, bump, patch) {
  albedo.fillStyle = 'rgba(121, 102, 83, 0.39)';
  albedo.fill(patch);
  finish.fillStyle = 'rgba(0, 241, 0, 0.84)';
  finish.fill(patch);
  bump.fillStyle = 'rgba(117, 117, 117, 0.72)';
  bump.fill(patch);
}

function paintMoisture(albedo, finish, width, length, random) {
  const x = width * (0.18 + random() * 0.66);
  const y = length * (0.16 + random() * 0.68);
  const spanX = width * (0.36 + random() * 0.32);
  const spanY = length * (0.16 + random() * 0.28);

  for (let lobe = 0; lobe < 3; lobe++) {
    const cx = x + (random() - 0.5) * spanX * 0.65;
    const cy = y + (random() - 0.5) * spanY * 1.3;
    const radiusX = spanX * (0.52 + random() * 0.48);
    const radiusY = spanY * (0.44 + random() * 0.55);
    const patch = boardWearPatch(random, cx, cy, radiusX, radiusY);
    albedo.save();
    albedo.clip(patch);
    paintWear(albedo, cx, cy, radiusX, radiusY,
      'rgba(13, 12, 12, 0.72)', 'rgba(20, 17, 16, 0.16)');
    albedo.restore();
    finish.fillStyle = 'rgba(69, 222, 0, 0.30)';
    finish.fill(patch);
  }
}

function paintBoardWear(albedo, roughness, bump, width, length, random) {
  const x = width * (0.3 + random() * 0.4);
  const y = length * (0.28 + random() * 0.42);
  const radiusX = width * (0.23 + random() * 0.16);
  const radiusY = length * (0.18 + random() * 0.26);
  const finishRandom = seededRandom(Math.floor(x * 154363 + y * 48271));
  paintExposedFibers(albedo, roughness, bump,
    boardWearPatch(finishRandom, x, y, radiusX, radiusY));
  paintExposedFibers(albedo, roughness, bump,
    boardWearPatch(finishRandom, x + radiusX * 0.28, y + radiusY * 0.76, radiusX * 0.60, radiusY * 0.38));

  const scratches = new Path2D();
  for (let index = 0; index < 6; index++) {
    const startX = x + (random() - 0.5) * radiusX * 1.6;
    const startY = y + (random() - 0.5) * radiusY * 1.8;
    scratches.moveTo(startX, startY);
    scratches.lineTo(startX + (random() - 0.5) * 4, startY + 4 + random() * radiusY * 0.65);
  }
  strokeFloorWear(albedo, roughness, bump, scratches, 0.79);

  const split = new Path2D();
  const splitX = width * (0.15 + random() * 0.26);
  const splitEnd = length * (0.66 + random() * 0.23);
  split.moveTo(splitX - 1, length);
  split.lineTo(splitX + 1.4, splitEnd + (length - splitEnd) * 0.45);
  split.lineTo(splitX + 0.4, splitEnd);
  split.lineTo(splitX + 3, splitEnd + (length - splitEnd) * 0.5);
  split.lineTo(splitX + 2.6, length);
  split.closePath();
  paintExposedFibers(albedo, roughness, bump,
    boardWearPatch(finishRandom, splitX + 2.9, length - 7, width * 0.24, (length - splitEnd) * 0.31 + 4));
  albedo.strokeStyle = '#6f5946';
  albedo.lineWidth = 0.94;
  albedo.stroke(split);
  albedo.fillStyle = '#221911';
  albedo.fill(split);
  roughness.fillStyle = '#00f100';
  roughness.fill(split);
  bump.fillStyle = '#4c4c4c';
  bump.fill(split);
}

function paintAdditionalBoardWear(albedo, roughness, bump, width, length, seed) {
  const random = seededRandom(seed ^ 0xc043e55f);
  if (random() < 0.25) paintMoisture(albedo, roughness, width, length, seededRandom(seed ^ 0x9b7349));
  if (random() >= 0.39) return;

  const scratches = new Path2D();
  const nicks = new Path2D();
  const center = length * (0.16 + random() * 0.68);
  const count = 7 + Math.floor(random() * 9);
  for (let scratch = 0; scratch < count; scratch++) {
    const x = width * (0.12 + random() * 0.76);
    const y = center + (random() - 0.5) * 0.24 * length;
    const cut = 2 + random() ** 2 * length * 0.15;
    const shift = (random() - 0.5) * 2.2;
    const path = scratch % 5 === 0 ? nicks : scratches;
    path.moveTo(x, y);
    path.quadraticCurveTo(x + shift, y + cut * 0.46, x + shift * 0.6, y + cut);
  }
  strokeFloorWear(albedo, roughness, bump, scratches, 0.51 + random() * 0.21);
  strokeFloorWear(albedo, roughness, bump, nicks, 0.87 + random() * 0.32, true);

  if (random() < 0.62) {
    const lip = new Path2D();
    const x = width * (0.10 + random() * 0.64);
    const chip = 2.2 + random() * width * 0.18;
    lip.moveTo(x - chip * 0.25, length - 0.5);
    lip.lineTo(x + chip * 0.12, length - 3 - random() * 5);
    lip.lineTo(x + chip * 0.44, length - 2);
    lip.lineTo(x + chip * 0.68, length - 2.5 - random() * 3);
    lip.lineTo(x + chip, length);
    lip.closePath();
    strokeFloorWear(albedo, roughness, bump, lip, 1.25, true);
    albedo.fillStyle = '#1d1511';
    albedo.fill(lip);
    roughness.fillStyle = '#00f100';
    roughness.fill(lip);
    bump.fillStyle = '#535353';
    bump.fill(lip);
  }
}

function paintFloorBoard(albedo, roughness, bump, x, y, width, length, seed) {
  const random = seededRandom(seed);
  const tone = BOARD_TONES[Math.floor(random() * BOARD_TONES.length)];
  const variation = (random() - 0.5) * 15;
  const roughnessValue = Math.round(215 + random() * 23);

  for (const context of [albedo, roughness, bump]) {
    context.save();
    context.translate(x, y);
    context.beginPath();
    context.rect(0.65, 0.65, width - 1.3, length - 1.3);
    context.clip();
  }

  const wood = albedo.createLinearGradient(0, 0, 0, length);
  wood.addColorStop(0, woodColor(tone, variation - 7));
  wood.addColorStop(0.22, woodColor(tone, variation + 4));
  wood.addColorStop(0.62, woodColor(tone, variation - 2));
  wood.addColorStop(1, woodColor(tone, variation - 8));
  albedo.fillStyle = wood;
  albedo.fillRect(0, 0, width, length);
  const dirt = albedo.createLinearGradient(0, 0, width, 0);
  dirt.addColorStop(0, 'rgba(14, 12, 10, 0.72)');
  dirt.addColorStop(0.13, 'rgba(21, 17, 14, 0)');
  dirt.addColorStop(0.85, 'rgba(21, 17, 14, 0)');
  dirt.addColorStop(1, 'rgba(14, 12, 10, 0.68)');
  albedo.fillStyle = dirt;
  albedo.fillRect(0, 0, width, length);
  // Three.js samples roughness from green and the remaining varnish from red.
  roughness.fillStyle = `rgb(0, ${roughnessValue}, 0)`;
  roughness.fillRect(0, 0, width, length);

  const curve = (random() - 0.5) * width * 0.35;
  const darkGrain = new Path2D();
  const lightGrain = new Path2D();
  for (let grain = 0; grain < 26; grain++) {
    const edge = random() * width;
    const start = -0.12 * length + random() * length * 0.42;
    const end = start + length * (0.25 + 0.94 * random());
    const mid = (start + end) / 2;
    const path = random() < 0.72 ? darkGrain : lightGrain;
    path.moveTo(edge + (random() - 0.5) * 3, start);
    path.bezierCurveTo(edge + curve, mid, edge - curve * 0.5, mid, edge, end);
  }
  albedo.lineWidth = 0.95;
  albedo.strokeStyle = 'rgba(28, 19, 13, 0.32)';
  albedo.stroke(darkGrain);
  albedo.strokeStyle = 'rgba(128, 109, 88, 0.21)';
  albedo.stroke(lightGrain);

  albedo.beginPath();
  albedo.fillStyle = 'rgba(31, 21, 14, 0.19)';
  for (let fiber = 0; fiber < 65; fiber++) {
    albedo.rect(random() * width, random() * length, 0.4 + random(), 1 + random() * 8);
  }
  albedo.fill();
  if (random() < 0.24) {
    const knotX = width * (0.25 + random() * 0.5);
    const knotY = length * (0.16 + random() * 0.68);
    albedo.fillStyle = 'rgba(24, 17, 13, 0.37)';
    albedo.beginPath();
    albedo.ellipse(knotX, knotY, 2.3, 8.5, 0.12, 0, Math.PI * 2);
    albedo.fill();
    albedo.strokeStyle = 'rgba(23, 16, 12, 0.54)';
    albedo.lineWidth = 0.65;
    for (let ring = 1; ring <= 4; ring++) {
      albedo.beginPath();
      albedo.ellipse(knotX, knotY, 0.9 * ring, (3.75 + random() * 1.1) * ring, 0.12, 0, Math.PI * 2);
      albedo.stroke();
    }
  }

  if (random() < 0.34) {
    const wearX = width * (0.24 + random() * 0.52);
    const wearY = length * (0.15 + random() * 0.7);
    const radiusX = width * (0.18 + random() * 0.26);
    const radiusY = length * (0.12 + random() * 0.23);
    paintWear(albedo, wearX, wearY, radiusX, radiusY,
      'rgba(119, 101, 84, 0.19)', 'rgba(119, 101, 84, 0)');
    paintWear(roughness, wearX, wearY, radiusX, radiusY,
      'rgba(171, 200, 0, 0.79)', 'rgba(171, 200, 0, 0)');

    const scuffs = new Path2D();
    for (let scuff = 0; scuff < 8; scuff++) {
      const startX = wearX + (random() - 0.5) * radiusX;
      const startY = wearY + (random() - 0.5) * radiusY;
      scuffs.moveTo(startX, startY);
      scuffs.lineTo(startX + (random() - 0.5) * 4, startY + 2 + random() * 10);
    }
    strokeFloorWear(albedo, roughness, bump, scuffs, 0.62);
  }

  const damageRandom = seededRandom(seed ^ 0x9368e12d);
  if (damageRandom() < 0.11) {
    paintBoardWear(albedo, roughness, bump, width, length, damageRandom);
  }
  paintAdditionalBoardWear(albedo, roughness, bump, width, length, seed);

  for (const context of [albedo, roughness, bump]) context.restore();
}

function paintWrappedDamage(contexts, x, y, width, length, paint) {
  const horizontal = [0];
  const vertical = [0];
  if (x < 0) horizontal.push(FLOOR_PIXELS_ACROSS);
  if (x + width > FLOOR_PIXELS_ACROSS) horizontal.push(-FLOOR_PIXELS_ACROSS);
  if (y < 0) vertical.push(FLOOR_PIXELS_ALONG);
  if (y + length > FLOOR_PIXELS_ALONG) vertical.push(-FLOOR_PIXELS_ALONG);
  for (const dx of horizontal) {
    for (const dy of vertical) {
      for (const context of contexts) {
        context.save();
        context.translate(x + dx, y + dy);
      }
      paint();
      for (const context of contexts) context.restore();
    }
  }
}

function paintCrossBoardWear(contexts, x, y, width, length, seed) {
  const [albedo, finish, bump] = contexts;
  const random = seededRandom(seed);
  const scuffs = new Path2D();
  const scuffCount = 5 + Math.floor(random() * 9);
  const centerX = width * (0.28 + random() * 0.44);
  const centerY = length * (0.36 + random() * 0.28);
  for (let index = 0; index < scuffCount; index++) {
    const startX = centerX + (random() - 0.5) * width * 0.40;
    const startY = centerY + (random() - 0.5) * length * 0.44;
    const reach = length * (0.04 + random() ** 2 * 0.19);
    const drift = (random() - 0.5) * 3;
    scuffs.moveTo(startX, startY);
    scuffs.quadraticCurveTo(startX + drift, startY + reach * 0.5, startX + drift * 0.7, startY + reach);
  }

  const drags = new Path2D();
  const hasDrag = random() < 0.65;
  if (hasDrag) {
    const laneWidth = FLOOR_PIXELS_ACROSS / FLOOR_LANES;
    const reach = Math.min(width * 0.64, laneWidth * (0.55 + random() * 0.39));
    const startX = width * 0.09 + random() * (width * 0.82 - reach);
    const startY = length * (0.35 + random() * 0.30);
    const slope = (random() < 0.5 ? -1 : 1) * length * (0.10 + random() * 0.16);
    drags.moveTo(startX, startY);
    drags.quadraticCurveTo(startX + reach * 0.54, startY + slope * 0.61, startX + reach, startY + slope);
  }

  const margin = Math.ceil(width * 0.21 + 4);
  paintWrappedDamage(contexts, x - 3, y - 3, width + margin + 3, length * 1.20 + 6, () => {
    for (const context of contexts) context.translate(3, 3);
    strokeFloorWear(albedo, finish, bump, scuffs, 0.68);
    if (hasDrag) strokeFloorWear(albedo, finish, bump, drags, 0.96);
  });
}

function tornOpening(width, length, random) {
  const shape = new Path2D();
  const teeth = 5 + Math.round(width / 4);
  shape.moveTo(0.08 * width, 0.24 * length);
  for (let tooth = 1; tooth < teeth; tooth++) {
    const x = width * (0.08 + 0.84 * tooth / teeth);
    const tip = tooth % 2 === 0 ? 0.04 : 0.2;
    shape.lineTo(x, length * (tip + random() * 0.21));
  }
  shape.lineTo(width * 0.94, length * 0.28);
  shape.lineTo(width * 0.97, length * 0.56);
  shape.lineTo(width * 0.88, length * 0.72);
  for (let tooth = teeth - 1; tooth > 0; tooth--) {
    const x = width * (0.08 + 0.81 * tooth / teeth);
    const tip = tooth % 2 === 0 ? 0.98 : 0.78;
    shape.lineTo(x, length * (tip - random() * 0.19));
  }
  shape.lineTo(width * 0.09, length * 0.76);
  shape.lineTo(width * 0.02, length * 0.44);
  shape.closePath();
  return shape;
}

function paintFloorBreak(contexts, x, y, width, length, seed) {
  const [albedo, roughness, bump] = contexts;
  const opening = tornOpening(width, length, seededRandom(seed));
  paintWrappedDamage(contexts, x - 4, y - 4, width + 8, length + 8, () => {
    const random = seededRandom(seed ^ 0x819b31);
    const wearRandom = seededRandom(seed ^ 0x64a75f1);
    for (const context of contexts) context.translate(4, 4);
    for (let index = 0; index < 3; index++) {
      const centerX = width * (0.20 + wearRandom() * 0.6);
      const centerY = length * (index % 2 === 0 ? 0.14 : 0.84);
      const patch = boardWearPatch(wearRandom, centerX, centerY,
        width * (0.08 + wearRandom() * 0.10), length * (0.07 + wearRandom() * 0.06));
      paintExposedFibers(albedo, roughness, bump, patch);
    }
    albedo.strokeStyle = '#655242';
    albedo.lineWidth = 3.2;
    albedo.stroke(opening);
    albedo.fillStyle = '#392f26';
    albedo.fill(opening);
    albedo.save();
    albedo.clip(opening);
    for (let mark = 0; mark < Math.ceil(width * length / 31); mark++) {
      albedo.fillStyle = mark % 3 === 0 ? 'rgba(22, 18, 15, 0.42)' : 'rgba(133, 115, 94, 0.29)';
      albedo.fillRect(random() * width, random() * length, 0.7 + random() * 3.5, 1 + random() * 5);
    }
    // Contact shade where the torn wood meets the dusty underside.
    albedo.strokeStyle = 'rgba(16, 11, 8, 0.68)';
    albedo.lineWidth = 5.5;
    albedo.stroke(opening);
    albedo.restore();

    roughness.strokeStyle = '#00ec00';
    roughness.lineWidth = 3.2;
    roughness.stroke(opening);
    roughness.fillStyle = '#00f600';
    roughness.fill(opening);
    bump.strokeStyle = '#a6a6a6';
    bump.lineWidth = 3.2;
    bump.stroke(opening);
    bump.fillStyle = '#414141';
    bump.fill(opening);
    bump.strokeStyle = 'rgba(78, 78, 78, 0.40)';
    bump.lineWidth = 1.4;
    bump.stroke(opening);
  });
}

function paintBuckledEnd(contexts, x, joint, width, length, seed) {
  const [albedo, roughness, bump] = contexts;
  const random = seededRandom(seed);
  const lip = new Path2D();
  const flap = new Path2D();
  lip.moveTo(1, length - 4);
  flap.moveTo(1, 0);
  flap.lineTo(1, length - 4);
  for (let point = 1; point <= 8; point++) {
    const x = 1 + (width - 2) * point / 8;
    const y = length - 6 + random() * (point % 2 === 0 ? 6 : 12);
    lip.lineTo(x, y);
    flap.lineTo(x, y);
  }
  flap.lineTo(width - 1, 0);
  flap.closePath();

  paintWrappedDamage(contexts, x - 3, joint - length - 3, width + 6, length + 15, () => {
    for (const context of contexts) context.translate(3, 3);
    albedo.strokeStyle = '#1b130d';
    albedo.lineWidth = 5.4;
    albedo.stroke(lip);
    const wornWood = albedo.createLinearGradient(0, 0, 0, length);
    wornWood.addColorStop(0, 'rgba(98, 72, 48, 0)');
    wornWood.addColorStop(0.84, 'rgba(76, 51, 30, 0.32)');
    wornWood.addColorStop(1, 'rgba(143, 106, 70, 0.68)');
    albedo.fillStyle = wornWood;
    albedo.fill(flap);
    albedo.strokeStyle = 'rgba(134, 100, 64, 0.72)';
    albedo.lineWidth = 1.05;
    albedo.stroke(lip);

    const finish = roughness.createLinearGradient(0, 0, 0, length);
    finish.addColorStop(0, 'rgba(0, 232, 0, 0)');
    finish.addColorStop(0.82, 'rgba(188, 193, 0, 0.68)');
    finish.addColorStop(1, 'rgba(0, 240, 0, 0.94)');
    roughness.fillStyle = finish;
    roughness.fill(flap);

    const elevation = bump.createLinearGradient(0, 0, 0, length);
    elevation.addColorStop(0, '#808080');
    elevation.addColorStop(0.64, '#9d9d9d');
    elevation.addColorStop(1, '#e8e8e8');
    bump.strokeStyle = '#505050';
    bump.lineWidth = 5.4;
    bump.stroke(lip);
    bump.fillStyle = elevation;
    bump.fill(flap);
  });
}

function paintStructuralDamage(contexts, joints, laneWidth) {
  const random = seededRandom(0x73baf02d);
  const texelsPerUnit = FLOOR_PIXELS_ALONG / FLOOR_ALONG;
  const breaks = [
    // A break after the first corner and another across its lengthwise repeat.
    [10, 3, 0.868, 0.84], [9, 2, 0.994, 0.67],
    [4, 1, 0.121, 0.48], [23, 1, 0.339, 0.36],
    [39, 2, 0.573, 0.53], [28, 1, 0.756, 0.61],
  ];
  // Isolated drag marks between the breaks, including in the first long corridor.
  for (const [lane, phase, seed] of [[8, 0.845, 0x72], [17, 0.273, 0x4c], [31, 0.632, 0x99]]) {
    paintCrossBoardWear(contexts, lane * laneWidth, phase * FLOOR_PIXELS_ALONG,
      laneWidth * 4, texelsPerUnit * 0.57, seed);
  }
  for (const [lane, span, phase, length] of breaks) {
    const x = lane * laneWidth;
    const y = phase * FLOOR_PIXELS_ALONG;
    const width = span * laneWidth;
    const depth = length * texelsPerUnit;
    const seed = Math.floor(random() * 0x100000000);
    paintCrossBoardWear(contexts, x - 0.45 * laneWidth, y - 12, width + 0.9 * laneWidth,
      depth + 26, seed ^ 0x30c78f56);
    paintFloorBreak(contexts, x, y, width, depth, seed);
  }

  for (const [lane, board] of [[9, 12], [1, 4], [17, 8], [25, 11], [34, 2]]) {
    const joint = joints[lane][board] % FLOOR_PIXELS_ALONG;
    const ramp = (0.28 + random() * 0.30) * texelsPerUnit;
    paintBuckledEnd(contexts, lane * laneWidth, joint, laneWidth, ramp,
      Math.floor(random() * 0x100000000));
  }
}

export function createFloorMaps(width, length) {
  const colorCanvas = document.createElement('canvas');
  const roughnessCanvas = document.createElement('canvas');
  const bumpCanvas = document.createElement('canvas');
  for (const canvas of [colorCanvas, roughnessCanvas, bumpCanvas]) {
    canvas.width = FLOOR_PIXELS_ACROSS;
    canvas.height = FLOOR_PIXELS_ALONG;
  }
  const albedo = colorCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
  const roughness = roughnessCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
  const bump = bumpCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
  albedo.fillStyle = '#110e0c';
  albedo.fillRect(0, 0, FLOOR_PIXELS_ACROSS, FLOOR_PIXELS_ALONG);
  roughness.fillStyle = '#00f400';
  roughness.fillRect(0, 0, FLOOR_PIXELS_ACROSS, FLOOR_PIXELS_ALONG);
  bump.fillStyle = '#808080';
  bump.fillRect(0, 0, FLOOR_PIXELS_ACROSS, FLOOR_PIXELS_ALONG);

  const laneWidth = FLOOR_PIXELS_ACROSS / FLOOR_LANES;
  const averageLength = FLOOR_PIXELS_ALONG / BOARDS_PER_LANE;
  const joints = Array.from({ length: FLOOR_LANES }, () => []);
  for (let lane = 0; lane < FLOOR_LANES; lane++) {
    const random = seededRandom(0x6a09e667 ^ Math.imul(lane + 1, 0x9e3779b1));
    const phase = random() * averageLength;
    let start = phase;
    for (let board = 0; board < BOARDS_PER_LANE; board++) {
      const end = board === BOARDS_PER_LANE - 1
        ? phase + FLOOR_PIXELS_ALONG
        : phase + (board + 1 + (random() - 0.5) * 0.65) * averageLength;
      const seed = Math.floor(random() * 0x100000000);
      const x = lane * laneWidth;
      joints[lane].push(end);
      paintFloorBoard(albedo, roughness, bump, x, start, laneWidth, end - start, seed);
      // Repeat the same artwork where a board crosses the texture boundary.
      if (end > FLOOR_PIXELS_ALONG) {
        paintFloorBoard(albedo, roughness, bump, x, start - FLOOR_PIXELS_ALONG, laneWidth, end - start, seed);
      }
      start = end;
    }
  }
  paintStructuralDamage([albedo, roughness, bump], joints, laneWidth);

  const map = new THREE.CanvasTexture(colorCanvas);
  const roughnessMap = new THREE.CanvasTexture(roughnessCanvas);
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  for (const texture of [map, roughnessMap, bumpMap]) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(width / FLOOR_ACROSS, length / FLOOR_ALONG);
    texture.anisotropy = 4;
  }
  return { map, roughnessMap, clearcoatMap: roughnessMap, bumpMap };
}
