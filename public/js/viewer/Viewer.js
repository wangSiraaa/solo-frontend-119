/* 长卷漫游渲染内核：单一画布、需求集驱动、父级/子级回退垫图、同帧叠加标注 */
import { FrameStats } from './FrameStats.js';

export class Viewer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} opts { cave, scheduler, cache, annotations, debug }
   */
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cave = opts.cave;
    this.scheduler = opts.scheduler;
    this.cache = opts.cache;
    this.annotations = opts.annotations;
    this.debug = !!opts.debug;
    this.stats = new FrameStats();
    this.mode = 'pan'; // pan | draw

    const fit = this._fitScale();
    this.view = { cx: this.cave.width / 2, cy: this.cave.height / 2, scale: fit };
    this.minScale = fit * 0.45;
    this.maxScale = 6;
    this.level = -1;

    this._dirty = true;
    this._raf = 0;
    this._pan = null;
    this._drawStart = null;
    this.onDraftDone = null;

    this._bindEvents();
    this._resize();
    this.scheduler.onTileReady = () => this.invalidate();
  }

  // ---------- 视口 ----------
  _fitScale() {
    const cw = this.canvas.clientWidth || 1280;
    const ch = this.canvas.clientHeight || 800;
    return Math.min(cw / this.cave.width, ch / this.cave.height);
  }

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (w === 0 || h === 0) return;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.invalidate();
  }

  _clampView() {
    const v = this.view;
    v.scale = Math.min(this.maxScale, Math.max(this.minScale, v.scale));
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const hw = cw / 2 / v.scale, hh = ch / 2 / v.scale;
    v.cx = this.cave.width <= 2 * hw ? this.cave.width / 2 : Math.min(this.cave.width - hw, Math.max(hw, v.cx));
    v.cy = this.cave.height <= 2 * hh ? this.cave.height / 2 : Math.min(this.cave.height - hh, Math.max(hh, v.cy));
  }

  screenToWall(sx, sy) {
    const v = this.view;
    return [(sx - this.canvas.clientWidth / 2) / v.scale + v.cx,
            (sy - this.canvas.clientHeight / 2) / v.scale + v.cy];
  }

  zoomAt(mx, my, factor) {
    const v = this.view;
    const [wx, wy] = this.screenToWall(mx, my);
    const ns = Math.min(this.maxScale, Math.max(this.minScale, v.scale * factor));
    v.cx = wx - (mx - this.canvas.clientWidth / 2) / ns;
    v.cy = wy - (my - this.canvas.clientHeight / 2) / ns;
    v.scale = ns;
    this._clampView();
    this.invalidate();
  }

  // ---------- 交互 ----------
  _bindEvents() {
    const c = this.canvas;
    new ResizeObserver(() => this._resize()).observe(c);

    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      if (this.mode === 'draw') {
        this._drawStart = this.screenToWall(e.offsetX, e.offsetY);
        this.annotations.draft = [this._drawStart[0], this._drawStart[1], 0, 0];
      } else {
        this._pan = { x: e.clientX, y: e.clientY };
        c.classList.add('panning');
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (this._pan) {
        const dx = e.clientX - this._pan.x, dy = e.clientY - this._pan.y;
        this._pan = { x: e.clientX, y: e.clientY };
        this.view.cx -= dx / this.view.scale;
        this.view.cy -= dy / this.view.scale;
        this._clampView();
        this.invalidate();
      } else if (this._drawStart) {
        const [wx, wy] = this.screenToWall(e.offsetX, e.offsetY);
        const x = Math.min(this._drawStart[0], wx), y = Math.min(this._drawStart[1], wy);
        this.annotations.draft = [x, y, Math.abs(wx - this._drawStart[0]), Math.abs(wy - this._drawStart[1])];
        this.invalidate();
      }
    });
    const up = (e) => {
      if (this._pan) { this._pan = null; c.classList.remove('panning'); }
      if (this._drawStart) {
        this._drawStart = null;
        const d = this.annotations.draft;
        this.annotations.draft = null;
        if (d && d[2] > 8 && d[3] > 8 && this.onDraftDone) {
          this.onDraftDone(d.map(Math.round), { x: e.clientX, y: e.clientY });
        }
        this.invalidate();
      }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);

    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1; // 行滚动折算像素
      this.zoomAt(e.offsetX, e.offsetY, Math.pow(1.0018, -e.deltaY * unit));
    }, { passive: false });
  }

  invalidate() {
    this._dirty = true;
    if (!this._raf) this._raf = requestAnimationFrame((t) => this._frame(t));
  }

  start() { this.invalidate(); }

  // ---------- 帧 ----------
  _frame() {
    this._raf = 0;
    if (!this._dirty) return;
    this._dirty = false;
    const t0 = performance.now();

    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const v = this.view;
    const ts = this.cave.tileSize;

    // 层级选择（带回差，防抖摆）
    const ideal = -Math.log2(v.scale);
    if (this.level < 0 || Math.abs(ideal - this.level) > 0.6) {
      this.level = Math.max(0, Math.min(this.cave.levels - 1, Math.round(ideal)));
    }
    const z = this.level;
    const tileWall = ts * 2 ** z;

    // 视口需求集
    const x1 = v.cx - cw / 2 / v.scale, y1 = v.cy - ch / 2 / v.scale;
    const x2 = v.cx + cw / 2 / v.scale, y2 = v.cy + ch / 2 / v.scale;
    const tilesX = Math.ceil(this.cave.width / tileWall);
    const tilesY = Math.ceil(this.cave.height / tileWall);
    const tx1 = Math.max(0, Math.floor(x1 / tileWall)), tx2 = Math.min(tilesX - 1, Math.floor(x2 / tileWall));
    const ty1 = Math.max(0, Math.floor(y1 / tileWall)), ty2 = Math.min(tilesY - 1, Math.floor(y2 / tileWall));
    const ctx0 = (tx1 + tx2) / 2, cty0 = (ty1 + ty2) / 2;
    const needed = [];
    for (let ty = ty1; ty <= ty2; ty++) {
      for (let tx = tx1; tx <= tx2; tx++) {
        needed.push({
          key: `${z}/${tx}/${ty}`, level: z, x: tx, y: ty,
          prio: Math.max(Math.abs(tx - ctx0), Math.abs(ty - cty0)),
        });
      }
    }

    // 调度对齐 + 时间片泵送
    const neededSet = this.scheduler.sync(needed);
    this.scheduler.pump(6);

    // ---- 绘壁 ----
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#14100d';
    ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    for (const t of needed) {
      const dx = (t.x * tileWall - v.cx) * v.scale + cw / 2;
      const dy = (t.y * tileWall - v.cy) * v.scale + ch / 2;
      const ds = tileWall * v.scale;
      const e = this.cache.get(t.key);
      if (e && e.status === 'ready') {
        ctx.drawImage(e.bitmap, dx, dy, ds, ds);
      } else {
        this._drawFallback(ctx, t, z, ts, dx, dy, ds);
      }
    }

    // ---- 同帧叠加病害标框（共用当前变换，零漂移）----
    this.annotations.draw(ctx, v, cw, ch);

    // 池容回收
    this.cache.evict(neededSet, z);

    this.stats.record(performance.now() - t0);
  }

  /** 缺块垫图：先粗级父块、再细级子块，杜绝空洞与旧图回闪 */
  _drawFallback(ctx, t, z, ts, dx, dy, ds) {
    // 父级（更粗）
    for (let az = z + 1; az < this.cave.levels; az++) {
      const shift = az - z;
      const ax = t.x >> shift, ay = t.y >> shift;
      const e = this.cache.get(`${az}/${ax}/${ay}`);
      if (!e || e.status !== 'ready') continue;
      const sub = ts >> shift;
      const sx = (t.x - (ax << shift)) * sub;
      const sy = (t.y - (ay << shift)) * sub;
      ctx.drawImage(e.bitmap, sx, sy, sub, sub, dx, dy, ds, ds);
      return;
    }
    // 子级（更细，四分）
    if (z > 0) {
      let drew = false;
      for (let qy = 0; qy < 2; qy++) {
        for (let qx = 0; qx < 2; qx++) {
          const e = this.cache.get(`${z - 1}/${t.x * 2 + qx}/${t.y * 2 + qy}`);
          if (!e || e.status !== 'ready') continue;
          ctx.drawImage(e.bitmap, dx + qx * ds / 2, dy + qy * ds / 2, ds / 2, ds / 2);
          drew = true;
        }
      }
      if (drew) return;
    }
    // 无底可垫：淡格占位
    ctx.fillStyle = 'rgba(60,48,36,0.35)';
    ctx.fillRect(dx, dy, ds, ds);
  }
}
