---
name: ai-paper-reader
description: AI 论文精读、文献检索与代码复现助手。当用户需要检索 arXiv 论文、精读 PDF/TeX 论文、拆解论文公式与张量维度、生成 BibTeX、或用 PyTorch 写最小可运行复现代码时使用。
---

# AI 论文精读与复现助手 (`ai-paper-reader`)

## 三遍精读法工作流

1. **论文获取与元数据查证**：
   - 给论文名/关键词时，调用 `arxiv_search` 找到准确 arXiv ID、作者、年份和 BibTeX；
   - 给 arXiv ID 时，调用 `arxiv_get_paper`（需要本地保存 PDF 时设 `downloadPdf: true`），再用 `study_material_extract` 提取文本；
   - 给本地 PDF 路径时，直接调用 `study_material_extract` 抽取页码文本。

2. **结构化三遍输出模板**：
   - **Pass 1 · 5 分钟鸟瞰**：一句话核心贡献、解决什么痛点、相对前作（Baseline）的关键差异、用 ASCII/Mermaid 画出整体框架数据流。
   - **Pass 2 · 方法与公式硬核拆解**：逐条列出关键公式，**标明每个符号的张量形状 `(B, T, D)`**、损失函数每一项的物理/统计直觉，以及超参数/训练技巧；需要数学验证时用 Python `sympy`/`numpy` 实跑小样例确认维度与数值。
   - **Pass 3 · 最小 PyTorch 复现与消融复盘**：先用 `context7` 核实 PyTorch 最新 API，写出 < 120 行的最小自包含核心模块（带 shape 断言）；总结消融实验结论、适用边界与论文局限性，并在结尾附上可直接复制的 `BibTeX`。

3. **沉淀归档**：
   - 需要长期保存时，将精读笔记写入 `$AI_STUDY_ROOT/papers/<arxivId>-notes.md`，并在 `study-memory` 中记录该论文与对应课程知识点的关联。
