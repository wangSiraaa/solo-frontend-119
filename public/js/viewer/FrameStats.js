/* 帧统计：定长环形缓冲（只进不出，绝不堆积），绘帧耗时与帧间隔双轨记录 */
export class FrameStats {
  constructor(capacity = 2048) {
    this.buf = new Float32Array(capacity);      // 绘帧耗时
    this.gap = new Float32Array(capacity);      // 帧间隔（掉帧照妖镜）
    this.len = 0;
    this.idx = 0;
    this.longFrames = 0;
    this.frames = 0;
    this._lastTs = 0;
    this._secStart = performance.now();
    this._secFrames = 0;
    this.fps = 0;
  }
  record(ms) {
    const now = performance.now();
    if (this._lastTs) {
      this.gap[this.idx] = now - this._lastTs;
    }
    this._lastTs = now;
    this.buf[this.idx] = ms;
    this.idx = (this.idx + 1) % this.buf.length;
    if (this.len < this.buf.length) this.len++;
    this.frames++;
    this._secFrames++;
    if (ms > 16.5) this.longFrames++;
    if (now - this._secStart >= 1000) {
      this.fps = this._secFrames * 1000 / (now - this._secStart);
      this._secFrames = 0;
      this._secStart = now;
    }
  }
  _p95Of(arr) {
    if (this.len === 0) return 0;
    const s = Array.from(arr.slice(0, this.len)).sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
  }
  p95() { return this._p95Of(this.buf); }
  gapP95() { return this._p95Of(this.gap); }
  snapshot() {
    return {
      frames: this.frames, longFrames: this.longFrames,
      p95: this.p95(), gapP95: this.gapP95(), fps: this.fps,
    };
  }
  reset() {
    this.buf.fill(0); this.gap.fill(0);
    this.len = 0; this.idx = 0;
    this.longFrames = 0; this.frames = 0; this._lastTs = 0;
  }
}
