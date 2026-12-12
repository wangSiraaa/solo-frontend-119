'use strict';
/**
 * 启服脚本：即时合成洞窟瓦片影像与初始病害账簿，启动本地独立服务。
 *   node server/index.js [--port 8321] [--seed-only]
 * 全程纯 Node 标准库；瓦片只驻内存 LRU，不落盘、不写运行缓存。
 */
const http = require('http');
const path = require('path');
const { seedStore, TILE } = require('./seed');
const { createApi, sendJson } = require('./routes');
const { createStatic } = require('./static');
const { paintTile } = require('./mural');
const { encodePNG } = require('./png');

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const PORT = Number(process.env.PORT || argOf('--port', 8321));
const SEED_ONLY = args.includes('--seed-only');
// 验收轨道可注入瓦片响应时延（模拟真实影像库取流），日常为 0
const TILE_LATENCY = Number(process.env.MOGAO_TILE_LATENCY || 0);

// ---- 1. 启服即合成：洞窟名录 + 初始病害账簿（含历史修订层）+ 经费 + 窗口 ----
const store = seedStore();

// ---- 2. 瓦片即时合成 + 内存 LRU（容量封顶，防只涨不消）----
const TILE_CACHE_MAX = 512;
const tileCache = new Map(); // key -> {png, bytes}

function tileHandler(cave, z, x, y, res) {
  const maxLevel = cave.levels - 1;
  const scale = 2 ** z;
  const tilesX = Math.ceil(cave.width / (TILE * scale));
  const tilesY = Math.ceil(cave.height / (TILE * scale));
  if (z < 0 || z > maxLevel || x < 0 || y < 0 || x >= tilesX || y >= tilesY) {
    return sendJson(res, 404, { error: 'tile_out_of_range', z, x, y, tilesX, tilesY });
  }
  const key = `${cave.id}/${z}/${x}/${y}`;
  let entry = tileCache.get(key);
  if (!entry) {
    const rgb = paintTile(cave.seed, z, x, y, TILE);
    const png = encodePNG(TILE, TILE, rgb);
    entry = { png, bytes: png.length };
    tileCache.set(key, entry);
    if (tileCache.size > TILE_CACHE_MAX) {
      // LRU：Map 迭代序即插入序，淘汰最旧
      const oldest = tileCache.keys().next().value;
      tileCache.delete(oldest);
    }
  } else {
    // 触活：重插到队尾
    tileCache.delete(key);
    tileCache.set(key, entry);
  }
  const send = () => {
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': entry.png.length,
      'Cache-Control': 'public, max-age=86400, immutable',
      'X-Tile-Key': key,
    });
    res.end(entry.png);
  };
  if (TILE_LATENCY > 0) setTimeout(send, TILE_LATENCY);
  else send();
}

// ---- 3. 路由装配 ----
const api = createApi(store, tileHandler);
const serveStatic = createStatic(path.join(__dirname, '..', 'public'));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const hit = await api(req, res, url);
    if (!hit) sendJson(res, 404, { error: 'not_found', path: url.pathname });
    return;
  }
  if (!serveStatic(req, res, url)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
});

if (SEED_ONLY) {
  // 仅合成种子数据并自检退出（供验收脚本核对初始账簿）
  const caves = [...store.caves.values()].map((c) => ({
    id: c.id, size: `${c.width}x${c.height}`, levels: c.levels,
    revision: c.ledger.revision,
    revisions: c.ledger.revisions.map((r) => ({ rev: r.revision, count: r.items.length })),
  }));
  console.log(JSON.stringify({ ok: true, caves, budget: store.budget, window: store.window }, null, 2));
  process.exit(0);
}

server.listen(PORT, () => {
  console.log(`[mogao] 壁画长卷审阅服务已启动  http://localhost:${PORT}`);
  console.log(`[mogao] 洞窟 ${store.caves.size} 座 · 病害账簿已合成 · 经费 ${store.budget.year} 年度 ${store.budget.total} 元`);
});

module.exports = { server, store };
