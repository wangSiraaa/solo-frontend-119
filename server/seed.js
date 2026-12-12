'use strict';
/**
 * 启服种子合成：洞窟名录、初始病害账簿（含历史修订层）、文保年度经费、立项窗口。
 * 全部确定性生成（按洞窟种子），重启可复现；不落盘、不写缓存文件。
 */
const { mulberry32 } = require('./mural');

const TILE = 256;

/** 病害单项经费估算（元） */
const DISEASE_COST = {
  '起甲': 8000,
  '空鼓': 12000,
  '裂隙': 5000,
  '酥碱': 6500,
  '霉变': 9000,
  '脱落': 15000,
  '划痕': 3000,
};
const DISEASE_TYPES = Object.keys(DISEASE_COST);

const CAVE_DEFS = [
  { id: 'mogao-257', name: '莫高窟 第257窟 · 九色鹿本生', seed: 257, width: 32768, height: 6144 },
  { id: 'mogao-285', name: '莫高窟 第285窟 · 西魏众神图', seed: 285, width: 24576, height: 8192 },
  { id: 'mogao-061', name: '莫高窟 第061窟 · 五台山图',   seed: 61,  width: 40960, height: 5120 },
];

function levelCount(w, h) {
  let levels = 1, lw = w, lh = h;
  while (lw > TILE || lh > TILE) { lw = Math.ceil(lw / 2); lh = Math.ceil(lh / 2); levels++; }
  return levels;
}

/** 生成某洞窟某一修订层的病害清册 */
function genRevision(cave, rev) {
  const rnd = mulberry32(cave.seed * 7919 + rev * 104729);
  const items = [];
  const baseCount = 40 + (cave.seed % 3) * 8;
  const total = baseCount + (rev - 1) * 6; // 每升一层多 6 处
  const margin = 400;
  for (let i = 0; i < total; i++) {
    const w = 80 + Math.floor(rnd() * 520);
    const h = 60 + Math.floor(rnd() * 380);
    const x = Math.floor(margin + rnd() * (cave.width - w - margin * 2));
    const y = Math.floor(margin + rnd() * (cave.height - h - margin * 2));
    const type = DISEASE_TYPES[Math.floor(rnd() * DISEASE_TYPES.length)];
    items.push({
      id: `d-${String(i + 1).padStart(3, '0')}`,
      type,
      rect: [x, y, w, h], // 壁画原始坐标（0 级像素）
      note: `${type}·第${rev}次普查记录`,
      sinceRev: rev,
    });
  }
  // 第 3 层起：撤下最早两处（模拟修复核销），并修订三处范围
  if (rev >= 3) items.splice(0, 2);
  if (rev >= 2) {
    for (const it of items.slice(4, 7)) {
      it.rect[2] = Math.round(it.rect[2] * 0.9);
      it.rect[3] = Math.round(it.rect[3] * 0.9);
      it.note += '（范围复核收边）';
    }
  }
  return items;
}

function seedStore() {
  const caves = new Map();
  for (const def of CAVE_DEFS) {
    const revisions = [];
    for (let rev = 1; rev <= 3; rev++) revisions.push({ revision: rev, items: genRevision(def, rev) });
    caves.set(def.id, {
      ...def,
      tileSize: TILE,
      levels: levelCount(def.width, def.height),
      ledger: {
        revision: 3, // 现行版号
        revisions,   // 全部历史修订层，供回溯
      },
    });
  }
  return {
    caves,
    budget: { year: 2026, total: 1_000_000, used: 0 }, // 文保年度经费（元）
    window: { defaultOpen: true, overrides: {} },      // 立项窗口：全局开关 + 分窟覆盖
    projects: [],                                      // 立项单
    projectSeq: 1,
  };
}

module.exports = { seedStore, DISEASE_COST, TILE };
