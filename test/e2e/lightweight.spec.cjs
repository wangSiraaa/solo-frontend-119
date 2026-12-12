'use strict';
/**
 * 轻载拆包轨：
 *  1. 冷启首页仅呈洞窟名录索引，初载脚本 ≤ 136 KB，绝不偷跑瓦片/标注核心；
 *  2. 点进长卷工作台才动态加载瓦片与标注核心；
 *  3. 六趟高频拖放缩放回溯 + 回收后，堆内存净涨 < 16 MB，交互绘帧 p95 ≤ 16.5 ms。
 * 由工程外执行器注入 { chromium, base, log } 运行。
 */
const assert = require('node:assert/strict');

const CAVE = 'mogao-061';

module.exports = async function lightweightTrack({ chromium, base, log }) {
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--enable-precise-memory-info', '--disable-dev-shm-usage'],
  });

  // ---------- 1. 冷启首页 ----------
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requested = [];
  page.on('request', (r) => requested.push(r.url()));
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const cards = await page.locator('.cave-card').count();
  assert.equal(cards, 3, '首页应呈现三座洞窟名录');
  const scriptBytes = await page.evaluate(() =>
    performance.getEntriesByType('resource')
      .filter((e) => e.initiatorType === 'script')
      .reduce((s, e) => s + (e.transferSize || e.encodedBodySize || 0), 0));
  const viewerLeaked = requested.filter((u) => u.includes('/js/viewer/') || u.includes('/tiles/'));
  log(`  冷启脚本 ${(scriptBytes / 1024).toFixed(1)} KB · 名录 ${cards} 条 · 核心泄漏请求 ${viewerLeaked.length} 个`);
  assert.ok(scriptBytes <= 136 * 1024, `初载脚本超顶: ${scriptBytes}`);
  assert.equal(viewerLeaked.length, 0, '冷启首页不得加载瓦片与标注核心');

  // ---------- 2. 点进工作台，核心动态加载 ----------
  await page.click('.cave-card:nth-child(3)'); // 061 五台山图
  await page.waitForURL('**/workbench.html**');
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((e) => e.name.includes('/js/viewer/Viewer.js')),
    null, { timeout: 15000 });
  const coreLoaded = requested.filter((u) => u.includes('/js/viewer/'));
  assert.ok(coreLoaded.some((u) => u.includes('Viewer.js')), '进台后才加载渲染内核');
  assert.ok(coreLoaded.some((u) => u.includes('AnnotationLayer.js')), '进台后才加载标注核心');
  log(`  进台后动态加载核心模块 ${coreLoaded.length} 个 ✓`);
  // 挂上调试面（验收探针），同页续测
  await page.goto(page.url() + '&debug=1', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__mogao && window.__mogao.ready, null, { timeout: 15000 });

  // ---------- 3. 六趟高频拖放缩放回溯 + 回收 ----------
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  const gc = async () => { await cdp.send('HeapProfiler.collectGarbage'); };
  const heap = () => page.evaluate(() => performance.memory.usedJSHeapSize);

  // 热身：首屏图块落定
  await page.waitForFunction(() => {
    const s = window.__mogao.schedStats();
    return s.inflight === 0 && s.queued === 0;
  }, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(500);
  await gc(); await page.waitForTimeout(200); await gc();
  const heapBefore = await heap();
  await page.evaluate(() => window.__mogao.resetStats());

  const revs = await page.evaluate((c) =>
    fetch(`/api/caves/${c}/annotations/revisions`).then((r) => r.json()), CAVE);
  const oldRev = revs.revisions[0].revision;

  for (let round = 0; round < 6; round++) {
    // 高频拖放
    const dx = [560, -480, 640, -520, 700, -600][round];
    await page.mouse.move(640, 400);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(640 + dx * i / 12, 400 + (round % 2 ? 90 : -70) * i / 12);
    await page.mouse.up();
    // 连续急滚缩放（先归位指针，滚轮按落点派发）
    await page.mouse.move(640, 400);
    for (let i = 0; i < 7; i++) await page.mouse.wheel(0, -200);
    for (let i = 0; i < 7; i++) await page.mouse.wheel(0, 200);
    // 病害层回溯往返
    await page.evaluate((rv) => window.__mogao.showRevision(rv, false), oldRev);
    await page.waitForTimeout(120);
    await page.evaluate((rv) => window.__mogao.showRevision(rv, true), revs.current);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(400);
  await gc(); await page.waitForTimeout(200); await gc(); await page.waitForTimeout(200);
  const heapAfter = await heap();

  const stats = await page.evaluate(() => window.__mogao.stats());
  const cache = await page.evaluate(() => window.__mogao.cacheStats());
  const sched = await page.evaluate(() => window.__mogao.schedStats());
  const growthMB = (heapAfter - heapBefore) / 1048576;
  log(`  六趟后: 堆净涨 ${growthMB.toFixed(2)} MB · 帧时 p95 ${stats.p95.toFixed(2)} ms · ` +
      `池 ${cache.tiles} 块 · 淘汰 ${cache.evicted} · 作废 ${sched.aborted}`);
  assert.ok(growthMB < 16, `堆内存净涨超顶: ${growthMB.toFixed(2)} MB`);
  assert.ok(stats.p95 <= 16.5, `交互绘帧 p95 超顶: ${stats.p95.toFixed(2)} ms`);
  assert.ok(cache.tiles <= 280, '图块池应封顶');

  await browser.close();
  log('轻载拆包轨通过');
};
