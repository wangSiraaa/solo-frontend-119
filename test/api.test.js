'use strict';
/**
 * 立项服务轨验收：升版签批 / 滞后旧读对照 / 闭窗退单 / 经费耗尽退单 /
 * 邻窟照常过批 / 首笔立项单原样封存。另附账簿回溯与瓦片口基本校验。
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 8391;
const BASE = `http://localhost:${PORT}`;
let proc;

async function api(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON（如 PNG） */ }
  return { status: res.status, json, res };
}

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js'), '--port', String(PORT)], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/caves'); return; }
    catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('服务未能启动');
});

after(() => { proc && proc.kill(); });

test('洞窟名录与初始病害账簿已由启服合成', async () => {
  const { json } = await api('GET', '/api/caves');
  assert.equal(json.caves.length, 3);
  const c = json.caves[0];
  assert.ok(c.width > 10000 && c.levels >= 7 && c.revision === 3 && c.diseaseCount > 0);
});

test('瓦片即时合成：合法块 200 PNG，越界块 404', async () => {
  const ok = await fetch(`${BASE}/api/caves/mogao-257/tiles/0/0/0.png`);
  assert.equal(ok.status, 200);
  const buf = Buffer.from(await ok.arrayBuffer());
  assert.equal(buf[0], 137); assert.equal(buf[1], 80); // PNG 签名
  const bad = await api('GET', '/api/caves/mogao-257/tiles/9/0/0.png');
  assert.equal(bad.status, 404);
});

test('病害回溯：历史层与现行层各归各，互不串层', async () => {
  const cur = await api('GET', '/api/caves/mogao-257/annotations');
  const old = await api('GET', '/api/caves/mogao-257/annotations?rev=1');
  assert.equal(cur.json.revision, 3);
  assert.equal(old.json.revision, 1);
  assert.notEqual(cur.json.items.length, old.json.items.length);
  const ids1 = new Set(old.json.items.map((i) => i.id));
  assert.ok(cur.json.items.some((i) => !ids1.has(i.id)), '现行层应有旧层没有的新病害');
  const missing = await api('GET', '/api/caves/mogao-257/annotations?rev=99');
  assert.equal(missing.status, 404);
});

test('滞后旧读对照：按旧版送审即退回并告知现行版号', async () => {
  const cur = await api('GET', '/api/caves/mogao-257/annotations');
  const ids = cur.json.items.slice(0, 3).map((i) => i.id);
  const r = await api('POST', '/api/projects', { caveId: 'mogao-257', items: ids, revision: 2 });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'stale_revision');
  assert.equal(r.json.current, 3);
});

test('首笔立项批复 → 清册升版 → 按新版续签', async () => {
  const cur = await api('GET', '/api/caves/mogao-257/annotations');
  const ids = cur.json.items.slice(0, 4).map((i) => i.id);
  const created = await api('POST', '/api/projects', { caveId: 'mogao-257', items: ids, revision: cur.json.revision });
  assert.equal(created.status, 201);
  assert.equal(created.json.status, 'approved');
  assert.equal(created.json.id, 1, '首笔立项单');
  assert.ok(created.json.cost > 0);

  const budgetAfterCreate = (await api('GET', '/api/budget')).json;
  assert.equal(budgetAfterCreate.used, created.json.cost);

  // 清册升版
  const up = await api('POST', '/api/admin/caves/mogao-257/ledger/upgrade');
  assert.equal(up.json.revision, 4);

  // 按新版续签批复
  const renewed = await api('POST', '/api/projects/1/renew', { revision: 4 });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.json.revision, 4);
  assert.ok(renewed.json.history.some((h) => h.action === 'renew' && h.revision === 4));

  // 续签时版号滞后同样退回
  const stale = await api('POST', '/api/projects/1/renew', { revision: 3 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, 'stale_revision');
});

test('首笔立项单归档后终身只读，回验原样封存', async () => {
  const arch = await api('POST', '/api/projects/1/archive');
  assert.equal(arch.status, 200);
  assert.equal(arch.json.archived, true);
  const snapshot = (await api('GET', '/api/projects/1')).json;

  // 归档后任何改写一律驳回
  const renew = await api('POST', '/api/projects/1/renew', { revision: 4 });
  assert.equal(renew.status, 409);
  assert.equal(renew.json.error, 'archived_readonly');
  const again = await api('POST', '/api/projects/1/archive');
  assert.equal(again.status, 409);

  const after = (await api('GET', '/api/projects/1')).json;
  assert.deepEqual(after, snapshot, '首笔立项单须原样封存');
});

test('窗口落锁当即驳回，相邻开窗洞窟照旧批复', async () => {
  // 落锁 285 窟
  await api('POST', '/api/admin/window', { caveId: 'mogao-285', open: false });
  const b = await api('GET', '/api/caves/mogao-285/annotations');
  const r = await api('POST', '/api/projects', {
    caveId: 'mogao-285', items: b.json.items.slice(0, 2).map((i) => i.id), revision: b.json.revision,
  });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'window_closed');

  // 相邻 061 窟窗口照开、经费富余 → 照旧批复
  const c = await api('GET', '/api/caves/mogao-061/annotations');
  const ok = await api('POST', '/api/projects', {
    caveId: 'mogao-061', items: c.json.items.slice(0, 2).map((i) => i.id), revision: c.json.revision,
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.status, 'approved');
});

test('经费触底当即驳回，余额账分毫不差', async () => {
  const budget = (await api('GET', '/api/budget')).json;
  // 把余额压到 1000 元（任一处病害都立不起）
  await api('POST', '/api/admin/budget', { total: budget.used + 1000 });
  const c = await api('GET', '/api/caves/mogao-061/annotations');
  const r = await api('POST', '/api/projects', {
    caveId: 'mogao-061', items: c.json.items.slice(0, 3).map((i) => i.id), revision: c.json.revision,
  });
  assert.equal(r.status, 402);
  assert.equal(r.json.error, 'budget_exhausted');
  assert.equal(r.json.balance, 1000);
  // 驳回不核销经费
  const after = (await api('GET', '/api/budget')).json;
  assert.equal(after.balance, 1000);
});

test('叠绘补录病害写入现行层', async () => {
  const before = await api('GET', '/api/caves/mogao-285/annotations');
  const r = await api('POST', '/api/caves/mogao-285/annotations', {
    type: '起甲', rect: [1200, 800, 300, 200], note: '验收补录',
  });
  assert.equal(r.status, 201);
  const afterCur = await api('GET', '/api/caves/mogao-285/annotations');
  assert.equal(afterCur.json.items.length, before.json.items.length + 1);
  assert.ok(afterCur.json.items.some((i) => i.note === '验收补录'));
});
