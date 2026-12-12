'use strict';
/**
 * 程序化壁画合成器：按全局墙坐标（0 级原始像素）绘制，任意瓦片边界天然无缝。
 * 图案分层：土质底色渐变 → 藻井色带 → 全球坐标网格化的背光圆 / 菱花 / 裂隙 / 起甲斑，
 * 另在瓦片上缘与左缘压入坐标校验刻度，便于肉眼核验标框与图块是否错位。
 */

/** 确定性 PRNG */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(a, b, c) {
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ (a >>> 0), 16777619);
  h = Math.imul(h ^ (b >>> 0), 16777619);
  h = Math.imul(h ^ (c >>> 0), 16777619);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return h >>> 0;
}

const PALETTE = {
  base:  [[168, 132, 96], [146, 108, 76], [124, 92, 66]],
  band:  [[122, 62, 48], [64, 88, 96], [96, 74, 38]],
  halo:  [[186, 82, 58], [72, 110, 118], [196, 158, 92], [108, 132, 84]],
  crack: [58, 44, 34],
  flake: [206, 186, 152],
  flakeRim: [96, 74, 54],
};

const CELL = 1024; // 全球坐标特征网格（墙像素）

/**
 * 绘制一块瓦片。
 * @param {number} caveSeed 洞窟种子
 * @param {number} z 层级（0 = 原始分辨率）
 * @param {number} x 瓦片列
 * @param {number} y 瓦片行
 * @param {number} ts 瓦片边长（像素）
 * @returns {Buffer} ts*ts*3 RGB
 */
function paintTile(caveSeed, z, x, y, ts) {
  const scale = 2 ** z;              // 墙像素 / 瓦片像素
  const ox = x * ts * scale;         // 瓦片左上角全局坐标
  const oy = y * ts * scale;
  const img = Buffer.alloc(ts * ts * 3);

  // ---- 1. 底色：纵向土质渐变 + 斑驳底纹（逐像素，全局坐标函数，天然无缝）----
  const [c0, c1, c2] = PALETTE.base;
  for (let py = 0; py < ts; py++) {
    const gy = oy + py * scale;
    const t = gy / 8192; // 纵向缓变
    const band = Math.floor(gy / 512) % 2; // 藻井色带
    let row = py * ts * 3;
    for (let px = 0; px < ts; px++) {
      const gx = ox + px * scale;
      const mottle =
        0.10 * Math.sin(gx * 0.013 + gy * 0.007) +
        0.08 * Math.sin(gx * 0.041 - gy * 0.023 + 1.7) +
        0.06 * Math.sin((gx + gy) * 0.003);
      const w1 = 0.5 + 0.5 * Math.sin(t * 2.1 + caveSeed * 0.37);
      const w2 = 0.5 + 0.5 * Math.sin(t * 5.3 + 2.0);
      let r = c0[0] * (1 - w1) + c1[0] * w1;
      let g = c0[1] * (1 - w1) + c1[1] * w1;
      let b = c0[2] * (1 - w1) + c1[2] * w1;
      r = r * (1 - w2 * 0.3) + c2[0] * w2 * 0.3;
      g = g * (1 - w2 * 0.3) + c2[1] * w2 * 0.3;
      b = b * (1 - w2 * 0.3) + c2[2] * w2 * 0.3;
      if (band === 1) {
        const bc = PALETTE.band[Math.floor(gx / 768 + caveSeed) % 3 < 0 ? 0 : Math.floor(gx / 768 + caveSeed) % 3];
        const k = 0.22;
        r = r * (1 - k) + bc[0] * k; g = g * (1 - k) + bc[1] * k; b = b * (1 - k) + bc[2] * k;
      }
      const k2 = 1 + mottle;
      img[row] = clamp8(r * k2);
      img[row + 1] = clamp8(g * k2);
      img[row + 2] = clamp8(b * k2);
      row += 3;
    }
  }

  // ---- 2. 全球网格特征：背光圆 / 菱花 / 裂隙 / 起甲斑 ----
  const gx0 = Math.floor(ox / CELL) - 1;
  const gy0 = Math.floor(oy / CELL) - 1;
  const gx1 = Math.floor((ox + ts * scale) / CELL) + 1;
  const gy1 = Math.floor((oy + ts * scale) / CELL) + 1;
  for (let cy = gy0; cy <= gy1; cy++) {
    for (let cx = gx0; cx <= gx1; cx++) {
      drawCellFeatures(img, ts, ox, oy, scale, caveSeed, cx, cy);
    }
  }

  // ---- 3. 坐标校验刻度：上缘编码 x、左缘编码 y（各 20 bit，亮暗条）----
  drawAlignmentMarks(img, ts, x, y);
  return img;
}

function clamp8(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }

function blendPx(img, ts, px, py, color, alpha) {
  if (px < 0 || py < 0 || px >= ts || py >= ts) return;
  const i = (py * ts + px) * 3;
  img[i] = img[i] * (1 - alpha) + color[0] * alpha;
  img[i + 1] = img[i + 1] * (1 - alpha) + color[1] * alpha;
  img[i + 2] = img[i + 2] * (1 - alpha) + color[2] * alpha;
}

/** 单个全球网格内的确定性特征，只画与当前瓦片相交的部分 */
function drawCellFeatures(img, ts, ox, oy, scale, caveSeed, cx, cy) {
  const rnd = mulberry32(hash3(caveSeed, cx & 0xffff, cy & 0xffff));
  const bx = cx * CELL, by = cy * CELL;

  // 背光圆（佛光）
  if (rnd() < 0.65) {
    const hx = bx + 200 + rnd() * (CELL - 400);
    const hy = by + 200 + rnd() * (CELL - 400);
    const hr = 110 + rnd() * 170;
    const col = PALETTE.halo[(rnd() * PALETTE.halo.length) | 0];
    fillCircle(img, ts, ox, oy, scale, hx, hy, hr, col, 0.5);
    fillCircle(img, ts, ox, oy, scale, hx, hy, hr * 0.62, PALETTE.halo[(rnd() * PALETTE.halo.length) | 0], 0.4);
  }
  // 菱花
  if (rnd() < 0.4) {
    const dx = bx + rnd() * CELL, dy = by + rnd() * CELL, dr = 60 + rnd() * 90;
    const col = PALETTE.halo[(rnd() * PALETTE.halo.length) | 0];
    strokeDiamond(img, ts, ox, oy, scale, dx, dy, dr, col, 0.55);
  }
  // 裂隙（折线）
  const nCrack = 1 + (rnd() * 3 | 0);
  for (let i = 0; i < nCrack; i++) {
    let px = bx + rnd() * CELL, py = by + rnd() * CELL;
    let ang = rnd() * Math.PI * 2;
    const pts = [[px, py]];
    const seg = 4 + (rnd() * 6 | 0);
    for (let s = 0; s < seg; s++) {
      ang += (rnd() - 0.5) * 1.2;
      const len = 40 + rnd() * 90;
      px += Math.cos(ang) * len; py += Math.sin(ang) * len;
      pts.push([px, py]);
    }
    strokePolyline(img, ts, ox, oy, scale, pts, PALETTE.crack, 0.75, 1.6);
  }
  // 起甲 / 空鼓斑（浅斑 + 深缘）
  const nFlake = 2 + (rnd() * 4 | 0);
  for (let i = 0; i < nFlake; i++) {
    const fx = bx + rnd() * CELL, fy = by + rnd() * CELL;
    const fr = 26 + rnd() * 70;
    fillEllipse(img, ts, ox, oy, scale, fx, fy, fr, fr * (0.5 + rnd() * 0.6), PALETTE.flake, 0.5);
    fillEllipse(img, ts, ox, oy, scale, fx, fy, fr * 1.08, fr * (0.5 + rnd() * 0.6) * 1.08, PALETTE.flakeRim, 0.25);
  }
}

function toLocal(ox, oy, scale, gx, gy) {
  return [(gx - ox) / scale, (gy - oy) / scale];
}

function fillCircle(img, ts, ox, oy, scale, cx, cy, r, color, alpha) {
  const [lx, ly] = toLocal(ox, oy, scale, cx, cy);
  const lr = r / scale;
  const r2 = lr * lr;
  const y0 = Math.max(0, Math.floor(ly - lr - 1)), y1 = Math.min(ts - 1, Math.ceil(ly + lr + 1));
  const x0 = Math.max(0, Math.floor(lx - lr - 1)), x1 = Math.min(ts - 1, Math.ceil(lx + lr + 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d2 = (x - lx) ** 2 + (y - ly) ** 2;
      if (d2 <= r2) {
        const edge = Math.min(1, (lr - Math.sqrt(d2)) * 0.8 + 0.5);
        blendPx(img, ts, x, y, color, alpha * Math.max(0, Math.min(1, edge)));
      }
    }
  }
}

function fillEllipse(img, ts, ox, oy, scale, cx, cy, rx, ry, color, alpha) {
  const [lx, ly] = toLocal(ox, oy, scale, cx, cy);
  const lrx = rx / scale, lry = ry / scale;
  const y0 = Math.max(0, Math.floor(ly - lry - 1)), y1 = Math.min(ts - 1, Math.ceil(ly + lry + 1));
  const x0 = Math.max(0, Math.floor(lx - lrx - 1)), x1 = Math.min(ts - 1, Math.ceil(lx + lrx + 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = ((x - lx) / lrx) ** 2 + ((y - ly) / lry) ** 2;
      if (d <= 1) blendPx(img, ts, x, y, color, alpha * Math.min(1, (1 - d) * 2 + 0.3));
    }
  }
}

function strokeDiamond(img, ts, ox, oy, scale, cx, cy, r, color, alpha) {
  const pts = [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy], [cx, cy - r]];
  strokePolyline(img, ts, ox, oy, scale, pts, color, alpha, 5);
}

function strokePolyline(img, ts, ox, oy, scale, pts, color, alpha, widthWall) {
  const w = Math.max(1, widthWall / scale);
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = toLocal(ox, oy, scale, pts[i][0], pts[i][1]);
    const [bx, by] = toLocal(ox, oy, scale, pts[i + 1][0], pts[i + 1][1]);
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 1.5));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
      const rr = w / 2;
      for (let dy = -Math.ceil(rr); dy <= Math.ceil(rr); dy++) {
        for (let dx = -Math.ceil(rr); dx <= Math.ceil(rr); dx++) {
          if (dx * dx + dy * dy <= rr * rr) blendPx(img, ts, Math.round(x + dx), Math.round(y + dy), color, alpha);
        }
      }
    }
  }
}

/** 上缘 20bit 编码瓦片 x、左缘 20bit 编码 y，角上压十字丝 —— 肉眼可查错位 */
function drawAlignmentMarks(img, ts, x, y) {
  const dark = [40, 30, 22], light = [228, 214, 186];
  const bits = 20, barW = 3, off = 2;
  for (let b = 0; b < bits; b++) {
    const colX = (x >> (bits - 1 - b)) & 1 ? light : dark;
    const colY = (y >> (bits - 1 - b)) & 1 ? light : dark;
    for (let w = 0; w < barW; w++) {
      for (let h = 0; h < 6; h++) {
        blendPx(img, ts, off + b * barW + w, h, colX, 0.85);
        blendPx(img, ts, h, off + b * barW + w, colY, 0.85);
      }
    }
  }
  // 边框 1px 暗线，核验拼接缝
  for (let i = 0; i < ts; i++) {
    blendPx(img, ts, i, 0, dark, 0.5); blendPx(img, ts, i, ts - 1, dark, 0.5);
    blendPx(img, ts, 0, i, dark, 0.5); blendPx(img, ts, ts - 1, i, dark, 0.5);
  }
}

module.exports = { paintTile, mulberry32, hash3 };
