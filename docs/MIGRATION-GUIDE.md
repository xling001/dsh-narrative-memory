# 叙事记忆 v2 手动迁移与目录结构引导档案

> 插件本体专注当下运行与日常沉淀，不内置其他记忆插件的自动迁移器。如果你有旧版笔记、对话摘录或其他工具导出的记忆，可以随时照这份引导档案**手动挑选迁移**（也可以把这份档案连同旧笔记交给任意 AI 助手帮你整理成标准格式）。

---

## 一、迁移前的叙事取向（先选对，再动手）

1. **只搬“人味与骨血”，不搬流水账**：
   - 值得搬进来的，是能让你和助手跨越时间感到“还是同一个人”的内容：**有原话温度的现场瞬间**、**真正被验证过的长期决定/偏好**、**跨多场反复出现的协作习惯**、以及你亲手定调的**常驻底盘**。
   - 旧版 RAG 知识库、过期任务清单、一次性的报错日志、已经作废的旧方案，**一律不必搬**——搬进来只会污染当下工作。
2. **句法即氛围**：
   - 我们的记忆不是冷冰冰的数据库，每种文件有自己的**人称与时态**：模型读到这些句子时，会被句子本身的结构自然带入对应的氛围与声线。

---

## 二、目录结构与文件格式速查（唯一事实源：`NarrativeVault/`）

```text
NarrativeVault/
├── Global/
│   ├── narrative-horizon.md             # L3 此刻视界（双锚点：常驻底盘 + 本季主线）
│   ├── narrative-portrait.md            # 我眼里的你（可换人称观察，不写具体项目名）
│   ├── narrative-persona.json           # 全局叙事风格（底线契约 + 正反笔感对照例）
│   ├── narrative-claims.json            # 双时间可核验判断账本（系统维护，建议由对话自然沉淀）
│   └── Memories/
│       ├── verbatim/                    # 第一现场手记（须带真实原话 quote 或工具依据）
│       ├── note/                        # 少量非结构化备忘
│       ├── habit/                       # 跨多场反复出现的协作习惯
│       └── motif/                       # 串联多处旧片段的织线
└── Projects/
    └── <project-slug>/
        └── narrative-climate-<slug>.md  # 可选项目气候（三栏：这里的坑 / 她的节奏 / 我的语气）
```

---

## 三、四类核心文件的标准写法模板

### 1. `Global/narrative-horizon.md`（推荐第一个手写）

- `<!-- narrative:horizon-standing -->` 内部为**常驻底盘**（代码强约束仅人类可改，模型永远不会覆写）；
- `<!-- narrative:horizon-season -->` 内部为**本季主线**（模型可顺着你的推进更新）。

```markdown
---
last_edited_by: "human"
updatedAt: "2026-12-08T00:00:00.000Z"
consecutiveNoChangeCount: 0
version: 1
---

## 常驻底盘
<!-- narrative:horizon-standing -->
用第一人称「我」写你希望长期不变的边界、相处底色与不妥协的原则（3–6 句即可）。
<!-- /narrative:horizon-standing -->

## 本季主线
<!-- narrative:horizon-season -->
用现在进行体写当下正在推进的 1–3 条主要方向；多项目并行时各留一两句，不必写成长篇日记。
<!-- /narrative:horizon-season -->
```

### 2. `Global/Memories/<kind>/<kind>-<YYYYMMDD>-<4位十六进制>-<短slug>.md`

文件名示例：`verbatim-20261208-a1b2-别猜直接看真实输出.md`（避免逗号与 Windows 非法字符）。

```markdown
---
id: "verbatim-20261208-a1b2-别猜直接看真实输出"
kind: "verbatim"
title: "别猜，直接看真实输出"
slug: "别猜直接看真实输出"
dateStamp: "20261208"
shortId: "a1b2"
createdAt: "2026-12-08T00:00:00.000Z"
updatedAt: "2026-12-08T00:00:00.000Z"
provenance: "migrated"
originSessionId: "ns-20261207-legacy"
originSceneIds: []
originTurnIds: []
digestedIds: []
supersededBy: ""
tinted: true
tones:
  - "较真"
  - "清醒"
pinned: false
binding: "detached"
detachedAt: "2026-12-08T00:00:00.000Z"
projectSlug: ""
status: "active"
quote: "别猜，直接看真实输出"
---

核对构建日志时她说“别猜，直接看真实输出”，我当场改掉了凭印象做的旧判断。
```

**迁移字段要点**：
- **`provenance`**：带真实原话与明确出处的旧手记标 `"migrated"`；纯综合归纳标 `"derived"`；绝不标 `"echo"`。
- **`binding`**：跨项目长期有效的手记标 `"detached"`；只属于特定项目的标 `"project"` 并填 `projectSlug`。
- **`pinned`**：最能代表你们共同默契的 **1–3 条**可设为 `true`，它们会直接进入开场快照营造氛围感。

### 3. `Global/narrative-portrait.md`（可选）

- 必须**可换人称**（不写「我记得那天」），**不写具体项目名或履历句**，只写跨项目稳定的协作姿态、做法与判断顺序；
- 近况行可在行尾附 `<!-- seen:YYYY-MM-DD -->`，超过 14 天后系统会自动自然淡出。

### 4. `Global/narrative-persona.json`（全局叙事风格，可选）

如需微调“这支笔”的整体声线，可创建该 JSON，自定义 `userReferenceLabel`、`writingFloor.lines`（3–5 条肯定性底线引导）与 `contrastExamples`（2–4 组 `prefer / avoid` 对照例），下次开新会话或后台整理即自动生效。
