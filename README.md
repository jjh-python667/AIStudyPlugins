# AI 专业学习插件工坊 · AI Study Plugins

面向人工智能专业本科生（机器学习、深度学习、概率统计、矩阵论、最优化、算法与论文精读）的本地 Agent 插件套件与零依赖 MCP 工具集。

*A local-first suite of 4 AI undergraduate study plugins and a zero-dependency Node.js MCP server (`ai-study-tools` v1.1) for lecture extraction, active-recall flashcards, FSRS-5 workbench sync, mistake tracking, and arXiv/Wikipedia research.*

> **配套本地工作台**：与 [**`jjh-python667/ai-finals-workbench`**](https://github.com/jjh-python667/ai-finals-workbench)（零依赖 Node.js + FSRS-5 间隔重复 + 离线 KaTeX + 限时模拟考与错题闭环）无缝共享同一 `$AI_STUDY_ROOT` 目录。

---

## 包含插件 · Included Plugins

| 插件目录 | 显示名称 | 核心能力 |
| :--- | :--- | :--- |
| [`ai-finals-coach/`](./ai-finals-coach) | **AI 期末冲刺教练** | 讲义解析、考点与公式速查、SymPy/NumPy 强制数值验算、苏格拉底式逐题抽背，并内置 `ai-study-tools` MCP 服务 |
| [`ai-paper-reader/`](./ai-paper-reader) | **AI 论文精读与复现** | arXiv 文献检索与 BibTeX 生成、三遍精读模板、张量维度拆解与最小 PyTorch 复现 |
| [`ai-flashcard-forge/`](./ai-flashcard-forge) | **期末闪卡 & 错题工坊** | 一键生成 `.deck.json` + Anki 2.1.54+ `.tsv` + 100% 离线 KaTeX 交互式刷题网页三件套，支持完形填空/分步推导与高危错题急救导出 |
| [`ai-math-visualizer/`](./ai-math-visualizer) | **AI 算法与公式可视化** | 借助 Matplotlib / SymPy / 零依赖交互 HTML 绘制优化轨迹、Attention 维度流、SVM 间隔与搜索树 |

插件市场索引位于 [`.agents/plugins/marketplace.json`](./.agents/plugins/marketplace.json)。

---

## 内置 MCP 服务 · `ai-study-tools` (v1.1)

[`ai-finals-coach/runtime/ai-study-mcp.mjs`](./ai-finals-coach/runtime/ai-study-mcp.mjs) 仅使用 Node.js 内置标准库（Node.js 20+，零 `npm` 第三方依赖），通过 stdio JSON-RPC 提供 6 项工具：

| 工具名 | 作用 | 外部依赖 |
| :--- | :--- | :--- |
| `arxiv_search` | 调用官方 arXiv Atom API 检索论文并返回标准 BibTeX | 联网（Node 内置 `fetch`） |
| `arxiv_get_paper` | 按 arXiv ID 拉取元数据、BibTeX 并可选下载 PDF | 联网（Node 内置 `fetch`） |
| `wikipedia_lookup` | 查询中文/英文维基百科概念定义与关联词条 | 联网（Node 内置 `fetch`） |
| `study_material_extract` | 提取 `.md` / `.txt` / `.tex` / `.py` / `.csv` / `.ipynb` 及 `.pdf` / `.pptx` / `.docx` 讲义结构 | `.pdf`/`.pptx`/`.docx` 需 Python 3 与 `pypdf` / `python-pptx` / `python-docx` |
| `flashcard_deck_build` | 同步生成 `.deck.json`（确定性卡片 ID）+ Anki 2.1.54+ 元数据头 `.tsv` + 100% 离线 KaTeX `.html`，支持 `basic` / `cloze` / `derivation` 题型、`hint` / `steps` / `sourceRef` 与工作台直链 | 零依赖 |
| `mistake_log_manage` | 管理持久化错题本（`mistakes.json` + 带课程统计表的 `mistakes.md`），支持 `list` / `stats` / `add` / `update_mastery` / `delete` / `export_flashcards`（一键将高危错题打包为 FSRS 急救牌组）及 `tags` / `source` / `cardId` 追踪 | 零依赖 |

### v1.1 升级亮点 · What's New in v1.1

- **FSRS-5 工作台无损同步**：`flashcard_deck_build` 新增 `.deck.json` 伴生文件并采用基于 `deck + front` 的确定性卡片 ID，重复更新牌组时不会丢失 [**AI 期末冲刺工作台**](https://github.com/jjh-python667/ai-finals-workbench) 中已积累的 FSRS-5 记忆参数。
- **完形填空与数学分步推导**：支持 `cardType: "basic" | "cloze" | "derivation"`、`{{c1::答案::提示}}` 挖空、`steps` 逐行渐进展开、`hint` 提示与 `sourceRef` 溯源，并生成带 Anki 2.1.54+ 自动导入头的 `.tsv`。
- **100% 离线 KaTeX 单页 HTML**：生成的 `.html` 移除外部 CDN 强依赖，优先加载工作台本地离线 KaTeX 资源（`../app/vendor/katex/`）并提供顶栏直达 `http://127.0.0.1:18777/#deck=<slug>`。
- **高危错题一键急救**：`mistake_log_manage` 新增 `action: "export_flashcards"`，按课程与 `maxMastery` 筛选高危错题自动生成三件套急救牌组。
- **跨进程原子文件锁**：新增共享模块 [`ai-finals-coach/runtime/study-files.mjs`](./ai-finals-coach/runtime/study-files.mjs)（`withStudyLock` + `writeBatch` 批量暂存与回滚），确保 MCP 与本地工作台并发写入 `mistakes.json` / 闪卡文件时零损坏。

---

## 快速开始 · Quick Start

### 1. 环境要求

- **Node.js 20+**（用于运行 `ai-study-mcp.mjs`）
- **Python 3.9+**（可选，仅在解析 `.pdf` / `.pptx` / `.docx` 或数学验算/绘图时需要）：
  ```bash
  pip install pypdf python-pptx python-docx sympy numpy matplotlib
  ```

### 2. 配置学习资料目录（可选联动工作台）

通过环境变量 `AI_STUDY_ROOT` 指定讲义、闪卡与错题本存储目录（建议指向本地克隆的 [`ai-finals-workbench`](https://github.com/jjh-python667/ai-finals-workbench) 根目录）；未设置时自动回退到同级工作区 `Study/` 或 `~/AIStudyWorkspace`。

```powershell
$env:AI_STUDY_ROOT = "$HOME\ai-finals-workbench"
```

### 3. 本地自检与冒烟测试

运行内置零网络依赖冒烟测试（验证所有插件 manifest JSON、`initialize` / `ping` / `tools/list`、`study_material_extract`、`flashcard_deck_build` 三件套与 `cloze`/`derivation`、以及 `mistake_log_manage` 含 `export_flashcards` 全生命周期）：

```bash
node scripts/smoke-test.mjs
```

---

## 目录结构

```text
AIStudyPlugins/
├── .agents/plugins/marketplace.json
├── ai-finals-coach/
│   ├── .codex-plugin/plugin.json
│   ├── .mcp.json
│   ├── assets/icon.svg
│   ├── runtime/
│   │   ├── ai-study-mcp.mjs
│   │   └── study-files.mjs
│   └── skills/ai-finals-coach/SKILL.md
├── ai-flashcard-forge/
├── ai-math-visualizer/
├── ai-paper-reader/
├── scripts/smoke-test.mjs
├── LICENSE
└── README.md
```

---

## License

[MIT](./LICENSE)
