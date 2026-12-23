# 周期资产监控 · Cycle Asset Monitor

[![Live Dashboard](https://img.shields.io/badge/Live-github.inaqui.cn-10b981?style=flat-square)](https://github.inaqui.cn/asset-monitor/)
[![Cloudflare Worker](https://img.shields.io/badge/API-Cloudflare%20Worker-f38020?style=flat-square)](https://github.inaqui.cn/asset-monitor/)
[![Zero Server](https://img.shields.io/badge/Deploy-Zero%20Server-6366f1?style=flat-square)](#三架构与安全设计)
[![Privacy Safe](https://img.shields.io/badge/Data-Desensitized-64748b?style=flat-square)](#一设计理念)

> **“周期需要更淡定。”**
>
> 基于 **周金涛《涛动周期论》/《涛动周期录》** 康波与四周期嵌套理念打造的零成本实时资产监控看板。  
> 由 **GitHub Pages（静态前端） + Cloudflare Worker & KV（自有域名实时聚合 API）** 驱动，电脑与 iPhone 免代理打开即看，帮助在 90% 的横盘噪音中管住手，只在真正的大级别位置果断出手。

- **在线看板**：https://github.inaqui.cn/asset-monitor/
- **主站导航**：https://github.inaqui.cn/
- **备用快照流水线**：[Actions → Update Market Data](https://github.com/inaquiwxt-gmail/asset-monitor/actions/workflows/update.yml)

---

## 一、设计理念

震荡市里最常见的两个错误，一是被 3%–5% 的日常波动洗出底仓，二是用同一套回撤标准衡量中美错位的不同资产。本看板围绕周金涛周期框架（**康波 / 地产 / 产能 / 库存四周期嵌套**、**中美周期错位**、**康波萧条尾声现金+黄金防守并备战 2030 新一轮商品产能周期**），叠加各市场“最大边际买家”的真实底牌，压缩为“打开 10 秒看清有没有触发信号，没有就关掉页面”的极简纪律工具：

- **完全脱敏**：公开仓库与接口不含任何个人资金量、持仓成本或账户信息，仅输出触发档位与建议权重；勾选「✓ 已执行」仅保存在本机浏览器 `localStorage`。
- **双锚触发体系**：
  - **点位 / 价格锚**（有明确国家级买盘底）：**中证 A500** 锚定国家队 11 月政策底（`4615`），**黄金 AU9999** 锚定中国央行 11 月单月扫货成本带（`735 元/克`）；
  - **250 日最高点回撤锚**（无直接平准托底）：**标普 500 / 纳指 100 / 红利低波** 锚定近 250 交易日收盘峰值回撤，避免随机构建基准点。

---

## 二、核心模块

### 1. 全球宏观总阀门条
顶部一眼看清大类资产定价的底层重力：
- **美债 10Y 收益率 & 实际利率（TIPS）**：美股估值与黄金主升的核心压制项；
- **美元指数（DXY）& 离岸人民币（USD/CNH）**：衡量全球流动性方向；
- **中债 10Y & 中证 800 股债性价比温度**：国内低利率环境下的权益长期赔率（含 3 年胜率）。

### 2. 国家队仓位追踪看板（18 只核心宽基 ETF）
追踪覆盖 **沪深 300、上证 50/180、中证 500、中证 1000、创业板指、科创 50** 共 18 只国家队核心宽基 ETF 的日频份额与净值：
- **双水位进度**：同时展示 **市值水位**（当前持仓 ÷ 历史市值峰值）与 **真金白银本金进度**（本轮净投入 ÷ 历史救市投入上限约 1.05 万亿）；
- **剔除涨跌的真实资金流**：按每日 `Δ国家队估算份额 × 当日净值` 累加，输出 **上日 / 近 5 日 / 近 20 日 / 本轮累计** 净买额；
- **走势折线 & 6 大板块拆分**：回溯仓位轨迹；出现连续大额净卖出时自动翻红预警高位止盈风险；
- **盘中实时量比角标**：监测 `510300 / 510310 / 510050 / 510500` 盘中折算成交额 ÷ 20 日均额，急跌放量自动高亮护盘信号。

### 3. 核心加仓监控

| 标的 | 锚定模式 | 触发档位（建议权重） | 配套参考 |
| :--- | :--- | :--- | :--- |
| **中证 A500** (`sh000510`) | 政策底点位锚 | `≤ 4620` 一档 (35%) · `≤ 4330` 二档 (40%) · `≤ 4000` 三档 (25%) | `159352` 实时价、250 日高低、年线 |
| **黄金 AU9999** (`gds_AUTD`) | 央行扫货克价锚 | `760–800` 震荡慢吸 · `≤ 745` 一档 (50%) · `≤ 680` 二档 (50%) | 伦敦金 `$` 实时价、250 日高低、年线 |
| **标普 500** (`gb_inx`) | 250 日高点回撤 | `-15%` 一档 (25%) · `-20%` 二档 (35%) · `-28%` 三档 (40%) | 等权 `RSP` + **场内 `513500` 实时溢价** |
| **纳指 100** (`gb_ndx`) | 250 日高点回撤 | `-22%` 一档 (20%) · `-28%` 二档 (35%) · `-35%` 三档 (45%) | `QQQ` 实时价 + **场内 `513100` 实时溢价** |

> 场内美股 QDII 溢价率自动分色标注：`≤ 1.5%` 绿标友好、`1.5%–3%` 琥珀提示、`> 3%` 红标慎买。

### 4. 中美情绪温度计 · 红利压舱池 · 战略资源观察池
- **情绪温度计**：A 股 **韭圈儿恐贪指数**（含 50ETF 波指、股债回报差、300 升贴水、新高占比子因子）与美股 **VIX 恐慌指数 + CNN 恐贪** 并排对照；
- **红利压舱池**：追踪 **红利低波 (`512890`)** / **红利低波 100 (`159307`)**，回撤 `-8% / -15%` 提示加速建仓；
- **2030 战略资源观察池**：追踪 **有色金属 (`516650`)** / **稀土永磁 (`516150`)**，展示近 250 日区间分位与距年线距离（仅观察，不报警）。

---

## 三、架构与安全设计

零自建服务器、零第三方依赖，采用 **Cloudflare Worker 自定义域名实时聚合 + GitHub Pages 静态快照秒开兜底** 的双活架构，桌面端与 iPhone 窄屏均做专项响应式适配：

```mermaid
flowchart LR
    U["浏览器看板<br/>github.inaqui.cn/asset-monitor"]
    W["Cloudflare Worker<br/>api.inaqui.cn"]
    S["新浪实时行情<br/>A股 / 黄金 / 美股 / VIX"]
    K["腾讯 K 线 & CBOE<br/>250 日高低与年线"]
    J["funddb 接口<br/>国家队 18 ETF / 恐贪 / 国债"]
    G["GitHub 静态快照<br/>data/latest.json"]

    U -->|主通道 · 30s 自动刷新| W
    U -.->|首屏秒开 & 超时兜底| G
    W -->|20s 边缘缓存| S
    W -->|KV 缓存 12h| K
    W -->|KV 缓存 15m| J
```

### 分层缓存与加载策略

| 层级 | 策略 | 说明 |
| :--- | :--- | :--- |
| **首屏体验** | Stale-While-Revalidate | 首屏并行加载 `./data/latest.json` 实现 0.2s 秒开，实时数据返回后无缝覆写为绿标；超时 22s 自动保留静态快照 |
| **实时行情** | 20s 边缘缓存（手动强刷 5s 防抖） | 前端每 30s 自动轮询，切回标签页自动刷新；Worker 绑定自有域名 `api.inaqui.cn`，国内免代理直连 |
| **国家队与宏观** | Workers KV 缓存 15 分钟 | 附带 7 天 stale 兜底，上游抖动时不丢数据 |
| **250 日 K 线基准** | Workers KV 缓存 12 小时 | 自动滚动重算，极低延迟 |

### 轻量安全防护
- **CORS 白名单**：仅放行 `https://github.inaqui.cn`、`https://inaquiwxt-gmail.github.io` 及本地 `localhost` 调试，限制仅允许 `GET` / `OPTIONS`；
- **防刷 KV 写入**：不对外暴露强制重算 KV 参数，每日 KV 写入严格控制在免费额度（1,000 次/日）的 10% 以内；
- **Cloudflare WAF 限流**：针对 `api.inaqui.cn` 配置单 IP 每 10 秒 12 次请求的频率限制，防脚本恶意刷量。

---

## 四、目录结构与本地开发

```text
asset-monitor/
├── index.html                    # 桌面端 / iPhone 响应式前端看板（主备自动切换）
├── worker/
│   ├── worker.js                 # Cloudflare Worker 实时聚合 API（纯 Web Standards）
│   └── wrangler.jsonc            # Workers + KV + Observability 配置模板
├── scripts/
│   └── update_data.py            # 纯 Python 标准库静态快照采集脚本（兜底/本地）
├── data/
│   ├── peaks.json                # 静态兜底：近 250 日基准缓存
│   └── latest.json               # 静态兜底：完整脱敏看板快照
└── .github/workflows/
    └── update.yml                # GitHub Actions 备用静态快照流水线
```

```bash
# 本地生成静态快照并预览
git clone https://github.com/inaquiwxt-gmail/asset-monitor.git
cd asset-monitor
python3 scripts/update_data.py --force-peaks
python3 -m http.server 8000
```

如需调整标的或加仓档位，同步修改 [`worker/worker.js`](worker/worker.js) 与 [`scripts/update_data.py`](scripts/update_data.py) 顶部的 `ASSETS` 配置即可。

---

## 五、免责声明

本项目数据全部来自公开网络行情与免费统计接口，页面中所有周期定位、国家队持仓估算及加仓档位均仅供个人投研学习与纪律化观察参考，**不构成任何投资建议或收益承诺**。市场有风险，投资决策请结合自身资金周期与风险承受能力审慎判断。
