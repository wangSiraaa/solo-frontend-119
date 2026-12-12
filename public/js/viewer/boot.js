/* 工作台装配：取洞窟元数据与现行病害层，接线渲染内核、回溯面板、叠绘与送审 */
import { Viewer } from './Viewer.js';
import { TileCache } from './TileCache.js';
import { Scheduler, WorkerDecoder, MainDecoder } from './Scheduler.js';
import { AnnotationLayer } from './AnnotationLayer.js';

const $ = (id) => document.getElementById(id);

export async function boot({ caveId, renderer, debug }) {
  const meta = await (await fetch(`/api/caves/${caveId}`)).json();
  if (meta.error) { $('wb-title').textContent = '洞窟不存在'; return; }
  $('wb-title').textContent = meta.name;

  const cache = new TileCache();
  const decoder = renderer === 'main'
    ? new MainDecoder()
    : new WorkerDecoder('/js/viewer/worker/tileWorker.js', 3);
  const urlOf = (t) => `/api/caves/${caveId}/tiles/${t.level}/${t.x}/${t.y}.png`;
  const scheduler = new Scheduler(cache, decoder, urlOf);
  const annotations = new AnnotationLayer();
  annotations.debug = debug;

  const canvas = $('stage');
  const viewer = new Viewer(canvas, { cave: meta, scheduler, cache, annotations, debug });

  // ---- 现行病害层 ----
  let currentRev = meta.revision;
  async function loadCurrent() {
    const data = await (await fetch(`/api/caves/${caveId}/annotations`)).json();
    currentRev = data.revision;
    annotations.setItems(data.items, { history: false, revision: data.revision });
    viewer.invalidate();
  }
  await loadCurrent();

  // ---- 模式切换 ----
  const btnPan = $('btn-mode-pan'), btnDraw = $('btn-mode-draw');
  function setMode(m) {
    viewer.mode = m;
    canvas.classList.toggle('annotating', m === 'draw');
    btnPan.classList.toggle('active', m === 'pan');
    btnDraw.classList.toggle('active', m === 'draw');
  }
  btnPan.onclick = () => setMode('pan');
  btnDraw.onclick = () => {
    if (annotations.historyMode) { toast('历史回溯层只读，请先回到现行层'); return; }
    setMode('draw');
  };

  // ---- 叠绘新病害 ----
  const picker = $('type-picker');
  const TYPES = ['起甲', '空鼓', '裂隙', '酥碱', '霉变', '脱落', '划痕'];
  picker.innerHTML = TYPES.map((t) => `<button data-t="${t}">${t}</button>`).join('');
  let pendingRect = null;
  viewer.onDraftDone = (rect, pos) => {
    pendingRect = rect;
    picker.style.left = Math.min(pos.x, innerWidth - 220) + 'px';
    picker.style.top = Math.max(50, pos.y - 40) + 'px';
    picker.classList.add('open');
  };
  picker.addEventListener('click', async (e) => {
    const t = e.target.dataset && e.target.dataset.t;
    if (!t || !pendingRect) return;
    picker.classList.remove('open');
    const res = await fetch(`/api/caves/${caveId}/annotations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: t, rect: pendingRect }),
    });
    const out = await res.json();
    if (out.error) toast('补录失败：' + out.error);
    else { toast(`已补录 ${t} ${out.item.id}`); await loadCurrent(); }
    pendingRect = null;
  });

  // ---- 病害回溯：只还原选定旧层，视口纹丝不动 ----
  const side = $('wb-side'), revList = $('rev-list'), banner = $('hist-banner');
  $('btn-history').onclick = async () => {
    side.classList.toggle('open');
    if (!side.classList.contains('open')) return;
    const data = await (await fetch(`/api/caves/${caveId}/annotations/revisions`)).json();
    revList.innerHTML = '';
    for (const r of [...data.revisions].reverse()) {
      const div = document.createElement('div');
      div.className = 'rev-item' + (r.revision === data.current ? ' current' : '') +
        (r.revision === annotations.revision ? ' viewing' : '');
      div.innerHTML = `<b>第 ${r.revision} 修订层</b>${r.revision === data.current ? '（现行）' : ''}` +
        `<div class="cnt">在册病害 ${r.count} 处</div>`;
      div.onclick = () => showRevision(r.revision, r.revision === data.current);
      revList.appendChild(div);
    }
  };

  async function showRevision(rev, isCurrent) {
    const data = await (await fetch(`/api/caves/${caveId}/annotations?rev=${rev}`)).json();
    annotations.setItems(data.items, { history: !isCurrent, revision: rev });
    banner.classList.toggle('show', !isCurrent);
    if (!isCurrent) banner.textContent = `回溯第 ${rev} 修订层（只读）· 视口保持 · 共 ${data.items.length} 处`;
    setMode('pan');
    viewer.invalidate();
    // 刷新高亮
    for (const el of revList.children) el.classList.remove('viewing');
    const idx = [...revList.children].findIndex((el) => el.textContent.includes(`第 ${rev} `));
    if (idx >= 0) revList.children[idx].classList.add('viewing');
  }

  // ---- 送审立项 ----
  $('btn-submit').onclick = async () => {
    const ids = annotations.items.map((it) => it.id);
    if (!ids.length) { toast('现行清册为空'); return; }
    const res = await fetch('/api/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caveId, items: ids, revision: currentRev }),
    });
    const out = await res.json();
    if (out.error) {
      const why = { stale_revision: '清册已升版，请重读现行层', window_closed: '立项窗口已落锁', budget_exhausted: '年度经费触底' }[out.error] || out.error;
      toast(`驳回：${why}`);
    } else {
      toast(`立项单 #${out.id} 已批复 · 核销 ${out.cost} 元`);
    }
  };

  // ---- HUD ----
  function hud() {
    $('m-zoom').textContent = viewer.view.scale.toFixed(3) + '×';
    $('m-level').textContent = 'L' + viewer.level;
    const s = viewer.stats.snapshot();
    $('m-frame').textContent = s.p95.toFixed(2) + ' ms';
    const cs = cache.stats();
    $('m-pool').textContent = `${cs.tiles} 块 / ${(cs.bytes / 1048576).toFixed(1)} MB`;
    const ss = scheduler.stats();
    $('m-flight').textContent = `${ss.inflight}+${ss.queued}`;
    $('m-abort').textContent = String(ss.aborted);
  }
  setInterval(hud, 400);

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  viewer.start();

  // ---- 验收轨调试面（仅 ?debug=1 挂载）----
  if (debug) {
    window.__mogao = {
      ready: true,
      viewer, cache, scheduler, annotations,
      stats: () => viewer.stats.snapshot(),
      cacheStats: () => cache.stats(),
      schedStats: () => scheduler.stats(),
      getView: () => ({ ...viewer.view }),
      // 标框对齐核验：实际绘制框 vs 按当前变换推算框
      drawnRect: (id) => annotations.lastDrawn.get(id) || null,
      expectedRect: (id) => {
        const it = annotations.items.find((x) => x.id === id);
        if (!it) return null;
        const v = viewer.view, cw = canvas.clientWidth, ch = canvas.clientHeight;
        return [(it.rect[0] - v.cx) * v.scale + cw / 2,
                (it.rect[1] - v.cy) * v.scale + ch / 2,
                it.rect[2] * v.scale, it.rect[3] * v.scale];
      },
      visibleIds: () => [...annotations.lastDrawn.keys()],
      historyMode: () => annotations.historyMode,
      showRevision,
      loadCurrent,
      resetStats: () => viewer.stats.reset(),
    };
  }
}
