'use strict';
/**
 * 实机交互轨：
 *  A. 重演旧版主线硬绘 —— 掉帧、标框飘移、旧图块滞留，三宗罪当场坐实；
 *  B. 新版大幅拖拉缩放 —— 帧时达标、病害坐标贴合、作废回收生效、版本退回零串层。
 * 由工程外执行器注入 { chromium, base, log } 运行。
 */
const assert = require('node:assert/strict');

const CAVE = 'mogao-257';

async function openWorkbench(browser, base, query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${base}/workbench.html?cave=${CAVE}&debug=1&${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__mogao && window.__mogao.ready, null, { timeout: 15000 });
  return page;
}

async function settle(page, ms = 700) {
  await page.waitForFunction(() => {
    const m = window.__mogao;
    const s = m.schedStats();
    return s.inflight === 0 && s.queued === 0;
  }, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

/** 一轮高频拖放缩放 */
async function hammerRound(page, round) {
  const cx = 640, cy = 400;
  // 大幅拖拽：方向逐轮换，步幅大、帧间位移猛
  const dirs = [[500, 120], [-620, -80], [300, -260], [-200, 300], [700, 40], [-450, -200]];
  const [dx, dy] = dirs[round % dirs.length];
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 4; i++) await page.mouse.move(cx + dx * i / 4, cy + dy * i / 4);
  await page.mouse.up();
  // 闪扫：单次跳扫近全屏，逼在途块越界作废
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + (round % 2 ? 900 : -900), cy + (round % 2 ? -160 : 160));
  await page.mouse.up();
  // 闪扫后指针已出视口，先归位再滚轮（滚轮事件按指针落点派发的）
  await page.mouse.move(cx, cy);
  // 连续急滚：先猛进后猛退（每滚一格留 60ms，让帧落地——真人急滚也有格间间隔）
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -180); await page.waitForTimeout(60); }
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 180); await page.waitForTimeout(60); }
  // 爆发急缩：整串滚进 → 帧间 30ms 让在途起飞 → 整串滚出，在途块必越界作废
  for (let k = 0; k < 2; k++) {
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -200);
    await page.waitForTimeout(30);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 200);
    await page.waitForTimeout(30);
  }
}

/** 拖动途中采样标框漂移量（实际绘制框 vs 现行变换推算框） */
async function sampleDrift(page) {
  await page.mouse.move(640, 400);
  await page.mouse.down();
  let maxDrift = 0;
  for (let i = 0; i < 8; i++) {
    await page.mouse.move(640 + i * 45, 400 + i * 12);
    const d = await page.evaluate(() => {
      const m = window.__mogao;
      const ids = m.visibleIds();
      if (!ids.length) return 0;
      let worst = 0;
      for (const id of ids.slice(0, 12)) {
        const a = m.drawnRect(id), b = m.expectedRect(id);
        if (!a || !b) continue;
        worst = Math.max(worst, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]),
          Math.abs(a[2] - b[2]), Math.abs(a[3] - b[3]));
      }
      return worst;
    });
    maxDrift = Math.max(maxDrift, d);
  }
  await page.mouse.up();
  return maxDrift;
}

/** 深扫：推进到 z1 深倍率后小步稳扫（每步落定让图块解码完成），
 *  累计独立图块压过池顶，逼出淘汰回收 —— 验证池顶真回收，而非只涨不消 */
async function sweepUntilEvicted(page) {
  for (let i = 0; i < 20; i++) { // 拉到 scale≈0.5（z1）
    const s = await page.evaluate(() => window.__mogao.getView().scale);
    if (s >= 0.45) break;
    await page.mouse.wheel(0, -160);
  }
  // 耙式扫画：14 步一行、左右往返、行间下挪，累计独立图块稳压池顶（>280）
  for (let step = 0; step < 84; step++) {
    const row = Math.floor(step / 14);
    const dir = row % 2 === 0 ? 1 : -1;
    const rowShift = step % 14 === 0 && step > 0;
    const dx = rowShift ? 0 : dir * 520;
    const dy = rowShift ? 400 : 4;
    await page.mouse.move(640, 400);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(640 + dx * i / 8, 400 + dy * i / 8);
    await page.mouse.up();
    await page.waitForTimeout(250); // 落定，让本屏图块入池（时延注入下给足解码窗口）
    if (step % 4 === 3) {
      const evicted = await page.evaluate(() => window.__mogao.cacheStats().evicted);
      if (evicted > 0) return evicted;
    }
  }
  return await page.evaluate(() => window.__mogao.cacheStats().evicted);
}

/** 在途作废逼发器：中倍率（图块屏寸≈230px）下远跳，一跳横跨数块；
 *  跳后恰等一帧让在途起飞，下一跳帧同步时在途块必越界作废 */
async function forceAborts(page) {
  for (let i = 0; i < 24; i++) { // 拉到 scale≈0.5（z1，图块屏寸≈230px）
    const s = await page.evaluate(() => window.__mogao.getView().scale);
    if (s >= 0.42 && s <= 0.8) break;
    await page.mouse.wheel(0, s < 0.42 ? -160 : 160);
    await page.waitForTimeout(40);
  }
  for (let hop = 0; hop < 6; hop++) {
    await page.mouse.move(640, 400);
    await page.mouse.down();
    await page.mouse.move(640 + (hop % 2 ? 980 : -980), 400 + (hop % 3 ? 120 : -120));
    await page.mouse.up();
    // 恰等一帧：本帧已按新视口起飞在途块，下一跳到来时解码必未完成
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const aborted = await page.evaluate(() => window.__mogao.schedStats().aborted);
    if (aborted > 0) return aborted;
  }
  return 0;
}

module.exports = async function interactionTrack({ chromium, base, log }) {
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--enable-precise-memory-info', '--disable-dev-shm-usage'],
  });

  // ---------- A. 重演旧版三宗罪 ----------
  log('A. 旧版主线硬绘重演');
  const legacy = await openWorkbench(browser, base, 'legacy=1');
  await legacy.waitForTimeout(1200); // 等旧页自顾自折腾
  await legacy.evaluate(() => window.__mogao.resetStats());
  for (let r = 0; r < 3; r++) await hammerRound(legacy, r);
  await legacy.waitForTimeout(600);
  const legacyStats = await legacy.evaluate(() => window.__mogao.stats());
  const legacyCache = await legacy.evaluate(() => window.__mogao.cacheStats());
  const legacySched = await legacy.evaluate(() => window.__mogao.schedStats());
  const legacyDrift = await sampleDrift(legacy);
  log(`  旧版帧时 p95=${legacyStats.p95.toFixed(2)}ms 帧间隔 p95=${legacyStats.gapP95.toFixed(2)}ms ` +
      `长帧=${legacyStats.longFrames} 滞留图块=${legacyCache.tiles} 作废=${legacySched.aborted} 漂移=${legacyDrift.toFixed(1)}px`);
  assert.ok(legacyStats.p95 > 16.5 || legacyStats.gapP95 > 33, '旧版应出现可测掉帧');
  assert.ok(legacyDrift > 2, '旧版标框应出现可测漂移');
  assert.equal(legacySched.aborted, 0, '旧版从不在途作废');
  await legacy.close();

  // ---------- B. 新版坐实（两种渲染策略各验一遍）----------
  for (const renderer of ['worker', 'main']) {
    log(`B. 新版坐实（${renderer === 'worker' ? '后台离屏合成' : '主线限额切片'}）`);
    const page = await openWorkbench(browser, base, `renderer=${renderer}`);
    await settle(page);
    await page.evaluate(() => window.__mogao.resetStats());

    for (let r = 0; r < 3; r++) await hammerRound(page, r);
    await settle(page, 300);

    const stats = await page.evaluate(() => window.__mogao.stats());
    const drift = await sampleDrift(page);
    await settle(page, 200);
    let aborted = await page.evaluate(() => window.__mogao.schedStats().aborted);
    if (!aborted) aborted = await forceAborts(page); // 本地解码太快时定向逼发
    const evicted = await sweepUntilEvicted(page);
    await settle(page, 200);
    const cache = await page.evaluate(() => window.__mogao.cacheStats());
    const sched = await page.evaluate(() => window.__mogao.schedStats());
    log(`  帧时 p95=${stats.p95.toFixed(2)}ms 长帧=${stats.longFrames} 漂移=${drift.toFixed(3)}px ` +
        `池=${cache.tiles}块/${(cache.bytes / 1048576).toFixed(1)}MB 淘汰=${cache.evicted} 在途作废=${Math.max(aborted, sched.aborted)}`);
    assert.ok(stats.p95 <= 16.5, `帧时 p95 超标: ${stats.p95}`);
    assert.ok(drift <= 0.5, `标框漂移超标: ${drift}`);
    assert.ok(Math.max(aborted, sched.aborted) > 0, '高速扫画应有在途块作废');
    assert.ok(cache.tiles <= 280, `图块池越顶: ${cache.tiles}`);
    assert.ok(evicted > 0, '图块池应触发淘汰回收');

    // ---- 版本退回零串层 + 视口纹丝不动 ----
    const revs = await page.evaluate((c) =>
      fetch(`/api/caves/${c}/annotations/revisions`).then((r) => r.json()), CAVE);
    const oldRev = revs.revisions[0].revision;
    const oldItems = await page.evaluate((args) =>
      fetch(`/api/caves/${args[0]}/annotations?rev=${args[1]}`).then((r) => r.json()), [CAVE, oldRev]);
    const viewBefore = await page.evaluate(() => window.__mogao.getView());
    await page.evaluate((rv) => window.__mogao.showRevision(rv, false), oldRev);
    await page.waitForTimeout(300);
    const hist = await page.evaluate(() => ({
      view: window.__mogao.getView(),
      historyMode: window.__mogao.historyMode(),
      ids: window.__mogao.annotations.items.map((i) => i.id).sort(),
    }));
    assert.deepEqual(hist.view, viewBefore, '回溯不得挪动视口');
    assert.equal(hist.historyMode, true);
    assert.deepEqual(hist.ids, oldItems.items.map((i) => i.id).sort(), '回溯层必须只含该层病害，零串层');
    // 退回现行层
    await page.evaluate((rv) => window.__mogao.showRevision(rv, true), revs.current);
    const back = await page.evaluate(() => ({
      view: window.__mogao.getView(),
      historyMode: window.__mogao.historyMode(),
    }));
    assert.deepEqual(back.view, viewBefore, '回退全程视口纹丝不动');
    assert.equal(back.historyMode, false);
    log(`  回溯 v${oldRev}→v${revs.current} 零串层、视口不变 ✓`);
    await page.close();
  }

  await browser.close();
  log('实机交互轨通过');
};
