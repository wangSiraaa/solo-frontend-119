'use strict';
/**
 * API 路由：洞窟名录 / 瓦片影像 / 病害账簿（含历史层）/ 修复立项 / 经费 / 立项窗口。
 * 立项规矩：
 *  - 窗口落锁或经费触底 → 当即驳回；
 *  - 相邻窟窗口照开、经费富余 → 照旧批复；
 *  - 病害清册升版后按新版续签批复（补差价核验经费）；
 *  - 已归档立项单终身只读禁改，首笔归档单回验须原样封存。
 */
const { DISEASE_COST } = require('./seed');

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

function clone(o) { return JSON.parse(JSON.stringify(o)); }

function deepFreeze(o) {
  Object.freeze(o);
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return o;
}

function createApi(store, tileHandler) {
  const windowOpenFor = (caveId) =>
    caveId in store.window.overrides ? store.window.overrides[caveId] : store.window.defaultOpen;

  const balance = () => store.budget.total - store.budget.used;

  const ledgerOf = (cave) => cave.ledger;

  function currentItems(cave) {
    return ledgerOf(cave).revisions.find((r) => r.revision === ledgerOf(cave).revision).items;
  }

  function costOfItems(cave, itemIds) {
    const cur = currentItems(cave);
    const byId = new Map(cur.map((it) => [it.id, it]));
    const items = [];
    for (const id of itemIds) {
      const it = byId.get(id);
      if (!it) return { error: `病害项不存在于现行清册: ${id}` };
      items.push(it);
    }
    const cost = items.reduce((s, it) => s + (DISEASE_COST[it.type] || 5000), 0);
    return { items, cost };
  }

  function publicCave(c) {
    return {
      id: c.id, name: c.name, width: c.width, height: c.height,
      tileSize: c.tileSize, levels: c.levels,
      revision: c.ledger.revision,
      diseaseCount: currentItems(c).length,
    };
  }

  function publicProject(p) {
    // 已归档单只回快照，保证原样封存
    const src = p.archived ? p.snapshot : p;
    return {
      id: p.id, caveId: src.caveId, revision: src.revision, items: clone(src.items),
      cost: src.cost, status: src.status, archived: p.archived,
      createdAt: src.createdAt, updatedAt: p.archived ? p.snapshot.updatedAt : src.updatedAt,
      history: clone(src.history),
    };
  }

  const routes = [
    // ---- 洞窟名录索引（冷启首页唯一数据口）----
    ['GET', /^\/api\/caves$/, (req, res) => {
      sendJson(res, 200, { caves: [...store.caves.values()].map(publicCave) });
    }],

    ['GET', /^\/api\/caves\/([\w-]+)$/, (req, res, m) => {
      const cave = store.caves.get(m[1]);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      sendJson(res, 200, publicCave(cave));
    }],

    // ---- 病害账簿：现行层 + 任意历史修订层（回溯）----
    ['GET', /^\/api\/caves\/([\w-]+)\/annotations$/, (req, res, m, url) => {
      const cave = store.caves.get(m[1]);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      const revQ = url.searchParams.get('rev');
      const rev = revQ == null ? ledgerOf(cave).revision : Number(revQ);
      const layer = ledgerOf(cave).revisions.find((r) => r.revision === rev);
      if (!layer) return sendJson(res, 404, { error: 'revision_not_found', current: ledgerOf(cave).revision });
      sendJson(res, 200, { caveId: cave.id, revision: rev, current: ledgerOf(cave).revision, items: layer.items });
    }],

    ['GET', /^\/api\/caves\/([\w-]+)\/annotations\/revisions$/, (req, res, m) => {
      const cave = store.caves.get(m[1]);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      sendJson(res, 200, {
        caveId: cave.id,
        current: ledgerOf(cave).revision,
        revisions: ledgerOf(cave).revisions.map((r) => ({ revision: r.revision, count: r.items.length })),
      });
    }],

    // 叠绘新病害（写入现行层）
    ['POST', /^\/api\/caves\/([\w-]+)\/annotations$/, async (req, res, m) => {
      const cave = store.caves.get(m[1]);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      const body = await readBody(req);
      const { type, rect, note } = body;
      if (!DISEASE_COST[type]) return sendJson(res, 400, { error: 'bad_type' });
      if (!Array.isArray(rect) || rect.length !== 4 || rect.some((v) => !Number.isFinite(v))) {
        return sendJson(res, 400, { error: 'bad_rect' });
      }
      const cur = ledgerOf(cave).revisions.find((r) => r.revision === ledgerOf(cave).revision);
      const id = `d-${String(cur.items.length + 1).padStart(3, '0')}-${Date.now().toString(36)}`;
      const item = { id, type, rect: rect.map(Math.round), note: note || `${type}·审阅台补录`, sinceRev: ledgerOf(cave).revision };
      cur.items.push(item);
      sendJson(res, 201, { item, revision: ledgerOf(cave).revision });
    }],

    // ---- 瓦片影像（即时合成）----
    ['GET', /^\/api\/caves\/([\w-]+)\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/, (req, res, m) => {
      const cave = store.caves.get(m[1]);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      tileHandler(cave, Number(m[2]), Number(m[3]), Number(m[4]), res);
    }],

    // ---- 经费与立项窗口 ----
    ['GET', /^\/api\/budget$/, (req, res) => {
      sendJson(res, 200, { ...store.budget, balance: balance() });
    }],

    ['GET', /^\/api\/window$/, (req, res) => {
      sendJson(res, 200, store.window);
    }],

    // 管理口：经费 / 窗口 / 清册升版（本地工具，供所内调度与验收脚本使用）
    ['POST', /^\/api\/admin\/budget$/, async (req, res) => {
      const body = await readBody(req);
      if (Number.isFinite(body.total)) store.budget.total = body.total;
      if (Number.isFinite(body.used)) store.budget.used = body.used;
      sendJson(res, 200, { ...store.budget, balance: balance() });
    }],

    ['POST', /^\/api\/admin\/window$/, async (req, res) => {
      const body = await readBody(req);
      if (typeof body.open !== 'boolean') return sendJson(res, 400, { error: 'bad_open' });
      if (body.caveId) {
        if (!store.caves.has(body.caveId)) return sendJson(res, 404, { error: 'cave_not_found' });
        store.window.overrides[body.caveId] = body.open;
      } else {
        store.window.defaultOpen = body.open;
        store.window.overrides = {};
      }
      sendJson(res, 200, store.window);
    }],

    // 病害清册升版：以现行层为底，确定性增补，版号 +1
    ['POST', /^\/api\/admin\/caves\/([\w-]+)\/ledger\/upgrade$/, (req, res, m) => {
      const cave = store.caves.get(m[1]);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      const ledger = ledgerOf(cave);
      const nextRev = ledger.revision + 1;
      // 复用确定性随机源：同一洞窟同一层，结果可复现
      const { mulberry32 } = require('./mural');
      const rnd = mulberry32(cave.seed * 7919 + nextRev * 104729);
      const prev = currentItems(cave);
      const items = clone(prev);
      const addN = 4 + (nextRev % 3);
      for (let i = 0; i < addN; i++) {
        const w = 90 + Math.floor(rnd() * 400), h = 70 + Math.floor(rnd() * 300);
        items.push({
          id: `d-r${nextRev}-${String(i + 1).padStart(2, '0')}`,
          type: ['起甲', '空鼓', '裂隙', '酥碱'][Math.floor(rnd() * 4)],
          rect: [
            Math.floor(400 + rnd() * (cave.width - w - 800)),
            Math.floor(400 + rnd() * (cave.height - h - 800)),
            w, h,
          ],
          note: `第${nextRev}次复查新增`,
          sinceRev: nextRev,
        });
      }
      ledger.revision = nextRev;
      ledger.revisions.push({ revision: nextRev, items });
      sendJson(res, 200, { caveId: cave.id, revision: nextRev, count: items.length });
    }],

    // ---- 修复立项 ----
    ['POST', /^\/api\/projects$/, async (req, res) => {
      const body = await readBody(req);
      const { caveId, items: itemIds, revision } = body;
      const cave = store.caves.get(caveId);
      if (!cave) return sendJson(res, 404, { error: 'cave_not_found' });
      if (!Array.isArray(itemIds) || itemIds.length === 0) return sendJson(res, 400, { error: 'empty_items' });
      // 滞后旧读：送审版号落后于现行清册 → 退回重读
      if (revision !== ledgerOf(cave).revision) {
        return sendJson(res, 409, { error: 'stale_revision', current: ledgerOf(cave).revision, got: revision });
      }
      // 窗口落锁 → 当即驳回
      if (!windowOpenFor(caveId)) return sendJson(res, 409, { error: 'window_closed', caveId });
      const priced = costOfItems(cave, itemIds);
      if (priced.error) return sendJson(res, 400, { error: 'bad_item', detail: priced.error });
      // 经费触底 → 当即驳回
      if (balance() < priced.cost) {
        return sendJson(res, 402, { error: 'budget_exhausted', balance: balance(), need: priced.cost });
      }
      const now = new Date().toISOString();
      const project = {
        id: store.projectSeq++,
        caveId, revision,
        items: clone(priced.items),
        cost: priced.cost,
        status: 'approved',
        archived: false,
        snapshot: null,
        createdAt: now, updatedAt: now,
        history: [{ at: now, action: 'approve', revision, cost: priced.cost }],
      };
      store.budget.used += priced.cost;
      store.projects.push(project);
      sendJson(res, 201, publicProject(project));
    }],

    ['GET', /^\/api\/projects$/, (req, res) => {
      sendJson(res, 200, { projects: store.projects.map(publicProject), balance: balance() });
    }],

    ['GET', /^\/api\/projects\/(\d+)$/, (req, res, m) => {
      const p = store.projects.find((x) => x.id === Number(m[1]));
      if (!p) return sendJson(res, 404, { error: 'project_not_found' });
      sendJson(res, 200, publicProject(p));
    }],

    // 清册升版后续签：按新版重签批复，补差价核销经费
    ['POST', /^\/api\/projects\/(\d+)\/renew$/, async (req, res, m) => {
      const p = store.projects.find((x) => x.id === Number(m[1]));
      if (!p) return sendJson(res, 404, { error: 'project_not_found' });
      if (p.archived) return sendJson(res, 409, { error: 'archived_readonly', id: p.id });
      const cave = store.caves.get(p.caveId);
      const body = await readBody(req);
      const revision = body.revision;
      if (revision !== ledgerOf(cave).revision) {
        return sendJson(res, 409, { error: 'stale_revision', current: ledgerOf(cave).revision, got: revision });
      }
      if (!windowOpenFor(p.caveId)) return sendJson(res, 409, { error: 'window_closed', caveId: p.caveId });
      const priced = costOfItems(cave, p.items.map((it) => it.id));
      if (priced.error) return sendJson(res, 409, { error: 'item_removed_in_new_revision', detail: priced.error });
      const delta = priced.cost - p.cost;
      if (balance() < delta) {
        return sendJson(res, 402, { error: 'budget_exhausted', balance: balance(), need: delta });
      }
      const now = new Date().toISOString();
      store.budget.used += delta;
      p.revision = revision;
      p.items = clone(priced.items);
      p.cost = priced.cost;
      p.updatedAt = now;
      p.history.push({ at: now, action: 'renew', revision, delta, cost: p.cost });
      sendJson(res, 200, publicProject(p));
    }],

    // 归档：终身只读禁改，快照封存
    ['POST', /^\/api\/projects\/(\d+)\/archive$/, (req, res, m) => {
      const p = store.projects.find((x) => x.id === Number(m[1]));
      if (!p) return sendJson(res, 404, { error: 'project_not_found' });
      if (p.archived) return sendJson(res, 409, { error: 'already_archived', id: p.id });
      p.archived = true;
      p.snapshot = deepFreeze(clone({
        caveId: p.caveId, revision: p.revision, items: p.items, cost: p.cost,
        status: p.status, createdAt: p.createdAt, updatedAt: p.updatedAt, history: p.history,
      }));
      sendJson(res, 200, publicProject(p));
    }],
  ];

  return async function handle(req, res, url) {
    for (const [method, re, fn] of routes) {
      if (req.method !== method) continue;
      const m = url.pathname.match(re);
      if (!m) continue;
      try {
        await fn(req, res, m, url);
      } catch (e) {
        sendJson(res, 500, { error: 'internal', detail: String(e && e.message || e) });
      }
      return true;
    }
    return false;
  };
}

module.exports = { createApi, sendJson };
