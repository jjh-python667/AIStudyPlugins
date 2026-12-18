#!/usr/bin/env node
/**
 * ai-study-mcp.mjs — Zero-dependency MCP server for AI-major finals study:
 *   - arxiv_search / arxiv_get_paper (official arXiv Atom API + BibTeX + PDF save)
 *   - wikipedia_lookup (zh/en concept summary)
 *   - study_material_extract (.pdf / .pptx / .docx / .ipynb / .md / .txt)
 *   - flashcard_deck_build (Anki .tsv + standalone interactive KaTeX HTML study app)
 *   - mistake_log_manage (persistent mistakes.json + mistakes.md)
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SERVER_NAME = "ai-study-tools";
const SERVER_VERSION = "1.0.0";
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_STUDY_FALLBACK = path.resolve(SCRIPT_DIR, "..", "..", "..", "..", "Study");
const DEFAULT_STUDY_ROOT =
  process.env.AI_STUDY_ROOT ||
  (existsSync(WORKSPACE_STUDY_FALLBACK)
    ? WORKSPACE_STUDY_FALLBACK
    : path.join(os.homedir(), "AIStudyWorkspace"));

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function writeAtomic(filePath, content) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function sanitizeSlug(name) {
  const cleaned = String(name || "deck")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned.slice(0, 80) || "deck";
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseArxivEntries(xmlText) {
  const entries = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  let match;
  while ((match = entryRegex.exec(xmlText)) !== null) {
    const block = match[1];
    const getTag = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
      return m ? decodeXmlEntities(m[1]).replace(/\s+/g, " ").trim() : "";
    };
    const rawId = getTag("id");
    const idMatch = rawId.match(/arxiv\.org\/abs\/([^\s?#]+)/i);
    const arxivId = idMatch ? idMatch[1] : rawId;
    const title = getTag("title");
    const summary = getTag("summary");
    const published = getTag("published");
    const updated = getTag("updated");
    const authors = [];
    const authorRegex = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g;
    let am;
    while ((am = authorRegex.exec(block)) !== null) {
      authors.push(decodeXmlEntities(am[1]).trim());
    }
    const categories = [];
    const catRegex = /<category[^>]*term="([^"]+)"/g;
    let cm;
    while ((cm = catRegex.exec(block)) !== null) {
      categories.push(cm[1]);
    }
    const pdfUrl = arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : "";
    const absUrl = arxivId ? `https://arxiv.org/abs/${arxivId}` : rawId;
    const year = (published || "").slice(0, 4) || "2026";
    const firstAuthorLast = (authors[0] || "author").split(/\s+/).pop().toLowerCase().replace(/[^a-z0-9]/g, "") || "paper";
    const cleanId = arxivId.replace(/[^a-zA-Z0-9._-]/g, "");
    const bibtex = [
      `@article{${firstAuthorLast}${year}_${cleanId.replace(/[^a-zA-Z0-9]/g, "")},`,
      `  title   = {${title}},`,
      `  author  = {${authors.join(" and ")}},`,
      `  journal = {arXiv preprint arXiv:${arxivId}},`,
      `  year    = {${year}},`,
      `  url     = {${absUrl}}`,
      `}`,
    ].join("\n");

    entries.push({
      arxivId,
      title,
      authors,
      published,
      updated,
      categories,
      summary,
      absUrl,
      pdfUrl,
      bibtex,
    });
  }
  return entries;
}

async function handleArxivSearch(args) {
  const query = String(args.query || "").trim();
  if (!query) throw new Error("Missing required non-empty 'query'.");
  const maxResults = Math.max(1, Math.min(20, Number(args.maxResults) || 5));
  const sortBy = ["relevance", "lastUpdatedDate", "submittedDate"].includes(args.sortBy)
    ? args.sortBy
    : "relevance";
  const category = typeof args.category === "string" && args.category.trim() ? args.category.trim() : null;
  const searchQuery = category ? `cat:${category} AND all:${query}` : `all:${query}`;
  const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(searchQuery)}&start=0&max_results=${maxResults}&sortBy=${encodeURIComponent(sortBy)}&sortOrder=descending`;
  const resp = await fetch(url, {
    headers: { "User-Agent": "ai-study-tools-mcp/1.0" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`arXiv API HTTP ${resp.status}: ${resp.statusText}`);
  }
  const xml = await resp.text();
  const papers = parseArxivEntries(xml);
  return { query, category, count: papers.length, papers };
}

async function handleArxivGetPaper(args) {
  const raw = String(args.arxivId || "").trim().replace(/^arxiv:/i, "");
  if (!raw || !/^[0-9a-zA-Z._/-]+$/.test(raw)) {
    throw new Error("Invalid 'arxivId'. Example: '1706.03762' or '2305.18290v2'.");
  }
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(raw)}`;
  const resp = await fetch(url, {
    headers: { "User-Agent": "ai-study-tools-mcp/1.0" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`arXiv API HTTP ${resp.status}: ${resp.statusText}`);
  }
  const xml = await resp.text();
  const papers = parseArxivEntries(xml);
  if (papers.length === 0) {
    throw new Error(`Paper '${raw}' not found on arXiv.`);
  }
  const paper = papers[0];
  let savedPdfPath = null;
  if (args.downloadPdf) {
    const saveDir = args.saveDir ? String(args.saveDir) : path.join(DEFAULT_STUDY_ROOT, "papers");
    ensureDir(saveDir);
    const pdfResp = await fetch(paper.pdfUrl, {
      headers: { "User-Agent": "ai-study-tools-mcp/1.0" },
      signal: AbortSignal.timeout(45_000),
    });
    if (!pdfResp.ok) {
      throw new Error(`Failed to download PDF (${pdfResp.status}): ${paper.pdfUrl}`);
    }
    const buf = Buffer.from(await pdfResp.arrayBuffer());
    const safeFile = `${sanitizeSlug(paper.arxivId)}-${sanitizeSlug(paper.title).slice(0, 48)}.pdf`;
    savedPdfPath = path.join(saveDir, safeFile);
    writeFileSync(savedPdfPath, buf);
  }
  return { paper, savedPdfPath };
}

async function handleWikipediaLookup(args) {
  const query = String(args.query || "").trim();
  if (!query) throw new Error("Missing required non-empty 'query'.");
  const lang = args.lang === "en" ? "en" : "zh";
  const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&utf8=1&format=json`;
  const sResp = await fetch(searchUrl, {
    headers: { "User-Agent": "ai-study-tools-mcp/1.0 (local study tool)" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!sResp.ok) throw new Error(`Wikipedia search HTTP ${sResp.status}`);
  const sData = await sResp.json();
  const hits = sData?.query?.search || [];
  if (hits.length === 0) {
    return { lang, query, found: false, matches: [] };
  }
  const topTitle = hits[0].title;
  const sumUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle)}`;
  const sumResp = await fetch(sumUrl, {
    headers: { "User-Agent": "ai-study-tools-mcp/1.0 (local study tool)" },
    signal: AbortSignal.timeout(15_000),
  });
  let summary = null;
  if (sumResp.ok) {
    const sj = await sumResp.json();
    summary = {
      title: sj.title,
      description: sj.description || null,
      extract: sj.extract || null,
      url: sj.content_urls?.desktop?.page || null,
    };
  }
  return {
    lang,
    query,
    found: true,
    topResult: summary,
    relatedTitles: hits.map((h) => h.title),
  };
}

async function handleStudyMaterialExtract(args) {
  const filePath = String(args.filePath || "").trim();
  if (!filePath || !existsSync(filePath)) {
    throw new Error(`Study file not found: '${filePath}'`);
  }
  const maxChars = Math.max(1000, Math.min(120_000, Number(args.maxChars) || 24_000));
  const ext = path.extname(filePath).toLowerCase();

  if (ext === ".md" || ext === ".txt" || ext === ".tex" || ext === ".py" || ext === ".csv") {
    const text = readFileSync(filePath, "utf8");
    return {
      filePath,
      format: ext.slice(1),
      totalChars: text.length,
      truncated: text.length > maxChars,
      content: text.slice(0, maxChars),
    };
  }

  if (ext === ".ipynb") {
    const nb = JSON.parse(readFileSync(filePath, "utf8"));
    const parts = [];
    for (let i = 0; i < (nb.cells || []).length; i++) {
      const c = nb.cells[i];
      const src = Array.isArray(c.source) ? c.source.join("") : String(c.source || "");
      parts.push(`--- Cell ${i + 1} (${c.cell_type}) ---\n${src}`);
    }
    const text = parts.join("\n\n");
    return {
      filePath,
      format: "ipynb",
      cellCount: (nb.cells || []).length,
      totalChars: text.length,
      truncated: text.length > maxChars,
      content: text.slice(0, maxChars),
    };
  }

  if (ext === ".pdf" || ext === ".pptx" || ext === ".docx") {
    const pyScript = `
import json, sys
p = sys.argv[1]
ext = sys.argv[2]
chunks = []
if ext == ".pdf":
    from pypdf import PdfReader
    r = PdfReader(p)
    for idx, page in enumerate(r.pages, 1):
        txt = (page.extract_text() or "").strip()
        if txt:
            chunks.append(f"=== Page {idx}/{len(r.pages)} ===\\n{txt}")
    meta = {"pages": len(r.pages)}
elif ext == ".pptx":
    from pptx import Presentation
    prs = Presentation(p)
    for idx, slide in enumerate(prs.slides, 1):
        lines = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False):
                t = shape.text_frame.text.strip()
                if t: lines.append(t)
        if lines:
            chunks.append(f"=== Slide {idx}/{len(prs.slides)} ===\\n" + "\\n".join(lines))
    meta = {"slides": len(prs.slides)}
elif ext == ".docx":
    import docx
    d = docx.Document(p)
    for para in d.paragraphs:
        t = para.text.strip()
        if t: chunks.append(t)
    meta = {"paragraphs": len(d.paragraphs)}
print(json.dumps({"meta": meta, "text": "\\n\\n".join(chunks)}, ensure_ascii=False))
`;
    const pyCmd = process.platform === "win32" ? "py" : "python3";
    const pyArgs = process.platform === "win32" ? ["-3", "-c", pyScript, filePath, ext] : ["-c", pyScript, filePath, ext];
    const { stdout } = await execFileAsync(pyCmd, pyArgs, {
      timeout: 45_000,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout);
    const text = parsed.text || "";
    return {
      filePath,
      format: ext.slice(1),
      meta: parsed.meta,
      totalChars: text.length,
      truncated: text.length > maxChars,
      content: text.slice(0, maxChars),
    };
  }

  throw new Error(`Unsupported file extension '${ext}'. Supported: .pdf, .pptx, .docx, .ipynb, .md, .txt, .tex, .py, .csv`);
}

function buildFlashcardHtml({ deckName, course, cards }) {
  const safeData = JSON.stringify({ deckName, course, cards }).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${deckName.replace(/</g, "&lt;")} - AI 期末刷题闪卡</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"></script>
<style>
  :root { --bg:#0f172a; --panel:#1e293b; --card:#111827; --text:#e2e8f0; --muted:#94a3b8; --accent:#38bdf8; --ok:#22c55e; --warn:#f59e0b; --bad:#ef4444; --border:#334155; }
  body.light { --bg:#f8fafc; --panel:#ffffff; --card:#ffffff; --text:#0f172a; --muted:#475569; --accent:#0284c7; --border:#cbd5e1; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--text); min-height:100vh; display:flex; flex-direction:column; align-items:center; padding:24px 16px; }
  .wrap { width:100%; max-width:860px; }
  header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:18px; }
  h1 { margin:0; font-size:22px; }
  .sub { color:var(--muted); font-size:13px; margin-top:4px; }
  .toolbar { display:flex; gap:8px; flex-wrap:wrap; }
  button { background:var(--panel); color:var(--text); border:1px solid var(--border); padding:8px 14px; border-radius:10px; cursor:pointer; font-size:13px; transition:.15s; }
  button:hover { border-color:var(--accent); transform:translateY(-1px); }
  button.active { background:var(--accent); color:#0b1220; border-color:var(--accent); font-weight:600; }
  .stats { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; margin-bottom:18px; }
  .stat { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:12px; text-align:center; }
  .stat b { display:block; font-size:20px; margin-bottom:2px; }
  .stat span { font-size:12px; color:var(--muted); }
  .card { background:var(--card); border:1px solid var(--border); border-radius:18px; padding:28px; min-height:290px; display:flex; flex-direction:column; justify-content:space-between; box-shadow:0 10px 30px rgba(0,0,0,.22); cursor:pointer; }
  .badge-row { display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; gap:8px; flex-wrap:wrap; }
  .tag { font-size:12px; padding:3px 10px; border-radius:999px; background:rgba(56,189,248,.14); color:var(--accent); }
  .side-label { font-size:12px; color:var(--muted); letter-spacing:.06em; text-transform:uppercase; }
  .content { font-size:17px; line-height:1.75; white-space:pre-wrap; word-break:break-word; }
  .divider { border:none; border-top:1px dashed var(--border); margin:20px 0; }
  .answer { display:none; }
  .answer.shown { display:block; }
  .hint { color:var(--muted); font-size:13px; text-align:center; margin-top:16px; }
  .actions { display:flex; justify-content:center; gap:12px; margin-top:18px; flex-wrap:wrap; }
  .btn-bad { border-color:var(--bad); color:var(--bad); }
  .btn-warn { border-color:var(--warn); color:var(--warn); }
  .btn-ok { border-color:var(--ok); color:var(--ok); }
  .nav { display:flex; justify-content:space-between; margin-top:14px; color:var(--muted); font-size:13px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1 id="title"></h1>
      <div class="sub" id="subtitle"></div>
    </div>
    <div class="toolbar">
      <button id="fAll" class="active" onclick="setFilter('all')">全部</button>
      <button id="fHard" onclick="setFilter('hard')">只看不会/模糊</button>
      <button onclick="shuffleDeck()">打乱顺序</button>
      <button onclick="toggleTheme()">护眼亮/暗</button>
      <button onclick="resetProgress()">重置进度</button>
    </div>
  </header>
  <div class="stats">
    <div class="stat"><b id="sTotal">0</b><span>总题数</span></div>
    <div class="stat"><b id="sOk" style="color:var(--ok)">0</b><span>已掌握</span></div>
    <div class="stat"><b id="sWarn" style="color:var(--warn)">0</b><span>有点模糊</span></div>
    <div class="stat"><b id="sBad" style="color:var(--bad)">0</b><span>未掌握</span></div>
  </div>
  <div class="card" id="card" onclick="toggleAnswer()">
    <div>
      <div class="badge-row">
        <span class="side-label" id="counter"></span>
        <span class="tag" id="tags"></span>
      </div>
      <div class="content" id="front"></div>
      <div class="answer" id="answerBox">
        <hr class="divider">
        <div class="side-label" style="margin-bottom:8px;">参考解析 / 公式推导</div>
        <div class="content" id="back"></div>
      </div>
    </div>
    <div class="hint" id="hint">点击卡片或按空格键 (Space) 翻转查看解析</div>
  </div>
  <div class="actions">
    <button onclick="prevCard()">← 上一张</button>
    <button class="btn-bad" onclick="rate('bad')">1 · 不会</button>
    <button class="btn-warn" onclick="rate('warn')">2 · 模糊</button>
    <button class="btn-ok" onclick="rate('ok')">3 · 已掌握</button>
    <button onclick="nextCard()">下一张 →</button>
  </div>
  <div class="nav">
    <span>快捷键：Space 翻转 · 1/2/3 自评 · ←/→ 切卡</span>
    <span id="statusText"></span>
  </div>
</div>
<script>
const DECK = ${safeData};
const STORAGE_KEY = "ai_finals_deck_" + DECK.deckName;
let ratings = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
let order = DECK.cards.map((_, i) => i);
let filterMode = "all";
let pos = 0;
let revealed = false;

document.getElementById("title").textContent = DECK.deckName;
document.getElementById("subtitle").textContent = "课程：" + (DECK.course || "人工智能专业期末复习") + " · 本地离线进度自动保存";

function filteredIndices() {
  if (filterMode === "hard") {
    return order.filter(i => ratings[i] !== "ok");
  }
  return order;
}

function updateStats() {
  let ok = 0, warn = 0, bad = 0;
  DECK.cards.forEach((_, i) => {
    if (ratings[i] === "ok") ok++;
    else if (ratings[i] === "warn") warn++;
    else if (ratings[i] === "bad") bad++;
  });
  document.getElementById("sTotal").textContent = DECK.cards.length;
  document.getElementById("sOk").textContent = ok;
  document.getElementById("sWarn").textContent = warn;
  document.getElementById("sBad").textContent = bad;
}

function renderMath() {
  if (window.renderMathInElement) {
    renderMathInElement(document.getElementById("card"), {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "\\\\[", right: "\\\\]", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\\\(", right: "\\\\)", display: false }
      ],
      throwOnError: false
    });
  }
}

function render() {
  updateStats();
  const list = filteredIndices();
  if (list.length === 0) {
    document.getElementById("counter").textContent = "全部通关！";
    document.getElementById("tags").textContent = "🎉 已掌握所有卡片";
    document.getElementById("front").textContent = "当前筛选下已无未掌握卡片！点击「全部」可再复习一遍。";
    document.getElementById("back").textContent = "";
    document.getElementById("answerBox").classList.remove("shown");
    document.getElementById("hint").style.display = "none";
    return;
  }
  if (pos >= list.length) pos = 0;
  if (pos < 0) pos = list.length - 1;
  const idx = list[pos];
  const card = DECK.cards[idx];
  document.getElementById("counter").textContent = "第 " + (pos + 1) + " / " + list.length + " 张";
  document.getElementById("tags").textContent = (card.tags && card.tags.length) ? card.tags.join(" · ") : (DECK.course || "考点");
  document.getElementById("front").textContent = card.front;
  document.getElementById("back").textContent = card.back;
  document.getElementById("answerBox").classList.toggle("shown", revealed);
  document.getElementById("hint").style.display = revealed ? "none" : "block";
  const r = ratings[idx];
  document.getElementById("statusText").textContent = r === "ok" ? "当前自评：已掌握" : r === "warn" ? "当前自评：模糊" : r === "bad" ? "当前自评：不会" : "当前自评：未评估";
  renderMath();
}

function toggleAnswer() { revealed = !revealed; render(); }
function nextCard() { revealed = false; pos++; render(); }
function prevCard() { revealed = false; pos--; render(); }
function rate(level) {
  const list = filteredIndices();
  if (!list.length) return;
  ratings[list[pos]] = level;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ratings));
  revealed = false;
  if (filterMode !== "hard" || level !== "ok") pos++;
  render();
}
function setFilter(mode) {
  filterMode = mode; pos = 0; revealed = false;
  document.getElementById("fAll").classList.toggle("active", mode === "all");
  document.getElementById("fHard").classList.toggle("active", mode === "hard");
  render();
}
function shuffleDeck() {
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  pos = 0; revealed = false; render();
}
function toggleTheme() { document.body.classList.toggle("light"); }
function resetProgress() {
  if (!confirm("确定清空本牌组的掌握度记录？")) return;
  ratings = {}; localStorage.removeItem(STORAGE_KEY); pos = 0; revealed = false; render();
}
window.addEventListener("keydown", (e) => {
  if (e.code === "Space") { e.preventDefault(); toggleAnswer(); }
  else if (e.key === "ArrowRight") nextCard();
  else if (e.key === "ArrowLeft") prevCard();
  else if (e.key === "1") rate("bad");
  else if (e.key === "2") rate("warn");
  else if (e.key === "3") rate("ok");
});
window.addEventListener("load", render);
</script>
</body>
</html>`;
}

function handleFlashcardDeckBuild(args) {
  const deckName = String(args.deckName || "").trim();
  if (!deckName) throw new Error("Missing required 'deckName'.");
  const course = String(args.course || "AI Finals").trim();
  const cards = Array.isArray(args.cards) ? args.cards : [];
  if (cards.length === 0) throw new Error("'cards' must be a non-empty array of { front, back, tags? }.");
  const normalized = cards.map((c, idx) => {
    const front = String(c?.front || "").trim();
    const back = String(c?.back || "").trim();
    if (!front || !back) throw new Error(`Card at index ${idx} must have non-empty 'front' and 'back'.`);
    const tags = Array.isArray(c?.tags) ? c.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    return { front, back, tags };
  });

  const outDir = args.outputDir ? String(args.outputDir) : path.join(DEFAULT_STUDY_ROOT, "flashcards");
  ensureDir(outDir);
  const slug = sanitizeSlug(deckName);
  const tsvPath = path.join(outDir, `${slug}.tsv`);
  const htmlPath = path.join(outDir, `${slug}.html`);

  const escTsv = (s) => s.replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
  const tsvLines = normalized.map((c) => {
    const tagStr = [course, ...c.tags].map((t) => t.replace(/\s+/g, "_")).join(" ");
    return `${escTsv(c.front)}\t${escTsv(c.back)}\t${tagStr}`;
  });
  writeAtomic(tsvPath, `${tsvLines.join("\n")}\n`);
  writeAtomic(htmlPath, buildFlashcardHtml({ deckName, course, cards: normalized }));

  return {
    ok: true,
    deckName,
    course,
    cardCount: normalized.length,
    ankiTsvPath: tsvPath,
    interactiveHtmlPath: htmlPath,
  };
}

function loadMistakes(jsonPath) {
  if (!existsSync(jsonPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveMistakes(jsonPath, mdPath, items) {
  writeAtomic(jsonPath, `${JSON.stringify(items, null, 2)}\n`);
  const lines = ["# AI 专业期末错题本", "", `> 总计 ${items.length} 道错题（熟练度 1=高危未掌握，5=完全掌握）`, ""];
  for (const item of items) {
    lines.push(`## [${item.course}] ${item.topic} (熟练度 ${item.mastery}/5 · ID: \`${item.id}\`)`);
    lines.push(`- **题目 / 考点**：${item.question}`);
    if (item.myError) lines.push(`- **我的错因**：${item.myError}`);
    lines.push(`- **正解 / 关键推导**：${item.correctKey}`);
    lines.push(`- **更新时间**：${item.updatedAt}`);
    lines.push("");
  }
  writeAtomic(mdPath, `${lines.join("\n")}\n`);
}

function handleMistakeLogManage(args) {
  const action = args.action || "list";
  const studyRoot = args.studyRoot ? String(args.studyRoot) : DEFAULT_STUDY_ROOT;
  const jsonPath = path.join(studyRoot, "mistakes.json");
  const mdPath = path.join(studyRoot, "mistakes.md");
  const items = loadMistakes(jsonPath);

  if (action === "list") {
    const maxMastery = args.maxMastery !== undefined ? Number(args.maxMastery) : 5;
    const courseFilter = args.course ? String(args.course).toLowerCase() : null;
    const filtered = items.filter((it) => {
      if (it.mastery > maxMastery) return false;
      if (courseFilter && !String(it.course || "").toLowerCase().includes(courseFilter)) return false;
      return true;
    });
    return { total: items.length, matched: filtered.length, jsonPath, mdPath, items: filtered };
  }

  if (action === "stats") {
    const byCourse = {};
    let highRisk = 0;
    for (const it of items) {
      byCourse[it.course] = (byCourse[it.course] || 0) + 1;
      if (it.mastery <= 2) highRisk++;
    }
    return { total: items.length, highRiskCount: highRisk, byCourse, jsonPath, mdPath };
  }

  if (action === "add") {
    const course = String(args.course || "").trim();
    const topic = String(args.topic || "").trim();
    const question = String(args.question || "").trim();
    const correctKey = String(args.correctKey || "").trim();
    if (!course || !topic || !question || !correctKey) {
      throw new Error("action='add' requires 'course', 'topic', 'question', and 'correctKey'.");
    }
    const now = new Date().toISOString();
    const entry = {
      id: randomUUID().slice(0, 8),
      course,
      topic,
      question,
      myError: args.myError ? String(args.myError).trim() : "",
      correctKey,
      mastery: Math.max(1, Math.min(5, Number(args.mastery) || 1)),
      createdAt: now,
      updatedAt: now,
    };
    items.push(entry);
    saveMistakes(jsonPath, mdPath, items);
    return { ok: true, entry, total: items.length, mdPath };
  }

  if (action === "update_mastery") {
    const id = String(args.id || "").trim();
    const mastery = Math.max(1, Math.min(5, Number(args.mastery)));
    if (!id || !Number.isFinite(mastery)) {
      throw new Error("action='update_mastery' requires 'id' and 'mastery' (1-5).");
    }
    const found = items.find((it) => it.id === id);
    if (!found) throw new Error(`Mistake ID '${id}' not found.`);
    found.mastery = mastery;
    found.updatedAt = new Date().toISOString();
    saveMistakes(jsonPath, mdPath, items);
    return { ok: true, entry: found, mdPath };
  }

  if (action === "delete") {
    const id = String(args.id || "").trim();
    const idx = items.findIndex((it) => it.id === id);
    if (idx === -1) throw new Error(`Mistake ID '${id}' not found.`);
    const [removed] = items.splice(idx, 1);
    saveMistakes(jsonPath, mdPath, items);
    return { ok: true, removed, total: items.length, mdPath };
  }

  throw new Error(`Unsupported action '${action}'. Allowed: list, stats, add, update_mastery, delete.`);
}

const TOOLS = [
  {
    name: "arxiv_search",
    description:
      "Search arXiv academic papers (cs.AI, cs.LG, cs.CV, cs.CL, stat.ML, etc.) using the official arXiv Atom API. Returns title, authors, abstract, PDF URL, and ready-to-paste BibTeX.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search keywords or paper title." },
        category: { type: "string", description: "Optional arXiv category filter, e.g. 'cs.AI', 'cs.LG', 'cs.CV', 'cs.CL'." },
        maxResults: { type: "integer", minimum: 1, maximum: 20, description: "Number of results (default 5)." },
        sortBy: { type: "string", enum: ["relevance", "lastUpdatedDate", "submittedDate"], description: "Sort order." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "arxiv_get_paper",
    description:
      "Fetch full metadata & BibTeX for a specific arXiv paper ID (e.g. '1706.03762'), and optionally download its PDF into the local Study papers directory.",
    inputSchema: {
      type: "object",
      properties: {
        arxivId: { type: "string", description: "arXiv paper identifier, e.g. '1706.03762' or '2305.18290v2'." },
        downloadPdf: { type: "boolean", description: "If true, save the PDF locally." },
        saveDir: { type: "string", description: "Optional local directory to store the downloaded PDF." },
      },
      required: ["arxivId"],
      additionalProperties: false,
    },
  },
  {
    name: "wikipedia_lookup",
    description:
      "Look up concise Chinese ('zh', default) or English ('en') Wikipedia concept definitions for AI, mathematics, statistics, or computer science topics.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Concept name to look up." },
        lang: { type: "string", enum: ["zh", "en"], description: "Language edition (default 'zh')." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "study_material_extract",
    description:
      "Extract clean text and slide/page structure from local lecture files (.pdf, .pptx, .docx, .ipynb, .md, .txt, .tex) for exam review, summarizing, and quiz generation.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Absolute local file path to the lecture slides, PDF, notebook, or notes." },
        maxChars: { type: "integer", minimum: 1000, maximum: 120000, description: "Character cap (default 24000)." },
      },
      required: ["filePath"],
      additionalProperties: false,
    },
  },
  {
    name: "flashcard_deck_build",
    description:
      "Generate BOTH an Anki-importable .tsv deck AND a standalone offline interactive KaTeX HTML study/quiz web page (with dark/light mode, flip cards, mastery tracking, and keyboard shortcuts).",
    inputSchema: {
      type: "object",
      properties: {
        deckName: { type: "string", description: "Title of the study deck (used as filename)." },
        course: { type: "string", description: "Course name, e.g. '机器学习' or '深度学习'." },
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              front: { type: "string", description: "Question / formula prompt (supports LaTeX $...$ / $$...$$)." },
              back: { type: "string", description: "Answer / derivation / key takeaway." },
              tags: { type: "array", items: { type: "string" } },
            },
            required: ["front", "back"],
          },
        },
        outputDir: { type: "string", description: "Optional output directory (defaults to $AI_STUDY_ROOT/flashcards)." },
      },
      required: ["deckName", "cards"],
      additionalProperties: false,
    },
  },
  {
    name: "mistake_log_manage",
    description:
      "Manage the persistent AI finals mistake notebook (mistakes.json + auto-rendered mistakes.md). Actions: 'list', 'stats', 'add', 'update_mastery', 'delete'.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "stats", "add", "update_mastery", "delete"] },
        course: { type: "string", description: "Course name (e.g. '概率统计', '机器学习', '最优化')." },
        topic: { type: "string", description: "Chapter or topic name." },
        question: { type: "string", description: "Problem statement or concept." },
        myError: { type: "string", description: "What went wrong / trap to avoid." },
        correctKey: { type: "string", description: "Verified solution / key formula." },
        mastery: { type: "integer", minimum: 1, maximum: 5, description: "Mastery level 1 (high risk) to 5 (mastered)." },
        maxMastery: { type: "integer", minimum: 1, maximum: 5, description: "Filter for 'list': return mistakes with mastery <= maxMastery." },
        id: { type: "string", description: "Mistake ID for 'update_mastery' or 'delete'." },
        studyRoot: { type: "string", description: "Optional override directory for mistakes store." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

async function executeTool(name, args = {}) {
  switch (name) {
    case "arxiv_search":
      return handleArxivSearch(args);
    case "arxiv_get_paper":
      return handleArxivGetPaper(args);
    case "wikipedia_lookup":
      return handleWikipediaLookup(args);
    case "study_material_extract":
      return handleStudyMaterialExtract(args);
    case "flashcard_deck_build":
      return handleFlashcardDeckBuild(args);
    case "mistake_log_manage":
      return handleMistakeLogManage(args);
    default:
      throw new Error(`Unknown tool '${name}'`);
  }
}

function sendJson(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }
  try {
    if (method === "initialize") {
      sendJson({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }
    if (method === "ping") {
      sendJson({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "tools/list") {
      sendJson({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const out = await executeTool(toolName, toolArgs);
      sendJson({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        },
      });
      return;
    }
    if (id !== undefined) {
      sendJson({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (id !== undefined) {
      if (method === "tools/call") {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Error: ${err.message || String(err)}` }],
          },
        });
      } else {
        sendJson({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: err.message || String(err) },
        });
      }
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleRequest(parsed);
  } catch {
    // Ignore malformed lines
  }
});
