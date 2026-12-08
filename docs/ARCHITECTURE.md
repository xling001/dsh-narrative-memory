# 叙事记忆系统 v2 · 最终架构与企划定稿

> **版本状态**：v2.2 定稿（已全面吸收《叙事记忆八原则》、Phase 0–2.9 四轮 DSH 真机验收结论、以及 Phase 2.10 六轨深度架构与语言哲学复核成果，确立「会话优先，一支笔 · 肯定引导 · 稳健瘦身」核心范式）。
> **实施基准**：项目名 **`dsh-narrative-memory`**（`v2.0.0-alpha.0`），运行库默认位于配置的 `<your-vault-path>/NarrativeVault`。插件本体**不内建**旧仓导入器，如需从其他记忆系统手动迁移，按 [MIGRATION-GUIDE.md](./MIGRATION-GUIDE.md) 操作即可。

---

## 一、底层哲学与人格核心（绝不妥协的四条魂 × 会话优先，一支笔）

业界对“长期记忆 / 全局记忆”的核心痛点在于：**长期记忆往往以无时间坐标的断言形式常驻进上下文，导致模型自信地重复已经作废的旧结论、浪费上下文并干扰当下工作。**

我们由此确立整套系统的最高公理——**「会话优先，一支笔」**：
> **记忆有优先级，但记忆的写法有统一的形成工具层（一支笔，几种嗓子）。**

整套系统的因果拓扑链路不是“长期记忆统治会话”，而是自下而上的拓扑嵌套：

```text
① 叙事框架（一开始零记忆：统一的语言学语法、写作底线契约与硬校验工具层）
      ↓  [同一支笔]
② 单会话内记忆（最高当下价值：带轮次坐标、同页覆写纠错、天然隔离在当前会话）
      ↓  [同一支笔，仅总结真正有价值的片段；只引用不拥有，绝不改写原会话]
③ 全局长期记忆（默认静默待命：跨会话合作时按需“借阅”，绝不主动向项目灌入作废旧结论）
      ↓  [养熟后，极少数沉淀出“人味”的置顶锚点]
④ 氛围感反哺（仅限量 pinned + 可裁 L3 进开场快照，营造“还是同一个人”的在场感与用户感知）
```

围绕这一拓扑，钉死绝不妥协的四条灵魂：

1. **记忆内容允许断，叙事语法必须连；会话最优先，一支笔通写**
   - 人本来就是分段的——上午改代码、深夜聊心事，记忆内容不必强行粘成一条连续剧；让“每次醒来还是同一个人”的真正锚点，是**稳定不变的语言学形成工具层**。
   - **推论（预算裁切优先级）**：`写作底线契约（永不裁） > 本场此刻页（now+open+facts 指针） > 项目气候 > 限量置顶 pinned（≤3 条且 ≤300 tokens） > 全局 L3 Horizon（可裁） > 用户 Portrait`。
   - **写法与优先级解耦**：优先级只决定**注入的顺序与容量**，绝不决定**怎么写**——避免长出“一套给工作看、一套给陪伴看”的分裂人格。
2. **有温度的诚实，而不是冷冰冰的精确**
   - 事实核验归双时间 `claims` 账本与零 LLM 确定性原料回源，但 `narrative-horizon.md`、会话此刻页、`verbatim`、`motif` 与限量置顶锚点必须保留**人的体温、细微的情绪起伏、迟疑与偏爱**——允许在工程里干脆利落，也允许在陪伴里柔软、细腻、记得你什么时候容易焦虑、什么时候需要一句稳当的确认。
3. **介质是重写与消化，且永远允许“不必改 / 不必写”**
   - 人格存在于**覆盖重写**的动作里，遗忘存在于**降级为从句**的消化里；但“不必改、不必写”是合法的默认态，空白不需要解释，宁可留白也不为凑数编造假转折（反 apophenia）。同时以连续 K=5 次“不必改”的温和提醒防止偷懒躺平。
4. **记忆同时具备三维：独白（时间性）、结构引用（拓扑嵌套）、染色（情绪体感）**
   - 情绪染色不以数值标签污染对话，只在后台以稀疏质感词（`tones`）与 `tinted` 标记存在，持续反哺跨时间串联与后续 v2.1 的联想图和记忆客厅。

---

## 二、三焦距层级模型：会话 × 项目 × 全局（同一个人，不同焦距）

系统由 **「单会话记忆（骨 · 最高当下优先级） → 项目气候（场） → 全局记忆（魂 · 默认静默待命）」** 三焦距构成：

```text
[第一焦距 · 单会话记忆]  ns-<date>-<id>-page.md + scenes/ + chapters.jsonl + turns.jsonl
   · 价值密度在本场最高；带轮次坐标，纠错时同页覆写，不靠叠旧断言
   · 独立记忆轨（不依赖宿主 compaction），turns.jsonl 为零 LLM 净化原料
        │
        ├─► [第二焦距 · 项目气候]  narrative-climate-<project>.md（150–250 字）
        │      · 写“气候”不写“规矩”（规矩归 DSH 原生 AGENTS.md）
        │      · 固定三栏：这里的坑 / <称谓>的节奏 / 我的语气（称谓可配置，禁写日记）
        │      · 项目专属 note 绑定项目，归档联动冷存
        │
        └─► [第三焦距 · 全局长期记忆]  严格只从单会话记忆拓扑提炼（只引用不拥有，零原始流水直灌）
               · narrative-horizon.md（双锚点：常驻底盘仅人类可改 + 本季主线模型可更，可裁；覆写前整代备份入 _history/）
               · narrative-portrait.md（我眼里的你：纯姿态稳态底色 + 14 天 TTL 隐藏注释自动淡出，禁写项目名）
               · 原生手记（v2.0 活跃四态：verbatim/note/habit/motif；gap/repressed 按需保留；v2.1：dream）
               · 限量置顶 pinned（≤3 条、≤300 tokens，按当前预设过滤，仅开场快照注入营造氛围感）
               · 双时间 claims 账本（拒收瞬时状态栏）+ Global/_history/（20 代备份）+ Global/Evidence/ + 物理隔离 Global/Sealed/
```

### 拓扑嵌套三条硬边界
1. **只“引用”不“拥有”**：全局条目仅保存 `originSessionId` / `originSceneIds` / `originTurnIds` 指针，绝不改写原会话文件；旧结论作废时修改指针与判断（`supersededBy` + `validTo`），而非删除历史。
2. **跨会话合作只做「借阅」不做灌总结**：`memory_recall` 返回跨会话记忆时必附来源指针（`[来源:originSessionId#turnId]`）与真实原话 `quote`（若有），并支持 `query: "session:<nsId>"` 按需只读借阅指定历史会话的此刻页与第一现场。
3. **绑定 / 脱绑与归档冷存级联**：
   - **出生即绑定**：一切记忆必带 `originSessionId`（旧仓迁入诚实标注合成来源 `ns-20261207-legacy`）。
   - **提炼分流**：跨项目稳定习惯（`habit`）、织线（`motif`）、诚实空白（`gap`）、静默封存（`repressed`）与跨场核心现场脱绑（`binding: "detached"`，记 `detachedAt`），原会话归档不影响其鲜活；特定会话/项目结论保持绑定（`binding: "session" | "project"`），原会话或项目归档时联动降级冷存（`status: "cold"`，永不删除，显式 `include_cold: true` 随时可翻）。

---

## 三、语言学宪法 × 全局叙事风格 × 确定性形式自检

### 3.1 硬约束：以「人称 × 时态/语态 × 句法（主谓宾定状从）」定义记忆

#### A. 单会话层（此刻页 + 章节轨 + 第一现场 + 净化原料）

| 构件 | 人称 | 时态/语态与句法 | 长度与权限 |
|---|---|---|---|
| **此刻页 · `now`（此刻在场）** | 强第一人称（不可换「你」） | **现在进行体 + 最多 1 跳近过去转折**；显式维护注意力三项：**主线 / 分岔 / 搁置** | 锚点覆写，全页 ≤ 400 字；出现明确主线/决策时写首版，此后 ≥ 4 轮覆写，首轮寒暄不调 |
| **此刻页 · `facts`（本场事实与更正）** | 弱人称客观陈述 | **一般现在时 / 结果完成体**，强制带**轮次前缀**（例：`（第 41 轮：误以为…；实际…，已核对）`） | 锚点覆写；**正文永不灌入常驻提示**，仅在末尾附 ~15-token 轮次指针，按需 `memory_recall("session:facts")` 核对 |
| **此刻页 · `open`（本场未完）** | 隐性第一人称 | **未完成体 / 将来指向**，完成即划销 | 锚点覆写 |
| **章节轨（`chapters.jsonl`）** | 客观事件语态 | `{fromTurn, toTurn, title, pivot, claimIds}`（跨度 ≤ 30 轮、字段 ≤ 80 字）；只写事件与转折 | 追加，可通过 `narrative_page_update` 可选 `chapter` 零额外 LLM 成本顺带落盘（不合法仅丢弃章节行、不阻塞写页） |
| **第一现场（`scenes/*.md`）** | 自然第一人称 | **特定过去完成体** = 具体情境状语 + 动作主句 + **原话/真实工具操作依据** | **只增不改（`wx` 独占）**；唯一受审计例外为 `sealSessionContent()` 移入 `Sealed/` 并留零正文墓碑 |
| **净化原料（`turns.jsonl`）** | 原样实录 | 零 LLM 捕获真实用户与助手对话 + 工具名/目标；**先剥 harness 运行时块，再按句末自然截断，严禁 `…（中略）…` 入库** | 归档后留存 30 天（`local-only` 7 天）；被 `original` 引用的行清理前自动保底移入 `Global/Evidence/` |

#### B. 项目气候与全局层

| 构件 / 形态 | 人称检验 | 时态/语态与句法 | 关键硬纪律 |
|---|---|---|---|
| **项目气候（`climate`）** | 不可换人称（这里 / `<称谓>` / 我） | 恒常现状体（**禁写时间叙事“那天”**），固定三栏：**这里的坑 / `<称谓>`的节奏 / 我的语气**（称谓由 `userReferenceLabel` 参数化，锚点恒定） | 全篇 150–250 字；不与 `AGENTS.md` 重复；人工修改进共享 journal |
| **L3 `Horizon`（此刻视界）** | **不可换人称** | **现在进行体 + 最多 1 跳过去完成对照**；有实质变化才回应上一页，**无变化可合法输出“不必改”**（连续 K=5 次软提醒） | **双锚点**：`horizon-standing`（常驻底盘，代码层强制仅 `actor: 'human'` 可改）+ `horizon-season`（本季主线，模型仅更此段）；多项目并行 72h 防接管；350–600 字（工程/unknown 预设免最小字数）；预算紧张时可裁 |
| **`Portrait`（我眼里的你）** | **必须可换人称**（禁“我记得”） | 稳态底色用**恒常一般现在时**；近况气象行附隐藏注释 `<!-- seen:YYYY-MM-DD -->`，由**代码按 14 天 TTL 过滤（含喂入 Step 3 前先清过期行）并在注入前剥离** | 只写跨项目姿态、做法与判断顺序，**禁写具体项目名/仓库名**；严防与 L3 或气候混写；人工修改进共享 journal 与 `_history/` |
| **`verbatim`（第一现场）** | 自然第一人称 | **特定过去完成体** + 时空状语 + **直接原话或真实工具证据** | 无 `quote` 且无 `toolRef` 自动降级 `note`（会话场景同步降级 `derived`）；`original` 须通过确定性原料子串匹配（含当轮 `liveTurn`） |
| **`note`（事实与判断）** | 弱人称客观陈述 | **极简主谓宾一般现在时 / 结果完成体**；可核验判断同步落入 `claims` | 去比喻；推翻时先坦诚旧想法、再落新事实 |
| **`habit`（惯常纹理）** | 经验观察体 | **条件/时间状语从句 + 惯常主句**（「每当…，往往…」） | **硬要求来自 ≥ 2 个经真实存在的不同 `sessionId` 的独立证据**；缺失、不足或含虚构 `sessionId` 一律降级 `note` |
| **`motif`（织线/消化器官）** | 自省第一人称 | **跨时间对照/虚拟类比体**；改良两步消化协议：`motifSources: [{sourceId, clause}]` + 自然流淌完整 `body` | `digestedIds` 仅认代码校验通过的 `sourceId`，被消化旧 L1 标 `digested` 退出默认召回 |
| **`gap`（诚实空白）** | 诚实第一人称 | **未完成/中断体**，仅标时间跨度与留白，禁脑补谓语宾语 | 承接“忘了的”与“吸收不进叙事的”（v2.0 按需留口，不主动硬凑） |
| **`repressed`（静默封存）** | **被动/无主语余韵体** | 仅留当下体感状语，省去触发宾语与原话 | 封存调用 `sealSessionContent()`：原文移入 `Global/Sealed/`，原位置落零正文墓碑，同步清洗同会话 `*-page.md` 与 `*-chapters.jsonl`；**诚实声明：仅保证从此 0 字节进入检索与 prompt，不能抹除历史已发 API 请求** |
| **`dream`（梦境回响 · v2.1）** | 漂浮第一人称 | **非现实条件/虚拟式**（仿佛/像是/并非实事），禁断言式完成体 | 工程/法务/unknown 预设关闭；生成功能后置到 v2.1 |

### 3.2 软渲染：全局叙事风格（肯定引导 + 局部对照例）+ 永不裁切「写作底线契约」

- **语言学哲学定位**：我们的叙事学与语言学设计是实验性原创——把记忆形态精确落到**句子层面**（人称 × 时态/语态 × 句法），使模型读回记忆句子时自然进入对应的在场氛围与声线惯性。但提示词本身告别堆砌“严禁/不要”的官僚条款，改为**肯定引导为主 + 少量聚焦对照例**（`GlobalNarrativeStyle`，底层文件名保持 `Global/narrative-persona.json` 兼容，与 DSH 预设自身人格清晰区分）：
  - `writingFloor`：4 行肯定式写作底线（开场永不裁切段，也是提炼提示词的声线锚）；
  - `contrastExamples`：3 组聚焦「写感对照」（事实纠偏 / 第一现场 / 本季主线，各含 `prefer` 与 `avoid`），取代旧版 5 维纯数字滑块；
  - `userReferenceLabel`：可配置称谓参数（默认「你」），自动参数化注入项目气候与提示词。
- **开场固定注入「写作底线契约」（4 行，全系统唯一永不裁切段）**：置于常驻注入最前端，即使一开始零全局记忆或预算吃紧裁掉 L3，醒来开口依然是同一个人。

### 3.3 确定性形式自检（Zero-LLM Formal Lint：Hard Gate vs Soft Warning）

1. **`Hard Gate`（100% 代码确定性拒写 / 降级，绝不误伤灵动中文）**：
   - `provenance === 'echo'` 禁止升格与作唯一证据；
   - 两跳回源 `originSessionId` / `originSceneIds` / `originTurnIds` / `turnId` 不存在直接拒写；
   - **独立原料原话子串硬校验（`QUOTE_NOT_FOUND_IN_RAW_TURN`）**：`provenance === 'original'` 时，必须提供有效 `turnId`/`originTurnIds` 且 `quote`（NFKC + 去空白 + 统一全半角标点）必须在对应零 LLM 确定性原料（含当轮实时 `liveTurn`）中子串命中（或 `toolRef` 命中工具记录）；省略轮号或未命中者拒标 `original` 并降级 `derived`；
   - **防替用户编造删改记忆页（`UNBACKED_USER_EDIT_ATTRIBUTION`）**：当 `latestHumanDiff === null`（已排除首次建档 `previousText` 为空记录）时，若 Horizon 正文指认用户删改了记忆/视界页，直接拒写；
   - **判断库拒收瞬时状态栏与空依据 `original`**：`attribute` 以 `_status` / `_state` / `status` / `current_status` 结尾一律拒写（`TRANSIENT_STATUS_ATTRIBUTE_FORBIDDEN`）；声称 `original` 但 `evidenceRef` 为空自动降级 `derived`；非字符串字段经 `coerceClaimText()` 安全强转并记 Soft Warning；
   - `habit` 缺失 `evidenceSessionIds`、独立会话数 `< 2` 或含不存在的 `sessionId` 一律降级为 `note`；
   - `verbatim` 既无 `quote` 也无 `toolRef` 直接降级为 `note`；
   - `Portrait` 出现强第一人称回忆短语（`我记得` / `那天我` / `那次我`）拦截修正；
   - `repressed` 携带 `quote` 或任何非封存载荷泄露 `Sealed/` 路径/原文片段直接 0 字节硬拦截；
   - 场景预设禁止形态（如工程/法务/unknown 下的 `dream`）直接拒写。
2. **`Soft Warning`（仅写进审计报告，不阻塞提炼流）**：
   - `Horizon` 连续 K=5 次“不必改”（`HORIZON_NO_CHANGE_STREAK`，温和提醒回看累积变化）；
   - `Portrait` 命中已知项目名（`PORTRAIT_CONTAINS_PROJECT_NAME`）；
   - `dream` 缺虚拟锚词、`climate` 含时间叙事词、连续 ≥ 3 次无证据转折（apophenia）、嵌套回声句式、`Horizon`/`page.now` 缺第一人称锚点、`page.facts` 缺 `第 N 轮` 前缀、正文泄露 ISO 时间戳、`gap` 脑补推理、篇幅越界。
3. **时间坐标规范**：会话内用**第 N 轮**，跨会话用**本地时区 `YYYY-MM` 月锚**；面向人的目录与文件名采用**本地时区日期**，UTC ISO 时间仅存 frontmatter、**永不进注入文本**。

---

## 四、防失真与工程硬不变量

### 4.1 Token 注入预算、会话优先裁切与整段对话 KV Cache 保护

| 通道 | 预算上限 | 预算裁切优先级（算留谁、裁谁：最先保 → 最先丢） |
|---|---|---|
| **常驻开场快照（`systemPrompt.section`）** | **1,200 tokens** | ① 写作底线契约（**永不裁**） → ② 本场此刻页（`now` + `open` + 15-token `facts` 轮次指针，**永不灌入 `facts` 正文**） → ③ 项目气候 `climate` → ④ 限量置顶 `pinned`（**按预设过滤，硬限 ≤ 3 条且 ≤ 300 tokens**） → ⑤ 全局 L3 `Horizon`（**可裁**） → ⑥ 用户 `Portrait`；预算判定采用**独立块尝试（不级联连坐）**，高优先级过长时仍允许后面短块入选 |
| **工具尾跨会话借阅（`memory_recall`）** | **900 tokens** | 双语中文 2-gram + 拉丁词元匹配（覆盖手记正文、`quote` 与活跃 `claims`），附 `[来源:sessionId#turnId]` 与 `quote` 并上报省略数；支持 `"session:facts"` 与 `"session:<nsId>"` 只读借阅 |

- **整段对话 KV Cache 保护（会话级字节稳定快照）**：
  - DSH 的 `systemPrompt.section` 位于整段对话历史之前，任何每轮变动都会击穿整段历史的 KV Cache。因此常驻注入改由 `createStandingSnapshotManager()` 缓存，**同一会话第 1..N 轮 SHA-256 字节级不变**，严格只在三个节点刷新：`session_start`、`post_consolidation`、`post_compaction`（宿主 `session/compacted` / `thread/compacted` / `compaction/end` 本身已重置缓存）。
  - 会话中途的 `narrative_page_update` 留于对话工具历史中，**绝不回写系统提示**（同时根治会话内自我强化）；工作页滞后提醒也仅零 KV 损耗地附在工具返回尾段；所有按轮动态召回与跨会话借阅**只通过 `memory_recall` 工具返回值落在对话历史尾部**。
- **物理文本拼接顺序（快照内部严格静→动）**：
  - 静态稳定前缀：`写作底线契约` → `限量置顶 pinned` → `全局 L3 Horizon` → `项目气候 climate` → `Portrait`（剥离隐藏 TTL 注释）；
  - 动态尾段：`本场此刻页快照（now + open + 防自我强化框架语 + 15-token facts 轮次指针）`。

### 4.2 四档 `provenance` 回声阻尼与代码待核对 `claims` 账本

- **四档来源溯源标签（`provenance`）**：
  - `original`：经代码规范化子串匹配到零 LLM 确定性原料（`turns.jsonl` 或 `Global/Evidence/`）或工具记录；
  - `migrated`：从旧仓迁入，且同时具备真实 `quote` 与旧 `source_episodes` / `evidence` 回源线索（在 Hard Gate 与 `motif` 消化中允许作为有效证据，避免旧记忆集体失声）；
  - `derived`：综合归纳或无原话回源线索（可存可读，不可单独升格新事实）；
  - `echo`：来源仅为模型自述/旧摘要（**永不可作证据、禁止升格**）。
- **确定性 `claims` 冲突检测与代码待核对清单**：
  1. **代码先抽待核对清单（原则二）**：不让模型在散文里自由找矛盾，由 `ClaimsStore.buildVerificationChecklist()` 把存量活跃判断逐条列出，喂给提炼第一步逐条核对；
  2. **`entity` 候选池 + 存量 `attribute` 词表**：仅允许 `project:<slug>` / `preset:<id>` / `user:global` / `env:<platform>`，属性统一 `snake_case`，瞬时 `*_status`/`*_state` 状态属性确定性拒写；
  3. **冲突分级与同值去重**：同 `(entity, attribute, value)` 活跃判断自动就地刷新 `lastVerifiedAt` 去重不叠加；同 `(entity, attribute)` 不同 `value` 触发 `hard_conflict`（未给 `supersede`/`dispute` 显式决议直接拒写）；同 `entity` 高词面重合触发 `soft_candidate` 同义键提醒；预留 `lastVerifiedAt` 支撑 Phase 3 陈旧判断标示。

### 4.3 分步提炼、增量游标、原子写与 DSH 真机平台铁律

- **分步聚焦小调用（彻底避免单次 Prompt 过载，`PROMPT_VERSION = v2.1.0`）**：
  - **0-delta 短路**：若本场自上次提炼以来无任何新增 turns 且无新增 scenes，直接返回 `no_change`、**0 次 LLM 调用**；
  - **Step 1（claims 核对）**：仅看待核对清单 + 实体池 + 属性词表 + 本场新增原料；
  - **Step 2（Horizon 本季主线决策）**：仅看肯定式叙事风格引导 + `horizon-season` 上一页 + 72h 活跃多项目列表（防单方面接管）+ 人类修改 diff（仅既有正文修改）+ K=5 提醒 + Step 1 变动；
  - **Step 3（手记与 Portrait）**：仅看当前预设允许形态（v2.0 聚焦 `verbatim/note/habit/motif`）与配额 + 经相关性动态筛选的 ≤ 12 条高价值存量手记（附 80 字摘录与 `tones`）+ 已剥离 14 天过期行的 Portrait + 本场新增原料；
  - 所有 LLM 调用内置**推理节流**（`throttleReasoningControls` **仅降档 `controls` 中原本已存在**的 `reasoningEffort`/`thinkingBudget`/`reasoning.effort`，绝不为非思考模型凭空造键；`maxOutputTokens >= 12_000`），每份报告记录 `PROMPT_VERSION` 并在宿主日志输出摘要。
- **统一分叉尺子、增量游标与全量事务回滚**：
  - **分叉会话统一轮次尺子**：DSH 分叉会话继承父会话轮号，所有触发提炼与工作页滞后计算一律以本场真实 `turns.jsonl` 中 `turn > promotedThroughTurn` / `turn > pageUpdatedAtTurn` 的实际记录条数（`countTurnsAfter`）为准，彻底杜绝负游标与分叉抢跑；
  - **O(1) 定向回源验证**：提炼只为本场及候选手记引用的会话构建 `buildOriginVerifier(referencedSessions)`，随历史会话增长保持恒定开销；
  - **全量事务化 Stage B（三不原则 + 熔断）**：3 步全部解析通过前零写盘；进入 Stage B 提交前对 `claims`、Horizon/Portrait/journal、被消化源记忆与新建手记建立完整快照，且把 `transitionStatus` 与 `advancePromotedThroughTurn` 一并纳入事务 `try` 块——**任何一步抛错立即全量原子回滚，绝不留半成品**；连续失败 2 次触发 `circuit_open` 暂停自动提炼；
  - **跨平台原子写与坏行容错**：全库覆写走 `src/fs-atomic.ts`（临时文件 + `rename`，内置 Windows `EPERM`/`EBUSY` 3 次微退避重试）；`HostSessionMap.setMapping()` 采用落盘前 `read-merge-write` 防多窗口覆盖；JSONL 读取全部支持行级损坏容错；`SessionStore` 对同会话写盘实施 `withSessionLock()` 串行锁。
- **DSH 宿主接线铁律（零静态 `@deepseek-ai/*` 导入）**：
  - 入口 `apply(ctx, config)` 全部经 `ctx.get(...)` / `ctx.inject(...)` 安全探测，启动时**零全库扫描**，单会话旧元数据按需懒自愈；
  - 注册的 4 个工具（`narrative_capture` / `narrative_page_update` / `memory_recall` / `narrative_consolidate`，合并描述 **≤ 320 tokens**）必须提供 DSH 强校验的 **`output: { schema, render }`**，并统一解包 `exec.agent.session` / `context.agent.session`；`narrative_capture` 支持当轮 `liveTurn` 实时原话校验；`narrative_page_update` 强制 ≥ 4 轮限流；`narrative_consolidate` 把合法 `no_change` 视为 `ok: true`；
  - 宿主 UUID 通过 `Sessions/host-session-map.json` 持久映射到 `ns-...`；`cwd` / `preset` / `title` 优先问正式宿主服务（`workingDirectory` / `agentPresets` / `sessionTitle`），取不到显式落 `'unknown'` 并记告警，标题退回「首条净化用户消息前 14 字 → `第 N 场 · MM-DD`」；
  - 预设归一优先判定 `companion` / `writing` / `legal`，再匹配 `engineering`（含 `cc`/`lean`/`ptc`）；订阅 `session/archived` 自动触发绑定记忆级联冷存；
  - 压缩前抢救安全探测 `ctx.tokenMeter.contextPressure`（缺失优雅降级估算模式）+ 双门限防抖（≥ 6 轮或 ≥ 2,500 增量 token）+ 单飞锁；所有落盘内容先经 `redactSecrets()` 脱敏；只读体检脚本 `scripts/vault-doctor.mjs` 随时排查全库不变量。

---

## 五、图记忆与联想图（v2.1 规划：待真实数据积累后上线）

底层元数据结构已在 v2.0 落盘时**零迁移成本预留完毕**（每条记忆 frontmatter 完整保留 `originSessionId`、`originSceneIds`、`originTurnIds`、`digestedIds`、`supersededBy`、`tinted`、`tones`、`pinned`、`binding`、`detachedAt`、`status`；每场会话 `meta.json` 预留 `parentSessionId`、`forkedAtTurn`）。

待真实使用积累 1–2 个月数据后，在 **v2.1** 增量开启：
1. **M4 双尺度纯图数据引擎**：宏观会话四边（`continues / corrects / spawns / resonates`）+ 微观记忆三边（双时间证据边 / 联想边 / `motif` 消化边）+ 局部 N 跳检索 + 孤立染色种子选取；
2. **记忆客厅（零 LLM 秒开 3 桌牌）**：长期孤立带染色旧手记、隔 7 天未写 `## 后来再看` 的高显著现场、近期活跃 `motif`；
3. **清爽双视图画布**：主视图「会话带（Session Ribbon）」+ 下钻「≤ 25 节点局部联想星图」（坚决不做 200 节点全局蜘蛛网）；
4. **独立派生索引与导航层（Derived Navigation Layer）**：与 M4 图引擎一起按需建设四键倒排索引（项目/实体/质感词/时间）与可全量从 Markdown 重建的派生索引缓存（v2.0 阶段使用零索引中文 2-gram + `quote` + `claims` 检索即可，保持轻量无派生状态漂移）。

---

## 六、用户记忆、项目记忆与审计协作细节

- **严格划界（杜绝双重书写）**：
  - 项目规矩与命令 → DSH 原生 `AGENTS.md`；
  - `narrative-climate-<project>.md`「`<称谓>`的节奏」→ 只写与当前项目强绑定的协作习惯；
  - `Global/narrative-portrait.md` → 只写跨项目性格底色 + 近 14 天整体气象（隐藏 `<!-- seen:YYYY-MM-DD -->` 注释由代码自动过期）。
- **共享人工修改审计日志与整代快照**：`Global/narrative-horizon-journal.jsonl` 统一记录 `target: 'horizon' | 'portrait' | 'climate'` 的模型与人工改动（含 `actor` / `previousText` / `nextText` / `diffSummary` / `reason` / `historyFile`）；每次覆写已有非空 `Horizon` 或 `Portrait` 前（含 `syncExternalHumanHorizonEdit()` 检测到外部人工编辑时），自动向 `Global/_history/` 落一份完整整代备份（保留最近 20 代），既可在日记中溯源，也可直接翻看历史完整正文。

---

## 七、全局唯一、防撞 Bug 的命名与目录规范

### 7.1 目录树与全局唯一文件名

```text
NarrativeVault/
├── README.md                                            # 首次建库 wx 自动生成（≤35 行，诚实标注懒创建文件，绝不覆盖）
├── Sessions/
│   ├── host-session-map.json                            # ★ 宿主 UUID <-> ns-YYYYMMDD-shortId 双向映射表（原子写）
│   └── 2026-12/                                         # 按本地时区月分桶
│       └── ns-20261208-3451ff/                          # ns = narrative-session，本地日期 + 稳定短 ID
│           ├── ns-3451ff-meta.json                      # 含 promotedThroughTurn / parentSessionId / forkedAtTurn
│           ├── ns-20261208-3451ff-page.md               # ★ 此刻页（英文注释锚点局部覆写）
│           ├── ns-3451ff-chapters.jsonl                 # 章节骨架（≤80 字，跨度 ≤30 轮）
│           ├── ns-3451ff-turns.jsonl                    # 零 LLM 净化原料（剥 harness 块、句末截断，30d/7d 留存）
│           └── scenes/                                  # ★ 只增不改（wx），唯一例外为 sealSessionContent() 留墓碑
│               └── scene-20261208-t014-a1b2-四区语态.md
│
├── Projects/
│   └── demo-project/                                    # 过滤 Windows 保留名、非法字符与中英文逗号
│       ├── narrative-climate-demo-project.md            # 按需懒创建：三栏项目气候（150–250 字）
│       └── notes/
│           └── pnote-20261208-e5f6-lib构建产物.md
│
├── Global/
│   ├── narrative-horizon.md                             # L3 此刻视界（双锚点：horizon-standing 仅人类可改 + horizon-season，可裁）
│   ├── narrative-horizon-journal.jsonl                  # ★ 共享审计日志（target: horizon|portrait|climate，带 historyFile 关联）
│   ├── narrative-portrait.md                            # 按需懒创建：我眼里的你（纯姿态 + 14 天 TTL 隐藏注释，禁写项目名）
│   ├── narrative-persona.json                           # 全局叙事风格（肯定式写作底线 + 3 组对照例 + userReferenceLabel，与 DSH 预设区分）
│   ├── narrative-claims.json                            # 按需懒创建：双时间可核验判断账本（含 lastVerifiedAt，拒收 *_status）
│   ├── _history/                                        # ★ Horizon / Portrait 覆写前整代完整快照（默认保留最近 20 代）
│   ├── Evidence/
│   │   └── narrative-evidence-archive.jsonl             # 30 天清理时自动保底的被引用 original 原料行
│   ├── Memories/
│   │   ├── verbatim/  verbatim-20261208-c3d4-slug.md    # 完整预留 v2.1 零迁移字段 + pinned 标记
│   │   ├── note/      note-20261208-d4e5-slug.md
│   │   ├── habit/     habit-20261208-f6a7-slug.md
│   │   ├── motif/     motif-20261208-b8c9-slug.md
│   │   ├── gap/       gap-20261208-1a2b-slug.md         # v2.0 按需保留
│   │   ├── repressed/ repressed-20261208-3c4d-slug.md   # 封存余韵体
│   │   └── dream/     dream-20261208-5e6f-slug.md       # v2.1 启用
│   ├── Graph/                                           # v2.1 启用（含派生导航索引）
│   └── Sealed/                                          # 按需懒创建，物理隔离，0 字节进检索与 prompt
│       ├── sealed-20261208-3c4d.json
│       └── narrative-seal-audit.jsonl
```

### 7.2 防 Bug 命名四条硬规定
1. **所有路径由单一 `src/paths.ts` 工厂生成**：严禁在业务模块散落硬编码路径，系统目录统一英文首字母大写。
2. **稳定英文注释锚点**：`*-page.md`（`<!-- narrative:now/facts/open -->`）、`narrative-horizon.md`（`<!-- narrative:horizon-standing/season -->`）与 `narrative-climate-*.md`（`<!-- narrative:climate-pitfalls/rhythm/tone -->`）的可见中文标题位于锚点外部，人工改标题绝不破坏局部覆写。
3. **跨平台安全 Slug**：过滤 Windows 保留名（`CON/PRN/AUX/NUL/COM1–9/LPT1–9`）、非法字符（`< > : " / \ | ? * # ^ [ ]`）以及中英文逗号（`,`/`，` → `-`），改标题仅更新 frontmatter、**文件名永不漂移**。
4. **物理权限区分 + 原子写**：`scenes/*.md` 强约束 `wx` 独占创建（仅 `sealSessionContent()` 可受审计覆写为零正文墓碑）；全部状态与文档覆写走 `src/fs-atomic.ts` 原子写。

---

## 八、范围边界、当前落地进度与验收指标

### 8.1 v2.0 范围 vs v2.1 后置清单

| 版本 | 范围内容 | 状态 |
|---|---|---|
| **v2.0 灵魂闭环（当前主线）** | `paths.ts` + `fs-atomic.ts`（含 Windows 重试）+ `M1 linguistics`（宪法/肯定式 `GlobalNarrativeStyle`/配额/原话与边界硬校验）+ `M2 session-store`（净化 `turns.jsonl`/分叉统一尺子/并发锁/锚点页/只增 `scenes/`/`seal()`/气候）+ 1,200 token 会话优先严格 3 节点稳定快照 + 900 token 工具尾借阅（2-gram + `quote` + `claims`）+ 精简 `M3 global-store`（双锚点 Horizon/纯姿态 Portrait/共享 journal + `_history/` 20 代备份/手记含 `pinned`/双时间 `claims`）+ 分步 `M5 consolidator`（`v2.1.0` 肯定引导/0-delta 短路/增量游标/全量事务回滚/推理节流/熔断）+ 精简 `M7 dsh-bridge`（4 工具带 `output` ≤320 tokens/当轮 `liveTurn` 校验/UUID 读并写映射/归档级联/密钥脱敏/压测防抖）+ `vault-doctor.mjs` 体检 + `docs/MIGRATION-GUIDE.md` 手动迁移指南 + **Phase 3 朴素 UI**（会话列表/详情/Horizon diff/全局叙事风格设置页） | **Phase 0–2.10 全部后端与架构精简加固已落地并通过 4 轮 DSH 真机验收（8 测试文件 / 57 用例全绿）；随时可开启 Phase 3 朴素 UI** |
| **v2.1 扩展（待 1–2 个月真实数据后再建）** | `dream` 主动生成、完整 M4 双尺度图引擎、独立派生索引与导航层（Derived Navigation Layer）、会话带（Session Ribbon）+ ≤25 节点局部联想星图画布、记忆客厅 3 桌牌、绑定→脱绑可逆升格链 | 未开始（底层 metadata 已 100% 零迁移预留） |

### 8.2 七项验收指标（“防坏”与“成”并重）

测试分为**两层**：每次提交必跑的**确定性层**（4 组黄金事故 Fixture + 57 条单测覆盖代码不变量），以及改 prompt 时手动跑并记入 `docs/PROGRESS.md` 的**活体层**（真实调模型评估文笔与连续性）。

| # | 指标 | 测法 | 验收标准 |
|---|---|---|---|
| 1 | **续写一致性（灵魂核心指标）** | 同一状态多次冷启动，混入 1 份无记忆对照，由你盲选“哪个是它” | 稳定认出；无记忆对照误选率 **< 20%** |
| 2 | **证据真实率** | 抽查 `original` 记忆，原话能否在净化原料/`Evidence/` 中规范化子串命中 | **100%**（代码 Hard Gate 保证） |
| 3 | **回声复燃与错判成正典** | Case 01 回归（含合法 `turnId` + 编造原话拦截、省略 `turnId` 拦截） | **0** |
| 4 | **过度产出（反 Apophenia）** | 平淡常规工程会话平均产出条数；Horizon 合法“不必改”；0-delta 0 次 LLM 调用 | 平淡会话 **≤ 1 条** |
| 5 | **封存零泄露** | Case 04 扩展版（先落 `turns`/`scenes`/`page`/`chapters` 再 `seal()` → 全仓扫描） | `Sealed/` 外 **0 字节** |
| 6 | **整段对话 KV Cache 稳定** | 同会话第 1..N 轮 `systemPrompt.section` SHA-256 哈希变化次数 | **严格仅**在 `session_start` / `post_consolidation` / `post_compaction` 变化 |
| 7 | **后台成本与工具面洁净** | 每场会话后台 LLM 调用次数；4 工具合并描述 token | 仅收尾/抢救/显式触发；4 工具总描述 **≤ 320 tokens** 且全部正确注册 |
