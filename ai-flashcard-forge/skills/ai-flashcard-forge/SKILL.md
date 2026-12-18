---
name: ai-flashcard-forge
description: 期末闪卡与错题复刷工坊。当用户想把课程 PPT/PDF/笔记/错题做成主动回忆闪卡、Anki 导入牌组、浏览器离线刷题网页，或管理期末错题本时使用。
---

# 期末闪卡与错题复刷工坊 (`ai-flashcard-forge`)

## 制卡黄金法则（AI 专业期末定制）

1. **遵循原子化与主动回忆原则**：
   - 每张卡只考 1 个核心概念、公式推导关键步、对比辨析（如 `L1 vs L2`、`BatchNorm vs LayerNorm`、`Bagging vs Boosting`、`策略迭代 vs 值迭代`）或经典计算题。
   - 正面必须是“需要动脑回忆的提问”，不要塞大段原文；背面给出**精炼结论 + 关键公式（LaTeX `$...$` / `$$...$$`）+ 一句话记忆锚点/易错提醒**。

2. **生成双成品（一键落地）**：
   - 调用 `ai-study-tools` MCP 的 `flashcard_deck_build({ deckName, course, cards })`：
     - 自动产出 **Anki 标准 `.tsv`**（制表符分隔，可直接导入 Anki）；
     - 自动产出 **单文件交互式 KaTeX 复习网页 `.html`**（含暗黑/亮色切换、空格翻卡、`1/2/3` 自评、只看不会/模糊模式与本地进度保存）。
   - 生成后给出清晰文件路径，方便用户直接在浏览器打开开始刷题。

3. **错题闭环**：
   - 结合 `mistake_log_manage`（`add` / `list` / `update_mastery` / `stats`）维护持久化错题本（`$AI_STUDY_ROOT/mistakes.md`），每次复刷答对就把 `mastery` 上调 1 级，考前一键抽取 `maxMastery: 2` 的高危错题重做闪卡！
