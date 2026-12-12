/* 封顶图块池：LRU + 字节/数量双上限，淘汰即 close() 释放位图，杜绝只涨不消 */
export class TileCache {
  constructor({ maxTiles = 280, maxBytes = 72 * 1024 * 1024 } = {}) {
    this.maxTiles = maxTiles;
    this.maxBytes = maxBytes;
    this.map = new Map(); // key -> {status, bitmap, bytes, lastUsed, level, retries}
    this.bytes = 0;
    this.evicted = 0;
  }

  _touch(entry) { entry.lastUsed = performance.now(); }

  get(key) {
    const e = this.map.get(key);
    if (e) this._touch(e);
    return e;
  }

  setLoading(key, level) {
    this.map.set(key, { status: 'loading', bitmap: null, bytes: 0, lastUsed: performance.now(), level, retries: 0 });
  }

  setReady(key, bitmap, bytes) {
    const e = this.map.get(key);
    if (!e || e.status !== 'loading') { bitmap.close && bitmap.close(); return false; } // 迟到作废
    e.status = 'ready';
    e.bitmap = bitmap;
    e.bytes = bytes;
    this._touch(e);
    this.bytes += bytes;
    return true;
  }

  setError(key) {
    const e = this.map.get(key);
    if (e) { e.status = 'error'; e.retries = (e.retries || 0) + 1; }
  }

  remove(key) {
    const e = this.map.get(key);
    if (!e) return;
    if (e.bitmap && e.bitmap.close) e.bitmap.close();
    this.bytes -= e.bytes || 0;
    this.map.delete(key);
  }

  /** 淘汰：仅动 ready 且不在当前需求集的条目；层级离现行越远、越久未用越先走 */
  evict(neededSet, currentLevel) {
    if (this.map.size <= this.maxTiles && this.bytes <= this.maxBytes) return;
    const victims = [];
    for (const [key, e] of this.map) {
      if (e.status === 'ready' && !neededSet.has(key)) {
        victims.push([key, Math.abs(e.level - currentLevel), e.lastUsed]);
      }
    }
    victims.sort((a, b) => (b[1] - a[1]) || (a[2] - b[2]));
    for (const [key] of victims) {
      if (this.map.size <= this.maxTiles && this.bytes <= this.maxBytes) break;
      this.remove(key);
      this.evicted++;
    }
  }

  stats() {
    let ready = 0, loading = 0;
    for (const e of this.map.values()) {
      if (e.status === 'ready') ready++;
      else if (e.status === 'loading') loading++;
    }
    return { tiles: this.map.size, ready, loading, bytes: this.bytes, evicted: this.evicted };
  }
}
