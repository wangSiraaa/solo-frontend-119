/* 图块调度：需求集对齐、在途作废、限额并发；解码策略二选一（后台离屏 / 主线限额） */

/** 后台离屏合成法：解码与位图生成移出交互主线（Worker 内 fetch + createImageBitmap，跨线零拷贝移交） */
export class WorkerDecoder {
  constructor(workerUrl, poolSize = 3) {
    this.workers = [];
    this.pending = new Map(); // key -> {resolve, reject}
    this.rr = 0;
    this.maxConcurrent = poolSize * 2;
    for (let i = 0; i < poolSize; i++) {
      const w = new Worker(workerUrl);
      w.onmessage = (e) => this._onMessage(e.data);
      this.workers.push(w);
    }
  }
  _onMessage(m) {
    const p = this.pending.get(m.key);
    if (!p) {
      // 已被作废的迟到回包：位图到手即毁，防滞留
      if (m.bitmap && m.bitmap.close) m.bitmap.close();
      return;
    }
    this.pending.delete(m.key);
    if (m.type === 'ready') p.resolve({ bitmap: m.bitmap, bytes: m.bytes });
    else if (m.type === 'aborted') p.reject(new DOMException('aborted', 'AbortError'));
    else p.reject(new Error(m.error || 'decode_failed'));
  }
  decode(key, url) {
    return new Promise((resolve, reject) => {
      this.pending.set(key, { resolve, reject });
      const w = this.workers[this.rr++ % this.workers.length];
      w.postMessage({ type: 'decode', key, url });
    });
  }
  abort(key) {
    if (!this.pending.has(key)) return;
    this.pending.delete(key);
    for (const w of this.workers) w.postMessage({ type: 'abort', key });
  }
  destroy() { for (const w of this.workers) w.terminate(); }
}

/** 主线限额切片法：封顶图块池 + 单帧时间片，在主线直接取流解码 */
export class MainDecoder {
  constructor() {
    this.pending = new Map(); // key -> AbortController
    this.maxConcurrent = 4;
  }
  decode(key, url) {
    const ctrl = new AbortController();
    this.pending.set(key, ctrl);
    return (async () => {
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error('http ' + res.status);
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        return { bitmap, bytes: blob.size };
      } finally {
        this.pending.delete(key);
      }
    })();
  }
  abort(key) {
    const c = this.pending.get(key);
    if (c) { c.abort(); this.pending.delete(key); }
  }
  destroy() { for (const [, c] of this.pending) c.abort(); this.pending.clear(); }
}

/** 调度器：视口需求集 diff → 作废驶离在途 → 排队补缺 → 时间片泵送 */
export class Scheduler {
  constructor(cache, decoder, urlOf) {
    this.cache = cache;
    this.decoder = decoder;
    this.urlOf = urlOf;
    this.queue = [];           // [{key, url, level, prio}]
    this.inflight = new Set();
    this.aborted = 0;
    this.loaded = 0;
    this.onTileReady = null;   // 回调：通知渲染循环
  }

  /** 每帧对齐需求集：驶出视界的在途块果断作废，缺块按距视口中心排序入队 */
  sync(needed) {
    const neededSet = new Set(needed.map((t) => t.key));
    for (const key of [...this.inflight]) {
      if (!neededSet.has(key)) {
        this.decoder.abort(key);
        this.cache.remove(key);
        this.inflight.delete(key);
        this.aborted++;
      }
    }
    this.queue = this.queue.filter((q) => neededSet.has(q.key) && !this.inflight.has(q.key));
    const queued = new Set(this.queue.map((q) => q.key));
    for (const t of needed) {
      const e = this.cache.get(t.key);
      if (e && (e.status === 'ready' || e.status === 'loading')) continue;
      if (e && e.status === 'error' && e.retries >= 2) continue;
      if (queued.has(t.key)) continue;
      this.queue.push({ key: t.key, url: this.urlOf(t), level: t.level, prio: t.prio });
      queued.add(t.key);
    }
    this.queue.sort((a, b) => a.prio - b.prio);
    return neededSet;
  }

  /** 单帧时间片泵送：主线策略下守住帧预算，后台策略下只是放行信号 */
  pump(budgetMs = 6) {
    const deadline = performance.now() + budgetMs;
    while (this.queue.length &&
           this.inflight.size < this.decoder.maxConcurrent &&
           performance.now() < deadline) {
      const t = this.queue.shift();
      if (this.inflight.has(t.key)) continue;
      const cached = this.cache.get(t.key);
      if (cached && cached.status === 'ready') continue;
      this.inflight.add(t.key);
      this.cache.setLoading(t.key, t.level);
      this.decoder.decode(t.key, t.url)
        .then(({ bitmap, bytes }) => {
          this.inflight.delete(t.key);
          if (this.cache.setReady(t.key, bitmap, bytes)) {
            this.loaded++;
            this.onTileReady && this.onTileReady(t.key);
          }
        })
        .catch((err) => {
          this.inflight.delete(t.key);
          if (err && err.name === 'AbortError') { this.cache.remove(t.key); return; }
          this.cache.setError(t.key);
        });
    }
  }

  stats() {
    return { queued: this.queue.length, inflight: this.inflight.size, aborted: this.aborted, loaded: this.loaded };
  }
}
