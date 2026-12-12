/* 旧版阅图页（仅用于实机交互轨重演故障）：
 *  - 高密图块与矢量标注统统堆进渲染主线程同步解码重画 → 帧率骤跌
 *  - 标注层使用滞后变换（300ms 才追一次视口）→ 标框滞后飘散
 *  - 图块只进不出、从不作废 → 旧块滞留、内存只涨不消
 * 切勿在新流程中复用本文件任何写法。
 */

export async function boot({ caveId, debug }) {
  const $ = (id) => document.getElementById(id);
  const meta = await (await fetch(`/api/caves/${caveId}`)).json();
  $('wb-title').textContent = meta.name + '（旧版）';
  const ann = await (await fetch(`/api/caves/${caveId}/annotations`)).json();

  const canvas = $('stage');
  const ctx = canvas.getContext('2d', { alpha: false });
  const ts = meta.tileSize;

  const view = { cx: meta.width / 2, cy: meta.height / 2, scale: 0 };
  view.scale = Math.min(innerWidth / meta.width, innerHeight / meta.height);

  // 滞后变换：旧页标注层每 300ms 才追一次视口 —— 漂移根源
  const lagView = { ...view };
  setInterval(() => { lagView.cx = view.cx; lagView.cy = view.cy; lagView.scale = view.scale; }, 300);

  // 无界图块仓：只进不出
  const tiles = new Map();
  const allImgs = []; // 旧页连 Image 对象都攥着不放，泄漏到底
  let loaded = 0;
  const pendingProcess = []; // 已到图、等待主线同步解码的队列

  const frameTimes = [];
  const frameGaps = [];
  let lastTs = 0;
  let dirty = true;
  const invalidate = () => { dirty = true; };

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    invalidate();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  function needTiles() {
    const z = Math.max(0, Math.min(meta.levels - 1, Math.round(-Math.log2(view.scale))));
    const tileWall = ts * 2 ** z;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const x1 = view.cx - cw / 2 / view.scale, x2 = view.cx + cw / 2 / view.scale;
    const y1 = view.cy - ch / 2 / view.scale, y2 = view.cy + ch / 2 / view.scale;
    const tilesX = Math.ceil(meta.width / tileWall), tilesY = Math.ceil(meta.height / tileWall);
    const out = [];
    for (let ty = Math.max(0, Math.floor(y1 / tileWall)); ty <= Math.min(tilesY - 1, Math.floor(y2 / tileWall)); ty++) {
      for (let tx = Math.max(0, Math.floor(x1 / tileWall)); tx <= Math.min(tilesX - 1, Math.floor(x2 / tileWall)); tx++) {
        out.push([z, tx, ty]);
      }
    }
    return out;
  }

  function requestTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (tiles.has(key)) return;
    tiles.set(key, null); // 占位，但永不清理
    const img = new Image();
    allImgs.push(img); // 永不释放
    img.onload = () => { pendingProcess.push([key, img]); invalidate(); };
    img.src = `/api/caves/${caveId}/tiles/${z}/${x}/${y}.png`;
  }

  // 旧架构：图块解码与重画统统堆在渲染主线程的帧里同步做
  function syncDecodePending() {
    while (pendingProcess.length) {
      const [key, img] = pendingProcess.shift();
      const off = document.createElement('canvas');
      off.width = off.height = ts * 2; // 旧页还放大重采样，开销翻倍
      const octx = off.getContext('2d');
      octx.drawImage(img, 0, 0, ts * 2, ts * 2);
      const data = octx.getImageData(0, 0, ts * 2, ts * 2); // 同步回读，阻塞主线
      const px = data.data;
      for (let i = 0; i < px.length; i += 4) {
        const n = (px[i] * 7 + px[i + 1] * 3) % 5; // 无谓的逐像素运算
        px[i] = px[i] + n; px[i + 1] = px[i + 1] + n; px[i + 2] = px[i + 2] + n;
      }
      octx.putImageData(data, 0, 0);
      tiles.set(key, off);
      loaded++;
    }
  }

  function frame() {
    requestAnimationFrame(frame);
    if (!dirty) return;
    dirty = false;
    const t0 = performance.now();
    if (lastTs) frameGaps.push(t0 - lastTs);
    lastTs = t0;
    if (frameGaps.length > 4096) frameGaps.shift();

    syncDecodePending(); // 帧内同步解码：旧页掉帧元凶

    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#14100d';
    ctx.fillRect(0, 0, cw, ch);

    const z = Math.max(0, Math.min(meta.levels - 1, Math.round(-Math.log2(view.scale))));
    const tileWall = ts * 2 ** z;
    for (const [tz, tx, ty] of needTiles()) {
      const key = `${tz}/${tx}/${ty}`;
      const t = tiles.get(key);
      if (t === null || t === undefined) { if (t === undefined) requestTile(tz, tx, ty); continue; }
      const dx = (tx * tileWall - view.cx) * view.scale + cw / 2;
      const dy = (ty * tileWall - view.cy) * view.scale + ch / 2;
      ctx.drawImage(t, dx, dy, tileWall * view.scale, tileWall * view.scale);
    }

    // 标注：用滞后变换绘制 —— 拖动时标框追不上画面
    for (const it of ann.items) {
      const r = it.rect;
      const sx = (r[0] - lagView.cx) * lagView.scale + cw / 2;
      const sy = (r[1] - lagView.cy) * lagView.scale + ch / 2;
      ctx.strokeStyle = '#e0a040';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(sx, sy, r[2] * lagView.scale, r[3] * lagView.scale);
      if (debug) drawn.set(it.id, [sx, sy, r[2] * lagView.scale, r[3] * lagView.scale]);
    }

    const dt = performance.now() - t0;
    frameTimes.push(dt);
    if (frameTimes.length > 4096) frameTimes.shift();
  }

  const drawn = new Map();

  // 交互
  let pan = null;
  canvas.addEventListener('pointerdown', (e) => { pan = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!pan) return;
    view.cx -= (e.clientX - pan.x) / view.scale;
    view.cy -= (e.clientY - pan.y) / view.scale;
    pan = { x: e.clientX, y: e.clientY };
    invalidate();
  });
  canvas.addEventListener('pointerup', () => { pan = null; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const f = Math.pow(1.0018, -e.deltaY);
    view.scale = Math.max(0.0001, Math.min(6, view.scale * f));
    invalidate();
  }, { passive: false });

  requestAnimationFrame(frame);

  if (debug) {
    window.__mogao = {
      ready: true,
      legacy: true,
      getView: () => ({ ...view }),
      stats: () => {
        const arr = [...frameTimes].sort((a, b) => a - b);
        const gaps = [...frameGaps].sort((a, b) => a - b);
        return {
          frames: arr.length,
          p95: arr.length ? arr[Math.floor(arr.length * 0.95)] : 0,
          gapP95: gaps.length ? gaps[Math.floor(gaps.length * 0.95)] : 0,
          longFrames: arr.filter((v) => v > 16.5).length,
        };
      },
      cacheStats: () => ({ tiles: tiles.size, ready: loaded, bytes: 0, evicted: 0 }),
      schedStats: () => ({ aborted: 0, inflight: 0, queued: 0, loaded }),
      drawnRect: (id) => drawn.get(id) || null,
      expectedRect: (id) => {
        const it = ann.items.find((x) => x.id === id);
        if (!it) return null;
        const cw = canvas.clientWidth, ch = canvas.clientHeight;
        return [(it.rect[0] - view.cx) * view.scale + cw / 2,
                (it.rect[1] - view.cy) * view.scale + ch / 2,
                it.rect[2] * view.scale, it.rect[3] * view.scale];
      },
      visibleIds: () => [...drawn.keys()],
      resetStats: () => { frameTimes.length = 0; frameGaps.length = 0; lastTs = 0; },
    };
  }
}
