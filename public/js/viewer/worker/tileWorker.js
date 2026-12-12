/* 瓦片解码工人（后台离屏合成法）：取流 → 解码位图 → 零拷贝移交主线；支持果断作废 */
'use strict';
const inflight = new Map(); // key -> AbortController

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'abort') {
    const c = inflight.get(m.key);
    if (c) { c.abort(); inflight.delete(m.key); }
    return;
  }
  if (m.type !== 'decode') return;
  const ctrl = new AbortController();
  inflight.set(m.key, ctrl);
  try {
    const res = await fetch(m.url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('http ' + res.status);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    inflight.delete(m.key);
    self.postMessage({ type: 'ready', key: m.key, bitmap, bytes: blob.size }, [bitmap]);
  } catch (err) {
    inflight.delete(m.key);
    const aborted = err && err.name === 'AbortError';
    self.postMessage({ type: aborted ? 'aborted' : 'error', key: m.key, error: String(err) });
  }
};
