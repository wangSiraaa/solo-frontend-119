'use strict';
/** 静态资源伺服：只读 public/，防目录穿越，不写任何缓存文件。 */
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function createStatic(rootDir) {
  const root = path.resolve(rootDir);
  return function serve(req, res, url) {
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.resolve(root, '.' + p);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403).end('forbidden');
      return true;
    }
    let stat;
    try { stat = fs.statSync(file); } catch { return false; }
    if (!stat.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache', // 源码直发，无构建产物
    });
    fs.createReadStream(file).pipe(res);
    return true;
  };
}

module.exports = { createStatic };
