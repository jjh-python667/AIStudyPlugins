# 更新日志 · Changelog

## v1.1.0 · 2026-12-19

### 中文

- 发布四个学习插件与 ai-study-tools 1.1.0，保留六个 MCP 工具的名称与顺序。
- 生成 JSON 牌组、Anki TSV 与离线 HTML，支持完形填空、分步推导和高危错题导出。
- 移除开发机固定路径，区分学习数据与受信任的工作台代码目录。与工作台共享写锁，更新卡片时保留复习进度。
- 增加插件清单、图标、技能入口和 MCP 配置校验，支持独立冒烟与双仓并发测试。

### English

- Four plugins and ai-study-tools 1.1.0 retain the original six MCP tool names and order.
- Export JSON, Anki TSV and offline HTML decks with cloze cards, derivations and mistake review.
- Portable data and trusted application paths replace a machine-specific fallback. Shared locks protect paired writes and review history.
- CI validates manifests, assets, skill entry points and offline MCP behavior.

[快速开始 / Quick start](https://github.com/jjh-python667/AIStudyPlugins#readme)
