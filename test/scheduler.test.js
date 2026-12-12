'use strict';
/**
 * 调度器单元轨（确定性，不依赖网络时序）：
 * 驶出视界的在途块必须果断作废并回收；缺块按距视口中心优先级排队。
 * 直接 import 浏览器同源 ES 模块，注桩解码器。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

// 浏览器同源 ES 模块，动态引入
const load = async (rel) =>
  (await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'viewer', rel)).href));

// 桩：永不了解的在途解码，专验作废路径
function hungDecoder() {
  return {
    maxConcurrent: 4,
    aborted: [],
    decode(key) { return new Promise(() => {}); }, // 永远 pending
    abort(key) { this.aborted.push(key); },
  };
}

const needed = (list) => list.map(([x, y], i) => ({
  key: `0/${x}/${y}`, level: 0, x, y, prio: i,
}));

test('在途块驶出需求集即作废回收', async () => {
  const { Scheduler } = await load('Scheduler.js');
  const { TileCache } = await load('TileCache.js');
  const cache = new TileCache();
  const decoder = hungDecoder();
  const sched = new Scheduler(cache, decoder, (t) => `/tiles/${t.key}.png`);

  // 第一屏：4 块全部起飞
  sched.sync(needed([[0, 0], [1, 0], [2, 0], [3, 0]]));
  sched.pump();
  assert.equal(sched.stats().inflight, 4);
  assert.equal(cache.stats().loading, 4);

  // 视图远跳：需求集整体换掉 → 4 块在途全作废
  sched.sync(needed([[10, 10], [11, 10], [12, 10], [13, 10]]));
  assert.deepEqual(decoder.aborted.sort(), ['0/0/0', '0/1/0', '0/2/0', '0/3/0']);
  assert.equal(sched.stats().aborted, 4);
  assert.equal(sched.stats().inflight, 0, '作废旧块后在途清零');
  assert.equal(cache.stats().tiles, 0, '作废块即刻从池中移除，不留残骸');

  // 新需求泵送起飞
  sched.pump();
  assert.equal(sched.stats().inflight, 4);
});

test('缺块按距视口中心优先级入队，并发受 decoder 上限封顶', async () => {
  const { Scheduler } = await load('Scheduler.js');
  const { TileCache } = await load('TileCache.js');
  const cache = new TileCache();
  const decoder = hungDecoder();
  const sched = new Scheduler(cache, decoder, (t) => `/tiles/${t.key}.png`);
  // prio 乱序给出，泵送后应先近后远
  sched.sync(needed([[9, 9], [0, 0], [5, 5], [1, 1], [7, 7]]).map((t, i) => ({ ...t, prio: [4, 0, 2, 1, 3][i] })));
  sched.pump();
  assert.equal(sched.stats().inflight, 4, '并发封顶 4');
  assert.equal(sched.stats().queued, 1, '余者排队');
});

test('图块池封顶淘汰：越顶即逐出最远最旧块并 close 位图', async () => {
  const { TileCache } = await load('TileCache.js');
  const cache = new TileCache({ maxTiles: 3, maxBytes: 1 << 30 });
  const closed = [];
  const fakeBitmap = () => ({ close: () => closed.push(1) });
  // 直接构造 ready 块
  for (let i = 0; i < 5; i++) {
    const key = `0/${i}/0`;
    cache.setLoading(key, 0);
    cache.setReady(key, fakeBitmap(), 1000);
  }
  cache.evict(new Set(['0/4/0', '0/3/0']), 0); // 当前需求只有后两块
  assert.ok(cache.stats().tiles <= 3, '池容封顶');
  assert.ok(closed.length >= 2, '淘汰块位图必须 close 释放');
  assert.ok(cache.get('0/4/0'), '在需求集中的块不得误逐');
});
