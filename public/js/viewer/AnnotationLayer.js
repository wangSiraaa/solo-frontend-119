/* 病害标注层：全部以壁画原始坐标存储与绘制，与图块共用同一帧同一变换 —— 零漂移 */
const TYPE_COLORS = {
  '起甲': '#e0a040', '空鼓': '#d06050', '裂隙': '#c0c040', '酥碱': '#8090d0',
  '霉变': '#70a070', '脱落': '#b060a0', '划痕': '#d0d0d0',
};

export class AnnotationLayer {
  constructor() {
    this.items = [];
    this.historyMode = false;
    this.revision = 0;
    this.selectedId = null;
    this.draft = null;          // 叠绘中的草稿框（墙坐标）
    this.debug = false;
    this.lastDrawn = new Map(); // debug: id -> [sx, sy, sw, sh]
    this.lastTransform = null;  // debug: 本帧绘制所用变换
  }

  setItems(items, { history = false, revision = 0 } = {}) {
    this.items = items;
    this.historyMode = history;
    this.revision = revision;
    this.selectedId = null;
  }

  /** 视口裁剪（墙坐标） */
  _visible(rect, viewRect) {
    return rect[0] < viewRect.x2 && rect[0] + rect[2] > viewRect.x1 &&
           rect[1] < viewRect.y2 && rect[1] + rect[3] > viewRect.y1;
  }

  draw(ctx, view, cw, ch) {
    const { cx, cy, scale } = view;
    const viewRect = {
      x1: cx - cw / 2 / scale, y1: cy - ch / 2 / scale,
      x2: cx + cw / 2 / scale, y2: cy + ch / 2 / scale,
    };
    if (this.debug) {
      this.lastDrawn.clear();
      this.lastTransform = { cx, cy, scale };
    }
    ctx.save();
    ctx.textBaseline = 'top';
    for (const it of this.items) {
      const r = it.rect;
      if (!this._visible(r, viewRect)) continue;
      const sx = (r[0] - cx) * scale + cw / 2;
      const sy = (r[1] - cy) * scale + ch / 2;
      const sw = r[2] * scale;
      const sh = r[3] * scale;
      const color = TYPE_COLORS[it.type] || '#e0a040';
      ctx.strokeStyle = color;
      ctx.lineWidth = it.id === this.selectedId ? 3 : 1.6;
      ctx.setLineDash(this.historyMode ? [7, 4] : []);
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([]);
      // 标签：屏幕定寸，不随倍率缩放
      const label = `${it.type} ${it.id}`;
      ctx.font = '11px sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(20,16,12,0.82)';
      ctx.fillRect(sx, sy - 16, tw + 8, 15);
      ctx.fillStyle = color;
      ctx.fillText(label, sx + 4, sy - 14);
      if (this.debug) this.lastDrawn.set(it.id, [sx, sy, sw, sh]);
    }
    // 叠绘草稿
    if (this.draft) {
      const d = this.draft;
      const sx = (d[0] - cx) * scale + cw / 2;
      const sy = (d[1] - cy) * scale + ch / 2;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(sx, sy, d[2] * scale, d[3] * scale);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
}
