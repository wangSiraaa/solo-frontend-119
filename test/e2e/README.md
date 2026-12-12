# 浏览器验收轨（实机交互轨 / 轻载拆包轨）

本目录只存放**验收规格源码**。为守住「工程目录严禁夹杂构建包和运行缓存」，
Playwright 等执行依赖一律安装在工程之外。

## 跑法

```bash
# 1. 工程外任意位置建执行器目录
mkdir -p /tmp/mogao-e2e && cd /tmp/mogao-e2e
npm init -y && npm i playwright
npx playwright install chromium        # 缺系统库时按提示补（可用 LD_LIBRARY_PATH 就地喂库）

# 2. 写执行器（要点如下），或用会话中已验证的 /tmp/mogao-e2e/run.js
#    - 双实例拉起被验服务：
#        8392 端口注入 MOGAO_TILE_LATENCY=120（坐实在途作废）
#        8393 端口零时延（轻载轨）
#    - 依次 require 本目录两份规格并注入 { chromium, base, log }

# 3. 运行
node run.js
```

规格签名：`module.exports = async function ({ chromium, base, log }) { ... }`，
断言失败即抛错，由执行器汇总。

## 覆盖点

- **interaction.spec.cjs**：旧版三宗罪重演（掉帧/漂移/滞留）→ 新版两渲染策略
  （`renderer=worker|main`）帧时、标框零漂移、在途作废、池顶淘汰、回溯零串层且视口不动。
- **lightweight.spec.cjs**：冷启首页脚本 ≤136KB 且零核心泄漏 → 进台动态加载 →
  六趟高频拖放缩放回溯 + 强制 GC 后堆净涨 <16MB、交互绘帧 p95 ≤16.5ms。
