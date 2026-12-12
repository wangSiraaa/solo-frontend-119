/* 冷启首页：只拉名录索引，绝不触碰瓦片与标注核心（轻载拆包轨红线） */
(function () {
  'use strict';
  var list = document.getElementById('cave-list');

  function fmtSize(c) {
    return (c.width / 10000).toFixed(1) + ' 万像素宽 · ' + c.width + '×' + c.height;
  }

  fetch('/api/caves')
    .then(function (r) { return r.json(); })
    .then(function (data) {
      list.textContent = '';
      data.caves.forEach(function (c) {
        var a = document.createElement('a');
        a.className = 'cave-card';
        a.href = '/workbench.html?cave=' + encodeURIComponent(c.id);
        a.innerHTML =
          '<span class="cave-name"></span>' +
          '<span class="cave-meta">' + fmtSize(c) + ' · ' + c.levels + ' 级金字塔</span>' +
          '<span class="cave-meta">病害账簿 v' + c.revision + ' · 在册 ' + c.diseaseCount + ' 处</span>' +
          '<span class="cave-cta">进入长卷工作台 →</span>';
        a.querySelector('.cave-name').textContent = c.name;
        list.appendChild(a);
      });
    })
    .catch(function (e) {
      list.textContent = '名录加载失败：' + e.message;
    });
})();
