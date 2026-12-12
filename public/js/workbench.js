/* 工作台壳：自身极轻；进入本页后才动态加载瓦片与标注核心（轻载拆包轨） */
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var caveId = q.get('cave');
  var renderer = q.get('renderer') || 'worker'; // worker=后台离屏合成 / main=主线限额切片
  var legacy = q.get('legacy') === '1';         // 旧版阅图（仅用于重演故障）
  var debug = q.get('debug') === '1';

  if (!caveId) { location.replace('/'); return; }

  document.getElementById('m-renderer').textContent =
    legacy ? '旧版主线硬绘（重演）' : renderer === 'main' ? '主线限额切片' : '后台离屏合成';

  // 动态加载核心：legacy 走旧版模块，否则走新渲染内核
  var modPath = legacy ? '/js/viewer/legacy/LegacyViewer.js' : '/js/viewer/boot.js';
  var loader = document.createElement('script');
  loader.type = 'module';
  loader.textContent =
    'import(' + JSON.stringify(modPath) + ').then(function(m){' +
    ' m.boot({ caveId: ' + JSON.stringify(caveId) +
    ', renderer: ' + JSON.stringify(renderer) +
    ', debug: ' + JSON.stringify(debug) + ' });' +
    ' }).catch(function(e){ document.getElementById("wb-title").textContent = "核心加载失败: " + e.message; });';
  document.body.appendChild(loader);
})();
