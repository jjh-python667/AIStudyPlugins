---
name: ai-flashcard-forge
description: 期末闪卡与错题复刷工坊。当用户想把课程 PPT/PDF/笔记/错题做成主动回忆闪卡、Anki 导入牌组、浏览器离线刷题网页，或同步到本地 FSRS-5 期末冲刺工作台与错题本时使用。
---

# 期末闪卡与错题复刷工坊 (`ai-flashcard-forge`)

## 制卡黄金法则（AI 专业期末定制）

1. **遵循原子化与主动回忆原则（3 种题型按需搭配）**：
   - 每张卡只考 1 个核心概念、公式推导关键步、对比辨析（如 `L1 vs L2`、`BatchNorm vs LayerNorm`、`Bagging vs Boosting`、`Q-Learning vs SARSA`）或经典计算题。
   - 合理选用 `cardType` 与可选字段：
     - `"basic"`（默认）：经典主动回忆问答卡；正面提问，背面给出精炼结论 + LaTeX 公式（`$...$` / `$$...$$`）+ 易错提醒，可附 `hint` 提示。
     - `"cloze"`：公式与定义完形填空卡，使用 Anki 风格 `{{c1::答案::提示}}`（注意避免将 `{{c...}}` 嵌套在 `$$...$$` 内部，推荐把 `$...$` 写在 `{{c1::$...$::提示}}` 中）。
     - `"derivation"`：高频数学推导卡，将逐步推导过程拆成 `steps: ["第1步...", "第2步...", ...]`，在工作台和离线网页中支持按 `N` 逐行渐进展开！
   - 建议填写 `tags` 与 `sourceRef`（如讲义页码/章节名），方便考前按课程或标签过滤刷题。

2. **生成同步三件套 & 无缝接入 FSRS-5 工作台**：
   - 调用 `ai-study-tools` MCP 的 `flashcard_deck_build({ deckName, course, cards })` 自动输出三份同步文件到 `$AI_STUDY_ROOT/flashcards/`：
     1. **`<slug>.deck.json`**：带确定性卡片 ID 的结构化牌组，打开本地 **AI 期末冲刺工作台**（运行 `启动AI期末冲刺工作台.bat` 访问 `http://127.0.0.1:18777`）即可无损自动同步并启用 FSRS-5 间隔重复调度、热力图与限时模拟考，重复生成也不会丢失已积累的记忆参数！
     2. **`<slug>.tsv`**：附带 Anki 2.1.54+ 标准元数据头（`#separator:tab` / `#html:true` / `#deck:` / `#tags column:3`），桌面端 Anki 一键导入即可自动识别牌组与标签。
     3. **`<slug>.html`**：**100% 离线 KaTeX 独立刷题页**（零外部 CDN，直接引用本地 `../app/vendor/katex/`），支持挖空点击展开、分步推导、`H` 提示、4 档 FSRS 风格自评（`1 重来 / 2 困难 / 3 良好 / 4 容易`）以及顶栏「🚀 在 AI 期末冲刺工作台打开 (FSRS-5)」直链。
   - 生成后给出清晰文件路径和 `workbenchUrl`（`http://127.0.0.1:18777/#deck=<slug>`），方便用户直接刷卡。

3. **错题闭环与一键急救牌组**：
   - 结合 `mistake_log_manage`（`add` / `list` / `update_mastery` / `stats` / `delete`）维护持久化错题本（`$AI_STUDY_ROOT/mistakes.json` 与带课程统计表的 `mistakes.md`），支持记录 `tags`、`source` 与关联闪卡 `cardId`。
   - 考前复盘时，直接调用 `mistake_log_manage({ action: "export_flashcards", maxMastery: 2, course?, deckName? })`，自动筛选高危错题并调用 `flashcard_deck_build` 一键生成「高危错题急救牌组」（含 `.deck.json` + `.tsv` + 离线 `.html`）！
