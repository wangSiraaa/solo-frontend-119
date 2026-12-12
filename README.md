# 莫高窟壁画长卷无级漫游审阅 + 修复立项

本地独立运行的敦煌石窟数字保护工具：前端为巨幅高清洞窟长卷审阅台（无级漫游、
病害叠绘、历史修订层回溯），后端为修复立项服务（窗口/经费闸门、升版续签、归档封存）。
纯 Node.js 标准库 + 原生 ES Module 前端，**零运行时依赖**；洞窟瓦片影像与初始病害
账簿由启服脚本即时合成；工程目录只放源码，严禁夹杂构建包与运行缓存。

## 快速开始

```bash
npm start                 # http://localhost:8321 （PORT 环境变量或 --port 可改）
node server/index.js --seed-only   # 只合成种子数据并自检打印（瓦片/账簿合成验证）
npm test                  # 立项服务轨 + 调度器单元轨（node:test，共 14 例）
```

浏览器打开 `http://localhost:8321` → 洞窟名录 → 点进长卷工作台。

工作台参数：

| 参数 | 取值 | 说明 |
|---|---|---|
| `?renderer=worker`（默认） | 后台离屏合成 | 解码与位图生成移出交互主线 |
| `?renderer=main` | 主线限额切片 | 封顶图块池 + 单帧时间片主线绘合 |
| `?legacy=1` | 旧版阅图 | 仅用于重演掉帧/漂移/滞留三宗罪 |
| `?debug=1` | 验收探针 | 挂载 `window.__mogao` 调试面 |

## 四条规矩的落地

1. **流畅稳健**：按需渲染（脏标记 + rAF），图块解码全部异步化；帧统计环形缓冲
   定长不进堆。实测交互绘帧 p95 ≈ 4~6ms（红线 16.5ms）。
2. **坐标严密咬合**：病害一律以壁画原始坐标（0 级像素）存储，绘制与图块共用
   **同一帧同一变换**，从机制上杜绝漂移；验收逐框比对绘制矩形与推算矩形，误差 0。
3. **果断作废回收**：每帧以视口需求集对齐调度器——驶出视界的在途块立即
   AbortController 作废并出池；图块池数量/字节双封顶（280 块 / 72MB），LRU 淘汰
   即 `bitmap.close()`；迟到回包到手即毁，防旧图回闪。
4. **精准回溯**：历史修订层只替换标注层数据源（只读），视口状态分毫不动；
   回溯层与现行层各自独立拉取，零串层。

## 两条合规解法（`?renderer=` 切换）

| | 后台离屏合成法（worker，默认） | 主线限额切片法（main） |
|---|---|---|
| 解码位置 | Worker 池 fetch + createImageBitmap，零拷贝移交 | 主线 fetch + createImageBitmap |
| 优点 | 极端急促缩放时指针滚轮依旧丝滑跟手 | 内存更省，标框叠加同步零延迟 |
| 弱项 | 跨线像素搬运与显存开销偏高 | 连续爆发缩放时主线余量吃紧 |
| 共同底线 | 零掉帧（p95≤16.5ms）与坐标精配，两条路线均不让步 | 同左 |

## 修复立项后端规矩

- 送审病害清册须持**现行版号**，滞后旧读 → `409 stale_revision` 退回并告知现行版；
- **窗口落锁** → `409 window_closed` 当即驳回；相邻开窗洞窟照旧批复；
- **经费触底** → `402 budget_exhausted` 当即驳回，驳回不核销分文；
- 清册升版后按新版**续签**（`POST /api/projects/:id/renew`），补差价核销经费；
- 已归档立项单**终身只读禁改**，首笔归档单回验原样封存（快照深冻结）。

### API 速览

```
GET  /api/caves                                  洞窟名录索引
GET  /api/caves/:id                              洞窟元数据（幅面/层级/现行版号）
GET  /api/caves/:id/annotations?rev=N            病害清册（缺省现行层，rev 回溯历史层）
GET  /api/caves/:id/annotations/revisions        修订层目录
POST /api/caves/:id/annotations                  叠绘补录病害 {type, rect, note}
GET  /api/caves/:id/tiles/:z/:x/:y.png           瓦片影像（即时合成，内存 LRU 封顶）
GET  /api/budget                                 年度经费（总额/已核销/余额）
GET  /api/window                                 立项窗口状态
POST /api/projects                               送审立项 {caveId, items, revision}
GET  /api/projects  ·  GET /api/projects/:id     立项单查询
POST /api/projects/:id/renew                     升版续签 {revision}
POST /api/projects/:id/archive                   归档封存（终身只读）
POST /api/admin/window    {caveId?, open}        窗口调度（所内/验收用）
POST /api/admin/budget    {total?, used?}        经费调度（所内/验收用）
POST /api/admin/caves/:id/ledger/upgrade         清册升版（复查新层）
```

## 验收三轨

| 轨 | 位置 | 跑法 |
|---|---|---|
| 立项服务轨 | `test/api.test.js` | `npm test`（含调度器单元轨共 14 例） |
| 实机交互轨 | `test/e2e/interaction.spec.cjs` | 见 `test/e2e/README.md`（工程外执行器） |
| 轻载拆包轨 | `test/e2e/lightweight.spec.cjs` | 同上 |

实机轨先以 `?legacy=1` 重演旧版三宗罪（帧间隔 p95≈90ms、标框漂移数百像素、
图块只进不出），再坐实新版两策略：p95≤16.5ms、漂移 0、池顶真淘汰、在途真作废、
回溯零串层视口不动。轻载轨坐实：冷启脚本 ≤136KB（实测 1.4KB）、首页零核心泄漏、
进台动态加载、六趟高频拖放缩放回溯+回收后堆净涨 <16MB（实测 <0.3MB）。

## 目录

```
server/    启服脚本与立项后端（png 编码 / 壁画合成 / 种子 / 路由 / 静态伺服）
public/    前端源码（名录页 / 工作台壳 / 渲染内核 / 解码工人 / 旧版重演页）
test/      立项服务轨 + 调度器单元轨 + 浏览器轨规格（规格为源码，执行器在工程外）
```

工程目录纪律：无 `node_modules`、无构建产物、无运行缓存；瓦片与账簿全部内存
即时合成，不落盘。
