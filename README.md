# dsh-narrative-memory

**中文** | [English](./README.en.md)

[![Version](https://img.shields.io/badge/version-v2.0.0--alpha.0-blue.svg)](#项目状态)
[![Status](https://img.shields.io/badge/status-Backend%20Ready%20%7C%20Phase%203%20UI%20WIP-orange.svg)](#roadmap)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-brightgreen.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20.11.0-339933.svg)](./package.json)

面向 **DeepSeek Harness (DSH)** 的跨会话叙事记忆插件（v2）。  
不靠向量碎片堆砌、不靠复读过时断言——以**「会话优先，一支笔」**为核心范式，用纯 Markdown 资产、语言学句法约束与确定性代码硬闸门，打造跨时间仍保有连续声线与诚实边界的长期记忆层。

> **项目状态（`v2.0.0-alpha.0`）**  
> 后端内核（Phase 0–2.10）已通过 4 轮 DSH 真机验收与全量确定性回归测试；**Phase 3 极简管理面板（UI 与全局叙事风格设置页）正在开发中**，暂未发布正式 Release，当前仓库用于开放源码与持续推进。

---

## 为什么做一套不一样的记忆系统？

市面上常见的长期记忆插件往往把「历史谈成过的结论」抽成无时间坐标的断言灌回系统提示——一旦结论过期，模型就会自信地反复复读作废方案、污染当下工作，顺带击穿整段对话的 KV Cache。

`dsh-narrative-memory` v2 从底层反转了这套假设：

1. **「会话优先，一支笔」（Session-First, One Voice）**
   - 记忆内容允许分段（上午改代码、深夜聊方案），但每次醒来的**语言学形成工具层**保持统一。
   - 常驻注入预算严格按当下价值排序：**写作底线契约（永不裁） > 本场此刻页 > 项目气候 > 限量置顶 `pinned`（≤3 条且 ≤300 tokens） > 全局 L3 `Horizon`（可裁） > 用户 `Portrait`**。优先级只管容量与顺序，不管声线——避免分裂出“工作一套腔调、陪伴另一套腔调”。
2. **「记处境与否决记录，而非复读作废断言」**
   - 把最高权重压在单会话此刻页的 **主线 / 分岔 / 搁置** 与带轮次坐标的更正记录上；跨会话事实归入**双时间 `claims` 账本**（记录 `validFrom` / `validTo` / `supersededBy` 与撤回脚印，确定性拒收瞬时 `*_status` 状态栏）。
   - 全局长期记忆默认静默待命，只在需要跨会话协作时通过 `memory_recall` 按需**借阅**（附来源会话/轮次指针与原话 `quote`），绝不主动向新会话灌入过期总结。
3. **「语言学语法定义记忆 × 零 LLM 硬闸门」**
   - 把记忆形态精确定义到**句子层面**（人称 × 时态/语态 × 主谓宾定状从），并采用肯定式 `GlobalNarrativeStyle`（4 行写作底线 + 3 组 `prefer / avoid` 笔感对照），让模型读回记忆句子时自然延续在场氛围。
   - 真伪底线绝不靠提示词祈祷，全部交由**零 LLM 确定性 Hard Gate** 把关：
     - `original` 原话须在零 LLM 净化原料 `turns.jsonl` 或当轮实时缓冲 `liveTurn` 中通过 NFKC 规范化子串命中；
     - `echo`（模型自述回声）永久禁止作为证据或升格；
     - `habit` 须具备 ≥ 2 个真实存在的不同会话证据；
     - 无真实人类编辑 diff 时严禁替用户编造删改动作；
     - 封存内容物理移入 `Global/Sealed/`，系统承诺从此 **0 字节**进入检索与提示词（同时诚实说明无法撤回历史上已发出的 API 请求）。
4. **「纯 Markdown + `_history/` 整代备份 + 零 KV Cache 击穿」**
   - 全部资产为人类可读、可直接手改的纯 Markdown / JSONL；工作页、Horizon（常驻底盘仅人类可改 + 本季主线模型可更）与项目气候使用不可变英文注释锚点（`<!-- narrative:... -->`），人工修改中文标题不会破坏局部覆写。
   - 每次覆写 `Horizon` / `Portrait` 前自动在 `Global/_history/` 保留完整整代快照（默认轮转 20 代）；后台提炼 Stage B 全量事务化，任何一步抛错立即原子回滚，绝不留半成品。
   - `systemPrompt.section` 在同一会话第 `1..N` 轮之间保持 **SHA-256 字节级不变**，严格只在 `session_start` / `post_consolidation` / `post_compaction` 三个节点刷新；中途写页、滞后提醒与跨会话借阅全部落在工具返回尾部，完整守住整段对话的 KV Cache。

---

## 架构总览

```text
[第一焦距 · 单会话记忆（最高当下优先级）]
  ns-<date>-<id>-page.md（此刻页：now / facts 指针 / open）
  + scenes/（只增不改第一现场） + chapters.jsonl + turns.jsonl（零 LLM 净化原料）
        │
        ├─► [第二焦距 · 项目气候]  narrative-climate-<project>.md（可选，写气候不写规矩）
        │
        └─► [第三焦距 · 全局长期记忆（只引用不拥有，默认静默待命）]
              · Global/narrative-horizon.md       双锚点视界（常驻底盘仅人类可改 + 本季主线）
              · Global/narrative-portrait.md      纯姿态用户观察（14 天 TTL 自动淡出，禁写项目名）
              · Global/narrative-persona.json     全局叙事风格（肯定式写作底线 + 3 组笔感对照）
              · Global/narrative-claims.json      双时间可核验判断账本（代码先抽待核对清单）
              · Global/Memories/                  verbatim / note / habit / motif（含限量 pinned）
              · Global/_history/                  Horizon / Portrait 覆写前 20 代完整快照
              · Global/Evidence/ & Global/Sealed/ 原话保底归档 & 零泄露物理隔离区
```

### 核心运行机制

- **四件轻量模型工具（合并描述 ≤ 320 tokens）**：
  - `narrative_capture`：当场记录高价值第一现场（支持当轮实时 `liveTurn` 原话校验）；
  - `narrative_page_update`：局部覆写本场此刻页（≥ 4 轮限流，可零成本顺带记录章节转折）；
  - `memory_recall`：≤ 900 tokens 工具尾借阅（中文 2-gram + 拉丁词元匹配手记、`quote` 与活跃 `claims`，支持 `session:facts` 与 `session:<nsId>` 只读借阅）；
  - `narrative_consolidate`：按需手动触发后台三步提炼（配合轮次/空闲/压缩前/散场多路自动节律）。
- **分步聚焦提炼（0-delta 短路 + 推理节流）**：
  - 无新增 turns 且无新增 scenes 时直接 `no_change`、**0 次 LLM 调用**；
  - 有增量时分三步聚焦调用：**Step 1（代码清单审 `claims`） → Step 2（Horizon 本季主线决策，支持合法 `no_change`） → Step 3（手记提炼、两步 `motif` 消化与 Portrait 更新）**；
  - 所有后台调用默认降档推理预算并严格遵守三不失败原则与 2 次失败熔断。

完整架构与语言学宪法见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)，阶段演进记录见 [docs/PROGRESS.md](./docs/PROGRESS.md)。

---

## Vault 目录结构示意

所有路径由单一工厂 [`src/paths.ts`](./src/paths.ts) 生成，无散落硬编码：

```text
<your-vault-path>/NarrativeVault/
├── README.md
├── Sessions/
│   ├── host-session-map.json                    # 宿主会话 ID <-> ns-YYYYMMDD-shortId 映射
│   └── 2026-12/
│       └── ns-20261208-3451ff/
│           ├── ns-3451ff-meta.json              # 游标 promotedThroughTurn / pageUpdatedAtTurn 等
│           ├── ns-20261208-3451ff-page.md       # 此刻页（英文注释锚点局部覆写）
│           ├── ns-3451ff-chapters.jsonl         # 章节转折骨架
│           ├── ns-3451ff-turns.jsonl            # 零 LLM 净化原料（剥离运行时噪音）
│           └── scenes/                          # 只增不改（wx）第一现场
├── Projects/
│   └── demo-project/
│       └── narrative-climate-demo-project.md    # 可选项目气候（150–250 字）
└── Global/
    ├── narrative-horizon.md                     # 双锚点视界（standing 仅人类可改 + season）
    ├── narrative-horizon-journal.jsonl          # Horizon / Portrait / Climate 共享审计日志
    ├── narrative-portrait.md                    # 跨项目纯姿态观察（14 天 TTL 隐藏注释）
    ├── narrative-persona.json                   # 全局叙事风格设置
    ├── narrative-claims.json                    # 双时间判断账本
    ├── _history/                                # 覆写前整代完整备份（最近 20 代）
    ├── Evidence/                                # 被引用 original 原料的长期保底归档
    ├── Memories/                                # verbatim / note / habit / motif / gap / repressed
    └── Sealed/                                  # 封存隔离区（0 字节进入检索与提示词）
```

---

## 快速开始（本地开发与挂载 DSH）

### 环境要求

- Node.js `>= 20.11.0`
- DeepSeek Harness (DSH) `>= 0.2.1-rc.3 < 0.3.0-0`（插件零静态 `@deepseek-ai/*` 导入，通过 Cordis 风格 `ctx.get` / `ctx.inject` 能力探测安全接入）

### 本地安装、校验与构建

```bash
git clone https://github.com/xling001/dsh-narrative-memory.git
cd dsh-narrative-memory
npm install

# 完整确定性校验：TypeScript 严格类型检查 + 规范守卫 + 全量单元测试（含 4 组事故回归 Fixture）
npm run check

# 编译产出 dist/
npm run build
```

### 挂载到 DSH 桌面端（开发联调）

1. 先执行 `npm run build` 生成 `dist/`。
2. 将本仓库目录通过符号链接 / Junction 挂载到 DSH profile 的 `node_modules/dsh-narrative-memory`，并在 DSH 插件配置中启用 `dsh-narrative-memory`、指定 `vaultPath`（例如 `<your-vault-path>`）。
3. 重启 DSH，新开会话确认 4 个记忆工具已注册。
4. 可随时运行只读体检脚本排查库内一致性：

```bash
node scripts/vault-doctor.mjs "<your-vault-path>"
```

### 从其他记忆系统手动迁移

插件运行时刻意保持精简，不内置第三方迁移器。如果你有旧版笔记或其他工具的记忆文件，可按 [docs/MIGRATION-GUIDE.md](./docs/MIGRATION-GUIDE.md) 提供的格式模板与叙事取向手动整理迁入。

---

## Roadmap

- **Phase 0–2.10（已完成 ✅）**：
  - 语言学宪法、肯定式 `GlobalNarrativeStyle`、确定性 Hard Gate 与 4 组黄金事故 Fixture；
  - 单会话存储（净化 `turns.jsonl`、分叉统一轮次尺子、`liveTurn` 实时引文校验、锚点工作页、`Sealed/` 隔离）；
  - 全局存储（双锚点 Horizon、纯姿态 Portrait、`_history/` 20 代整代快照、双时间 `claims` 账本）；
  - 三步聚焦提炼器（0-delta 早退、Stage B 全量事务回滚）、严格 3 节点 KV Cache 快照与 DSH 宿主桥接。
- **Phase 3（开发中 🚧）**：
  - DSH 客户端朴素管理面板：会话列表与状态徽章、工作页与第一现场浏览、Horizon 双锚点编辑（含常驻底盘空位引导）与 `_history/` diff 对比、判断账本一键标过时/撤回、全局叙事风格设置页。
- **v2.1（规划中 🗓️，待真实数据积累后增量开启）**：
  - M4 双尺度纯图数据引擎（宏观会话边 + 微观证据/联想/消化边）；
  - 独立派生索引与导航层（Derived Navigation Layer，四键倒排、可全量从 Markdown 重建）；
  - 「会话带（Session Ribbon）」+ ≤ 25 节点局部联想星图画布；
  - 零 LLM 秒开「记忆客厅」与 `dream` 梦境回响生成。

---

## License

本项目基于 [GNU AGPL-3.0](./LICENSE) 协议开源。
