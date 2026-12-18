# AI 专业学习插件工坊 · AI Study Plugins

面向人工智能专业本科生（机器学习、深度学习、概率统计、矩阵论、最优化、算法与论文精读）的本地 Agent 插件套件与零依赖 MCP 工具集。

*A local-first suite of 4 AI undergraduate study plugins and a zero-dependency Node.js MCP server (`ai-study-tools`) for lecture extraction, active-recall flashcards, mistake tracking, and arXiv/Wikipedia research.*

---

## 包含插件 · Included Plugins

| 插件目录 | 显示名称 | 核心能力 |
| :--- | :--- | :--- |
| [`ai-finals-coach/`](./ai-finals-coach) | **AI 期末冲刺教练** | 讲义解析、考点与公式速查、SymPy/NumPy 强制数值验算、苏格拉底式逐题抽背，并内置 `ai-study-tools` MCP 服务 |
| [`ai-paper-reader/`](./ai-paper-reader) | **AI 论文精读与复现** | arXiv 文献检索与 BibTeX 生成、三遍精读模板、张量维度拆解与最小 PyTorch 复现 |
| [`ai-flashcard-forge/`](./ai-flashcard-forge) | **期末闪卡 & 错题工坊** | 一键生成 Anki 标准 `.tsv` 牌组 + 单文件离线 KaTeX 交互式刷题网页，联动持久化错题本 |
| [`ai-math-visualizer/`](./ai-math-visualizer) | **AI 算法与公式可视化** | 借助 Matplotlib / SymPy / 零依赖交互 HTML 绘制优化轨迹、Attention 维度流、SVM 间隔与搜索树 |

插件市场索引位于 [`.agents/plugins/marketplace.json`](./.agents/plugins/marketplace.json)。

---

## 内置 MCP 服务 · `ai-study-tools`

[`ai-finals-coach/runtime/ai-study-mcp.mjs`](./ai-finals-coach/runtime/ai-study-mcp.mjs) 仅使用 Node.js 内置标准库（Node.js 20+，零 `npm` 第三方依赖），通过 stdio JSON-RPC 提供 6 项工具：

| 工具名 | 作用 | 外部依赖 |
| :--- | :--- | :--- |
| `arxiv_search` | 调用官方 arXiv Atom API 检索论文并返回标准 BibTeX | 联网（Node 内置 `fetch`） |
| `arxiv_get_paper` | 按 arXiv ID 拉取元数据、BibTeX 并可选下载 PDF | 联网（Node 内置 `fetch`） |
| `wikipedia_lookup` | 查询中文/英文维基百科概念定义与关联词条 | 联网（Node 内置 `fetch`） |
| `study_material_extract` | 提取 `.md` / `.txt` / `.tex` / `.py` / `.csv` / `.ipynb` 及 `.pdf` / `.pptx` / `.docx` 讲义结构 | `.pdf`/`.pptx`/`.docx` 需 Python 3 与 `pypdf` / `python-pptx` / `python-docx` |
| `flashcard_deck_build` | 同时生成 Anki `.tsv` 与单文件离线交互 KaTeX 闪卡网页 `.html` | 零依赖 |
| `mistake_log_manage` | 管理持久化错题本（`mistakes.json` + 自动渲染 `mistakes.md`，支持 `list`/`stats`/`add`/`update_mastery`/`delete`） | 零依赖 |

---

## 快速开始 · Quick Start

### 1. 环境要求

- **Node.js 20+**（用于运行 `ai-study-mcp.mjs`）
- **Python 3.9+**（可选，仅在解析 `.pdf` / `.pptx` / `.docx` 或数学验算/绘图时需要）：
  ```bash
  pip install pypdf python-pptx python-docx sympy numpy matplotlib
  ```

### 2. 配置学习资料目录

通过环境变量 `AI_STUDY_ROOT` 指定讲义、闪卡与错题本存储目录；未设置时自动回退到同级工作区 `Study/` 或 `~/AIStudyWorkspace`。

```powershell
$env:AI_STUDY_ROOT = "$HOME\AIStudyWorkspace"
```

### 3. 本地自检与冒烟测试

运行内置零网络依赖冒烟测试（验证所有插件 manifest JSON、`initialize` / `ping` / `tools/list`、`study_material_extract`、`flashcard_deck_build` 与 `mistake_log_manage` 全生命周期）：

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
│   ├── runtime/ai-study-mcp.mjs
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
