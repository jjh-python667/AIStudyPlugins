# AIStudyPlugins · AI 专业学习插件工坊

[![CI](https://github.com/jjh-python667/AIStudyPlugins/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jjh-python667/AIStudyPlugins/actions/workflows/ci.yml)
[![License MIT](https://img.shields.io/badge/license-MIT-238636.svg)](LICENSE)
[![Node.js 22 and 24](https://img.shields.io/badge/Node.js-22%20%7C%2024-43853d.svg)](.github/workflows/ci.yml)

用 **4 个学习插件、6 个 MCP 工具**将讲义变成可复习的闪卡，把模拟考中的错题整理成下一轮练习。可以独立使用，也可以与 [AI 期末冲刺工作台](https://github.com/jjh-python667/ai-finals-workbench) 共享学习目录。

*Four study plugins and a local stdio MCP server. Extract lecture notes, build Anki and HTML decks, and track mistakes with optional FSRS-5 workbench integration.*

[插件市场索引](.agents/plugins/marketplace.json) · [MCP 入口](ai-finals-coach/.mcp.json) · [更新日志](CHANGELOG.md) · [报告问题](https://github.com/jjh-python667/AIStudyPlugins/issues/new/choose)

## 克隆与自检

安装 [Node.js](https://nodejs.org/) 20+，推荐 22 或 24。无需安装 npm 依赖、填写密钥或连接工作台。

```sh
git clone https://github.com/jjh-python667/AIStudyPlugins.git
cd AIStudyPlugins
node scripts/check-manifests.mjs
node scripts/smoke-test.mjs
```

看到 `AIStudyPlugins smoke-test PASSED` 即完成自检。测试使用临时目录，核对六个工具的名称和顺序，实际调用讲义抽取、制卡和错题管理。三个联网工具不会发出请求。

## 接入客户端

支持本地插件市场的客户端可从 [marketplace.json](.agents/plugins/marketplace.json) 发现四个插件。只需要 MCP 时，在支持 **stdio** 的客户端设置以下参数。

| 选项 | 填写内容 |
| --- | --- |
| 服务名 | `ai-study-tools` |
| 命令 | `node` |
| 工作目录 | 本仓库下 `ai-finals-coach` 的绝对路径 |
| 参数 | `./runtime/ai-study-mcp.mjs`，不支持工作目录时改为该文件的绝对路径 |
| 数据目录 | `AI_STUDY_ROOT`，建议显式设为工作台根目录，或一个单独的可写目录 |
| 可选的工作台代码 | `AI_STUDY_WORKBENCH`，只填写受信任的工作台仓库根目录，用于加载增强版讲义解析模块 |

从仓库根目录也可以执行 `node ai-finals-coach/runtime/ai-study-mcp.mjs`。服务通过标准输入输出接收 JSON-RPC，启动后等待消息。它不占用 HTTP 端口。

| 插件 | 示例请求 |
| --- | --- |
| [期末冲刺教练](ai-finals-coach) | 从这份讲义提取核心考点，按章节逐题抽问 |
| [论文精读与复现](ai-paper-reader) | 找到论文的实验设置，标注核心公式的张量维度 |
| [闪卡与错题工坊](ai-flashcard-forge) | 将易错概念做成完形填空，为推导题加逐步提示 |
| [算法与公式可视化](ai-math-visualizer) | 画出梯度下降轨迹，比较两种学习率 |

## 六个工具

| 顺序 | 工具名 | 主要用途 | 运行条件 |
| --- | --- | --- | --- |
| 1 | `arxiv_search` | 检索论文并返回 BibTeX | 联网访问 arXiv |
| 2 | `arxiv_get_paper` | 读取元数据，可选下载 PDF | 联网访问 arXiv |
| 3 | `wikipedia_lookup` | 查询中英文概念与相关词条 | 联网访问维基百科 |
| 4 | `study_material_extract` | 读取文本、Markdown、Notebook 或讲义 | 文档格式另需 Python |
| 5 | `flashcard_deck_build` | 生成 JSON 牌组、Anki TSV 和本地 HTML | 离线可用，公式排版需本地 KaTeX |
| 6 | `mistake_log_manage` | 记录、统计、更新熟练度或导出错题卡 | 离线可用 |

### 试做一张卡

在客户端调用 `flashcard_deck_build`，传入以下参数。

```json
{
  "deckName": "Attention",
  "course": "深度学习",
  "cards": [
    {
      "cardType": "cloze",
      "front": "缩放点积注意力除以 {{c1::$\\sqrt{d_k}$::缩放系数}}。",
      "back": "控制点积方差，避免 softmax 饱和。",
      "tags": ["Transformer"]
    }
  ]
}
```

在 `flashcards/` 中查看生成的 `Attention.deck.json`、`Attention.tsv` 和 `Attention.html`。支持 `basic`、`cloze`、`derivation` 三种卡型。保留卡片 ID 可让工作台在修正答案后继续使用原来的复习记录。

## 工作台联动

```mermaid
flowchart LR
  A[客户端与学习插件] <-->|stdio| B[ai-study-tools]
  B --> C[讲义抽取]
  C --> D[制卡]
  D --> E[flashcards]
  B <--> F[错题本]
  F -->|导出高危错题| D
  E <--> G[AI 期末冲刺工作台]
  G <--> F
  G --> H[FSRS 复习进度]
```

假设两个仓库并排克隆，在本仓库根目录运行以下命令。它们只设置当前终端及子进程的环境。图形客户端请在 MCP 服务配置中填写相同的绝对路径并重启服务。

```powershell
$env:AI_STUDY_ROOT = (Resolve-Path ..\ai-finals-workbench).Path
$env:AI_STUDY_WORKBENCH = $env:AI_STUDY_ROOT
node scripts/smoke-test.mjs
```

```sh
export AI_STUDY_ROOT="$(cd ../ai-finals-workbench && pwd)"
export AI_STUDY_WORKBENCH="$AI_STUDY_ROOT"
node scripts/smoke-test.mjs
```

联动测试额外显示 `Paired MCP/workbench`。两端共用[写锁和批量写入模块](ai-finals-coach/runtime/study-files.mjs)，测试仍在临时目录完成。实际使用时，在工作台目录运行 `node app/server.mjs`，访问 [127.0.0.1:18777](http://127.0.0.1:18777)。用 `mistake_log_manage` 传入 `{"action":"export_flashcards","maxMastery":2}` 可以导出高危错题。

## 常见问题

**找不到生成的卡片？** 检查工具返回的文件路径与工作台目录。未设置 `AI_STUDY_ROOT` 时，兼容旧的 `Apps/AIStudyPlugins` 与 `Study` 并列布局，找不到该目录时回退到 `~/AIStudyWorkspace`。新克隆建议明确设置路径，避免依赖目录命名。

**离线 HTML 只有公式源码？** 页面使用相对路径 `../app/vendor/katex/`。把牌组放到工作台的 `flashcards/` 下即可使用随工作台分发的字体和脚本，不会请求外部 CDN。

**无法解析 PDF、PPTX 或 DOCX？** 安装 Python 3。Windows 运行 `py -3 -m pip install pypdf python-pptx python-docx`，macOS/Linux 在虚拟环境中运行 `python3 -m pip install pypdf python-pptx python-docx`。数学验算与绘图另按需要安装 SymPy、NumPy 或 Matplotlib。

[MIT 许可](LICENSE) · [CI 配置](.github/workflows/ci.yml)
