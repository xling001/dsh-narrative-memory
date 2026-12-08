# dsh-narrative-memory v2 · 阶段进度与审计交接账本

> 架构唯一真源：[ARCHITECTURE.md](./ARCHITECTURE.md)（v2.2 与 Phase 2.10 代码 100% 对齐）｜手动迁移指南：[MIGRATION-GUIDE.md](./MIGRATION-GUIDE.md)
> 包名：`dsh-narrative-memory` | 版本：`2.0.0-alpha.0` | 校验命令：`npm run check`

---

## 阶段总览

| 阶段 | 目标范围 | 状态 | 验收命令 |
|---|---|---|---|
| **Phase 0 & 1** | 独立仓建制 + 灵魂地基与确定性防线（`paths` / `fs-atomic` / `M1` / `M2` / `injector` / 4 组事故 Fixture） | 已完成（审计放行） | `npm run check` |
| **Phase 2 & 2.5** | 灵魂纵向薄切片（`M3` / `M5` / `M7` / 只读旧仓导入）+ 真机前收口 | 已完成（终审放行） | `npm run check` |
| **Phase 2.6（首次真机验收修复）** | 4 个真机 P0 修复（工具 `output` + `exec.agent.session`、正式宿主服务取 `cwd/preset/title`、净化 `turns.jsonl`、`meta.turnCount` 并发锁）+ 5 项 P1 升级（会话优先 + 限量 `pinned`、跨会话借阅、`migrated` 档、slug/README/首写指引） | 已完成（二轮真机实跑主通道全通） | `npm run check` |
| **Phase 2.7（写作与沉淀节律 + 真机细节收口）** | 4 项 P0 闭环（轮内实时候选校验、轮次/空闲/散场/压缩前自动沉淀 + `narrative_consolidate` + 真实 DSH 压缩事件与 `contextPressure` 对齐、工作页空页脚手架与离散滞后提醒、`lastFlushedTurn` 持久化）+ 4 项 P1 原料质量与自愈（旧会话伪默认自愈、合成摘要隔离 + 多段 assistant 拼接、Markdown 表格/代码围栏安全截断、旧仓记忆幂等 `migrated` 回填） | 已完成（三轮真机验收验证引文实时校验、`claims` 与游标持久化） | `npm run check && npm run build` |
| **Phase 2.8（全局治理 + 分叉尺子统一 + 事务防半成品）** | 5 项 P0 硬伤闭环（分叉会话真实本场轮次尺子、Horizon 常驻底盘/本季主线双锚点 + 72h 多项目并行保护、`getLatestHumanEditDiff` 排除首导 + `UNBACKED_USER_EDIT_ATTRIBUTION` 硬闸门、`claims` 非字符串安全强转 + Stage B 原子回滚、`pageUpdatedAtTurn` 旧页自愈与分叉免疫滞后计算）+ 2 项 P1 补强（Portrait 禁写项目名告警、「全局叙事风格」对外命名统一）+ P2 只读体检脚本 `scripts/vault-doctor.mjs` | 已完成（第四轮真机验收放行） | `npm run check && npm run build` |
| **Phase 2.9（Phase 3 前 3 颗防结构债收口螺丝）** | 拒收 `*_status`/`*_state` 瞬时状态栏 claims + `lastVerifiedAt` 预留、空 `evidenceRef` 的 `original` 自动降级 `derived`、`Global/_history/` 整代原子备份与 20 代轮转 | 已完成 | `npm run check && npm run build` |
| **Phase 2.10（全景淬炼、瘦身与后端封板）** | 恢复 KV Cache 铁律、接通正面「一支笔」、修复 8 处缺陷与并发加固、剥离旧仓导入器；**封板收尾**：原话校验区分说话人（防助手自述洗白为 `original`）、提示词收口（全局禁收开发进度 + Portrait ≤5 段）、`appendTurn` 同轮手动沉淀不刷脏、旧 `*_status` 自动归档 | **已封板冻结（8 测试文件 / 58 用例全绿，准入 Phase 3 UI）** | `npm run check && npm run build` |
| **Phase 3（朴素 UI + 全局叙事风格设置页 / v2.1）** | DSH 客户端朴素 UI → 2 周实跑盲测 → v2.1 M4 图 + 独立衍生索引层（Derived Navigation Layer）+ 记忆客厅 | 待开工（后端冻结） | — |

---

## 后端封板声明（2026-12-08 · 进入 Phase 3 前最后收尾）

- **封板收口**：
  1. 原话校验区分 `user` / `assistant`（[src/session-store/session-store.ts](../src/session-store/session-store.ts)、[src/linguistics/lint.ts](../src/linguistics/lint.ts)、[src/consolidator/consolidator.ts](../src/consolidator/consolidator.ts)）：助手自述不再洗白为 `original`；
  2. 提示词两句收口（[src/consolidator/prompts.ts](../src/consolidator/prompts.ts)）：Step 1/2/3 明确阶段进度/版本号/短期调试状态不进全局记忆，Portrait 限制 `≤5` 段合并同类项；
  3. `appendTurn()` 仅在 `record.turn > meta.promotedThroughTurn` 时将 `'promoted'` 退回 `'dirty'`；存量遗留 `*_status` 判断在加载账本时自动归档。
- **明确不做（防后续翻旧账）**：
  - 不新增 `originSceneIds` 回源工具或“按条查出处”模型工具（Phase 3 UI 点击查看来源即可，严控工具面）；
  - 不再扩展代码级属性黑名单，不合并不同工作目录产生的 `project:*` 实体；
  - 进入 Phase 3 后后端内核正式冻结，仅修真故障（数据损坏/泄露/崩溃），不为模型偶发小瑕疵加新防御机制。

---

## Phase 2.10 里程碑记录（2026-12-08 · 全景复盘后的淬炼与瘦身）

1. **恢复 KV Cache 铁律与预算独立分配**：
   - [src/injector/index.ts](../src/injector/index.ts) 与 [src/dsh-bridge/index.ts](../src/dsh-bridge/index.ts) 移除 `post_page_update` 与 `page_stale_reminder` 对 `systemPrompt.section` 的热刷新（滞后提醒只走零 KV 成本的工具尾）；去掉预算分配器 `higherPriorityOmitted` 连坐封杀；`renderPinnedBlock()` 按 `preset` 过滤禁止形态且遇超长条改用 `continue`。
2. **接通正面「一支笔」与肯定性引导**：
   - [src/linguistics/persona.ts](../src/linguistics/persona.ts) 以 `GlobalNarrativeStyle`（肯定性底线契约 + 3 组精准对照例 + `userReferenceLabel`）取代未消费的 5 维数值滑块；[src/global-store/global-store.ts](../src/global-store/global-store.ts) 新增 `readNarrativeStyle()` / `writeNarrativeStyle()` 并真正接入前后台；[src/consolidator/prompts.ts](../src/consolidator/prompts.ts)（`PROMPT_VERSION = 'v2.1.0'`）去掉官僚审查头衔并注入正面笔感对照；收窄 `UNBACKED_USER_EDIT_ATTRIBUTION_RE` 避免误伤业务讨论。
3. **8 处实锤缺陷清零与规模化/并发加固**：
   - 修复 Step 3 `motifSources`/`sources` 字段错配、动态挑选 ≤12 条带摘要与 `tones` 存量记忆（治愈 `.slice(0, 20)` 失明）、Step 3 前先过滤过期 14 天 Portrait 行、0 增量跳过 LLM 早退、同值 `claim` 去重刷新 `lastVerifiedAt`、`narrative_consolidate` 将合法 `no_change` 视为 `ok: true`；
   - 堵死 `createMemory` 缺 `originTurnIds` 绕过 `verifyQuote` 漏洞与 `appendScene` 无依据保留 `original` 漏洞；`habit` 校验 `evidenceSessionIds` 真实性；
   - `buildOriginVerifier(onlySessionIds)` 改为 $O(1)$ 按需作用域加载；Stage B 回滚扩展至 `claims + Horizon/Portrait/journal + digested 源记忆 + B5` 全要素；`HostSessionMap.setMapping()` 改为 read-merge-write；`fs-atomic.ts` 增加 Windows `EPERM`/`EBUSY` 微退避重试；JSONL 读盘增加单行损坏容错；`recallMemories` 升级中文 2-gram + `quote`，`memory_recall` 同步借阅 `claims`；`session/archived` 接线 `archiveAndCascade()` 并记录整理报告日志。
4. **稳健瘦身与真源对齐**：
   - 从插件核心运行时剥离一次性旧仓迁移代码（`src/importer/` 与启动全盘 `backfillLegacySessions`），沉淀为纯人工/通用引导档案 [docs/MIGRATION-GUIDE.md](./MIGRATION-GUIDE.md)；同步对齐 [docs/ARCHITECTURE.md](./ARCHITECTURE.md) 与 [AGENTS.md](../AGENTS.md)。

---

## Phase 2.9 里程碑记录（2026-12-08 · Phase 3 前防结构债收口）

1. **判断库拒收瞬时 `*_status` / `*_state` 状态栏属性 + 预留 `lastVerifiedAt`**：
   - [src/global-store/claims-store.ts](../src/global-store/claims-store.ts) 新增 `isTransientStatusAttribute()`、`TransientStatusClaimError` 与 `confirmClaim()`；[src/consolidator/consolidator.ts](../src/consolidator/consolidator.ts) Stage B1 确定性拒收并记入 `hardGateRejections`；[src/consolidator/prompts.ts](../src/consolidator/prompts.ts)（`PROMPT_VERSION = 'v2.0.3'`）Step 1 明令瞬时状态不得进 claims；`ClaimRecord` 新增可选 `lastVerifiedAt` 供 Phase 3 标出陈旧判断。
2. **守住 `original` 含金量（空 `evidenceRef` 禁止拿 `original`）**：
   - `claims-store.ts` 与 `consolidator.ts` Stage B1 对 `provenance === 'original'` 且 `evidenceRef` 为空的条目自动降级为 `derived` 并记 Soft Warning。
3. **`Global/_history/` 覆写前整代完整备份（借鉴 `drc`）**：
   - [src/paths.ts](../src/paths.ts) 新增 `globalHistoryRoot()` 与 `globalHistorySnapshotFile()`（如 `horizon-rewritebak-20261208-130500.md`、`portrait-humanbak-20261208-130500.md`）；
   - [src/global-store/global-store.ts](../src/global-store/global-store.ts) 在 `writeHorizon()` 与 `writePortrait()` 覆写既有非空内容前原子写入完整旧版快照，默认保留最近 20 代并按时间自动清理最老快照。

---

## Phase 2.8 里程碑记录（2026-12-08）

### 一、5 项 P0 硬伤闭环
1. **[P0-1] 分叉会话轮次尺子统一**：
   - [src/session-store/session-store.ts](../src/session-store/session-store.ts) 新增 `countTurnsAfter()` / `countUnpromotedTurns()`，按本场真实 `turns.jsonl` 中尚未提炼的记录条数计数；
   - [src/dsh-bridge/pressure-flush.ts](../src/dsh-bridge/pressure-flush.ts) 与 [src/dsh-bridge/index.ts](../src/dsh-bridge/index.ts) 全面改传 `unpromotedTurnCount` / `turnsSinceLastFlushCount`，根治分叉会话继承父轮号（如首条即 `turn-12`）导致的 74 秒抢跑与负游标。
2. **[P0-2] Horizon 双锚点 + 72 小时多项目并行保护**：
   - [src/session-store/anchors.ts](../src/session-store/anchors.ts) 与 [src/global-store/global-store.ts](../src/global-store/global-store.ts) 将 `Global/narrative-horizon.md` 升级为 `<!-- narrative:horizon-standing -->`（代码层强制仅 `actor: 'human'` 可改）与 `<!-- narrative:horizon-season -->`（模型仅可更新此段，旧单段自动平滑迁入 `season`）；[src/injector/index.ts](../src/injector/index.ts) 注入前剥离锚点注释；
   - [src/consolidator/consolidator.ts](../src/consolidator/consolidator.ts) 与 [src/consolidator/prompts.ts](../src/consolidator/prompts.ts)（`PROMPT_VERSION = 'v2.0.2'`）在 Step 2 注入近 72 小时其他项目活跃会话列表与 `< 6` 轮短会话默认 `no_change` 提示。
3. **[P0-3] 封死替用户编造删改动作**：
   - `GlobalStore.getLatestHumanEditDiff()` 排除 `previousText.trim().length === 0` 的首次导入/建档记录；
   - [src/linguistics/lint.ts](../src/linguistics/lint.ts) 新增 Hard Gate `UNBACKED_USER_EDIT_ATTRIBUTION`，当 `hasHumanEditDiff === false` 时直接拒写含「你把这页/你改了/你删了/你剪短/你收走」的 Horizon 正文。
4. **[P0-4] `claims` 非字符串安全强转 + Stage B 事务原子回滚**：
   - [src/global-store/claims-store.ts](../src/global-store/claims-store.ts) 新增 `coerceClaimText()` 与 `snapshotRaw()` / `restoreRaw()`，非字符串入参安全强转并记 Soft Warning；
   - `Consolidator` Stage B 提前内存校验并保留 `claims.json` 快照，中途任何提交异常立即原子回滚 `claims.json` 并清理新写手记，严格守住三不原则。
5. **[P0-5] `pageUpdatedAtTurn` 旧页自愈与工作页分叉免疫滞后计算**：
   - `backfillSessionMetadata()` / `backfillLegacySessions()` 自动为非空旧工作页补齐 `pageUpdatedAtTurn`；工作页滞后改按本场 `turns.jsonl` 中位于 `pageUpdatedAtTurn` 之后的真实轮次数计算，尾行精确露出 `（本页写于第 N 轮，已推进 M 轮，若主线有变请顺手更新）`。

### 二、P1 规则补强与 P2 体检脚本
6. **[P1-1] Portrait 禁写具体项目名**：Step 3 提示词明令禁止项目名/履历句；`lint.ts` 新增 Soft Warning `PORTRAIT_CONTAINS_PROJECT_NAME`。
7. **[P1-2] 对外命名统一**：保持 `narrative-persona.json` 文件名兼容，[src/vault-readme.ts](../src/vault-readme.ts) 与 [docs/ARCHITECTURE.md](./ARCHITECTURE.md) 统一称谓为「全局叙事风格（全局叙事设置）」。
8. **[P2] 只读体检脚本**：新增 [scripts/vault-doctor.mjs](../scripts/vault-doctor.mjs)，一键只读巡检崩溃半成品、`turnCount` 漂移、伪默认/未知项目、空壳工作页与 Horizon 双锚点状态。

---

## Phase 2.7 里程碑记录（2026-12-08）

### 一、P0 节律、真机宿主对齐与闭环修复（4 项 + 2 处真机宿主事件/压力对齐）
1. **[P0-1] 轮内 `narrative_capture` 实时缓冲引文校验（不削弱 Case 01 硬闸门）**：
   - [src/session-store/session-store.ts](../src/session-store/session-store.ts) 的 `appendScene()` 新增 `options.liveTurn` 实时候选；[src/dsh-bridge/index.ts](../src/dsh-bridge/index.ts) 在工具执行时计算真实进行中轮次 `inFlightTurn = max(acc.turn, meta.turnCount) + 1` 并传入本轮已净化 `acc.userParts`/`assistantParts`/`actions`。
   - 命中本轮实时缓冲或历史 `turns.jsonl` 即标 `quoteVerified: true, provenance: 'original'`；伪造引文继续硬降级为 `derived`。
2. **[P0-2] 全局沉淀多路自动节律 + 手动工具 `narrative_consolidate` + 真实 DSH 压缩/压力对齐**：
   - [src/dsh-bridge/pressure-flush.ts](../src/dsh-bridge/pressure-flush.ts) 的 `parsePressureValue()` 兼容 DSH 真机 `{ pressureTokens, projectedTokens, contextWindow }` 返回形，并新增**轮次节律**（未提炼 `>= 12` 轮自动沉淀）；
   - [src/dsh-bridge/index.ts](../src/dsh-bridge/index.ts) 新增 **15 分钟空闲自动沉淀**（未提炼 `>= 4` 轮或 `>= 1` 条 `scene`）、**会话散场钩子**（`session/disposed` / `session/archived` 优雅探测）、**压缩前抢救**（`compaction/start`）及真实压缩后刷新（`thread/compacted` / `compaction/end` / `session/compacted`）；
   - [src/dsh-bridge/tools.ts](../src/dsh-bridge/tools.ts) 新增第 4 个极简工具 `narrative_consolidate`（带 DSH 必填 `output: { schema, render }`，4 工具合并描述严格 `<= 320 tokens`）。
3. **[P0-3] 【本场工作页】空页脚手架与离散滞后提醒（守住 KV Cache）**：
   - [src/injector/index.ts](../src/injector/index.ts) 当 `sessionPage` 三区皆空时输出 2 行极简脚手架，不再整块消失；
   - `SessionMeta` 新增持久化 `pageUpdatedAtTurn`；仅在 `post_page_update` 及每周期首次跨越 `>= 6` 轮滞后门槛时离散刷新一次快照（其余轮次字节级不变），并在 `narrative_capture` / `memory_recall` 返回尾附零 KV Cache 成本轻提醒。
4. **[P2 闭环] `lastFlushedTurn` 持久化写回 `meta.json`**：
   - 新增 `SessionStore.advanceLastFlushedTurn()` 与 `ContextPressureGuard.hydrateLastFlushedTurn()`，重启 DSH 后自动恢复已刷轮次。

### 二、P1 原料质量与旧档自愈（4 项）
5. **[P1-1] 启动/加载旧会话自动 `backfill` 伪默认值**：新增 `SessionStore.backfillSessionMetadata()` 与 `backfillLegacySessions()`，自动将旧会话残留的 `default-project` / `DSH 会话 session-` 修复为宿主服务真实值或诚实 `'unknown'` + 首条真话标题。
6. **[P1-2] 合成摘要隔离 + 多段 `assistant/message` 拼接**：新增 `isSyntheticHarnessMessage()` 识别 DSH checkpoint / 压缩摘要并标 `synthetic: true`（排除出 `listTurns`、引文校验与提炼）；`assistant/message` 改为按轮去重拼接，不再覆盖丢弃工具调用前文本。
7. **[P1-3] `clipRawText()` Markdown 结构感知截断**：截断点落入 Markdown 表格或围栏代码块（```` ``` ```` / `~~~`）内部时整块回退，杜绝残表残代码块入库。
8. **[P1-4] 旧仓记忆幂等 `provenance` 回填（`derived` → `migrated`）**：[src/importer/legacy-importer.ts](../src/importer/legacy-importer.ts) 新增 `backfillLegacyMigratedProvenance()` 及 CLI [scripts/backfill-legacy-provenance.mjs](../scripts/backfill-legacy-provenance.mjs)，原地升级不重复建文件。

---

## Phase 2.6 里程碑记录（2026-12-08）

### 一、4 个真机 P0 闭环
1. **[P0-1] DSH 工具 `output: { schema, render }` + `exec.agent.session` 解包**：
   - [src/dsh-bridge/tools.ts](../src/dsh-bridge/tools.ts) 为 `narrative_capture` / `narrative_page_update` / `memory_recall` 补齐 `output: { schema, render }`（3 工具合并描述仍 ≤ 300 tokens）；
   - [src/dsh-bridge/host-session-map.ts](../src/dsh-bridge/host-session-map.ts) 的 `unwrapHostSessionObject()` / `extractHostSessionFacts()` 支持解包 `exec.agent.session` 与 `context.agent.session`；
   - [src/dsh-bridge/index.ts](../src/dsh-bridge/index.ts) 新增 `formatErrorDetail()`，彻底消除日志打印空 `{}`。
2. **[P0-2] 正式宿主服务探测 `cwd` / `preset` / `title` + 诚实 `'unknown'` 降级**：
   - 新增 `queryHostServicesMetadata()` 安全探测 `workingDirectory.get()`、`agentPresets.presetForSession()`、`sessionTitle`；
   - `normalizeHostPreset()` 已把 `companion`/`writing`/`legal` 置于 `engineering`（含 `cc`/`lean`/`ptc`）之前；
   - 标题退回「首条净化后用户消息前 14 字 → `第 N 场 · MM-DD`」，彻底消除 `DSH 会话 session-`；取不到 `cwd`/`preset` 显式落 `'unknown'` 并记告警。
3. **[P0-3] 净化 `turns.jsonl` 原料层**：
   - 新增 `stripHarnessRuntimeBlocks()` 彻底剥离 `<system-reminder>`、`Time sampled...`、`Browser time zone...`、`Elapsed since...`、`The user changed...` 与 `…（中略）…`；
   - `clipRawText()` 改为按句末/换行自然截断，`…（中略）…` 仅移至 `src/consolidator/prompts.ts`（`clipExcerptForPrompt`）用于整理模型摘录展示。
4. **[P0-4] `SessionStore` per-session 串行锁 + `meta.turnCount` 精确对齐**：
   - 所有会话写盘经 `withSessionLock()` 串行化，`appendTurn` 将 `meta.turnCount` 直接对齐到 `turns.jsonl` 实际写入行数，补并发单测验证零漂移。

### 二、5 项 P1 规格升级与细节修净
5. **[P1-1] 「会话优先，一支笔」裁切顺序 + 限量 `pinned` 氛围锚点**：
   - [src/injector/index.ts](../src/injector/index.ts) 裁切优先级调整为 `writingFloor（永不裁）→ sessionPage → climate → pinned（≤3 条且 ≤300 tokens）→ horizon（可裁）→ portrait`；物理拼接严守静→动保 KV Cache；
   - `GlobalMemoryRecord` 新增 `pinned?: boolean` 与 `setMemoryPinned()` / `listPinnedMemories()`；[docs/ARCHITECTURE.md](./ARCHITECTURE.md) 新增 §9.3 定稿。
6. **[P1-2] 跨会话「借阅」**：`recallMemories` / `assembleRecallPayload` 附带 `originSessionId` / `originTurnIds` 来源指针与 `quote`；`memory_recall` 支持 `query: "session:<nsId>"` 只读借阅指定历史会话的此刻页与第一现场。
7. **[P1-3] `'migrated'` 来源分档**：`MemoryProvenance` 扩展为 `'original' | 'migrated' | 'derived' | 'echo'`；[src/importer/legacy-importer.ts](../src/importer/legacy-importer.ts) 解析 `source_episodes`/`evidence`，带 `quote` 与回源线索者标 `'migrated'` 并汇报 `migratedAsEvidenceCount` / `derivedOnlyCount`。
8. **[P1-4] 细节修净**：`toSafeSlug()` 将 `,` / `，` 统一替换为 `-`；[src/vault-readme.ts](../src/vault-readme.ts) 诚实标明按需懒创建文件；`narrative_page_update` 明确首写时机指引。

---

## 真机复验入口

1. 重启 DSH 桌面端，新开会话问 **“列出你现在所有可调用的工具”**，确认 4 个工具（`narrative_capture` / `narrative_page_update` / `memory_recall` / `narrative_consolidate`）均就位。
2. 当轮让模型用 `narrative_capture` 抓一句刚说出口的原话，核对落盘为当前轮 `turn` 且 `quoteVerified: true, provenance: "original"`。
3. 直接让模型调一次 `narrative_consolidate`（或输入 `/compact`）端到端实测后台 3 步 LLM 提炼闭环，并核对 `meta.promotedThroughTurn`、`meta.lastFlushedTurn` 与 `Global/` 产物。
4. 可按需运行 `node scripts/vault-doctor.mjs "<your-vault-path>"` 做全库只读体检。
