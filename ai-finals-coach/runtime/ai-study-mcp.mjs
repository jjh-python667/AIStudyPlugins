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
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { withStudyLock, readMistakes, renderMistakesMarkdown, writeBatch } from "./study-files.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SERVER_NAME = "ai-study-tools";
const SERVER_VERSION = "1.1.0";
const WORKBENCH_BASE_URL = "http://127.0.0.1:18777";
const VALID_CARD_TYPES = new Set(["basic", "cloze", "derivation"]);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_STUDY_FALLBACK = path.resolve(SCRIPT_DIR, "..", "..", "..", "..", "Study");
// Keep the legacy Apps/AIStudyPlugins + Study layout portable.
const DEFAULT_STUDY_ROOT = process.env.AI_STUDY_ROOT ||
  (existsSync(WORKSPACE_STUDY_FALLBACK) ? WORKSPACE_STUDY_FALLBACK : path.join(os.homedir(), "AIStudyWorkspace"));

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

// Only load code from the installed workbench, never from a tool argument or a data root.
const installedRoot = process.env.AI_STUDY_WORKBENCH || WORKSPACE_STUDY_FALLBACK;
const parserPath = path.resolve(installedRoot, "app", "lib", "parsers.mjs");
if (process.env.AI_STUDY_WORKBENCH && !existsSync(parserPath)) {
  throw new Error("AI_STUDY_WORKBENCH must point to a trusted ai-finals-workbench checkout (missing app/lib/parsers.mjs).");
}
const workbench = existsSync(parserPath) ? await import(pathToFileURL(parserPath).href) : null;

function sanitizeSlug(name) {
  const cleaned = String(name || "deck")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned.slice(0, 80) || "deck";
}

function computeCardId(slug, front) {
  return `card_${createHash("sha1").update(`${slug}\0${front}`, "utf8").digest("hex").slice(0, 10)}`;
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const text = String(item ?? "").trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  }
  return out;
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

  if (workbench) {
    const result = await workbench.extractLectureMaterial({ filePath, maxChars });
    return { ...result, filePath, cellCount: result.meta.cells };
  }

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
    const nb = JSON.parse(readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    const parts = [];
    for (let i = 0; i < (nb.cells || []).length; i++) {
      const c = nb.cells[i];
      if (!c) continue;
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
    const pyArgs = process.platform === "win32" ? ["-3", "-X", "utf8", "-c", pyScript, filePath, ext] : ["-c", pyScript, filePath, ext];
    const { stdout } = await execFileAsync(pyCmd, pyArgs, {
      timeout: 45_000,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    }).catch(error => {
      if (error.code === "ENOENT" || /ModuleNotFoundError|ImportError/.test(error.stderr || "")) {
        const python = process.platform === "win32" ? "py -3" : "python3";
        throw new Error("Document extraction requires Python 3 and its readers. Run: " +
          python + " -m pip install pypdf python-pptx python-docx");
      }
      throw error;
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

function buildFlashcardHtml({ deckName, slug, course, updatedAt, cards }) {
  const safeSlug = slug || sanitizeSlug(deckName);
  const workbenchUrl = `${WORKBENCH_BASE_URL}/#deck=${encodeURIComponent(safeSlug)}`;
  const safeData = JSON.stringify({
    schemaVersion: 1,
    deckName,
    slug: safeSlug,
    course,
    generatedBy: SERVER_NAME,
    updatedAt,
    cards,
  })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const safeTitle = String(deckName || "闪卡牌组").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeTitle} - AI 期末离线刷题闪卡</title>
<link rel="stylesheet" href="../app/vendor/katex/katex.min.css">
<script defer src="../app/vendor/katex/katex.min.js"></script>
<script defer src="../app/vendor/katex/contrib/auto-render.min.js"></script>
<style>
  :root {
    --bg:#0b1120; --panel:#162033; --card:#0f172a; --card-sub:#1e293b;
    --text:#e2e8f0; --muted:#94a3b8; --accent:#38bdf8; --accent-soft:rgba(56,189,248,.14);
    --again:#f43f5e; --hard:#f59e0b; --good:#22c55e; --easy:#38bdf8;
    --border:#26354d; --shadow:0 14px 36px rgba(0,0,0,.32);
  }
  body.theme-light {
    --bg:#f1f5f9; --panel:#ffffff; --card:#ffffff; --card-sub:#f8fafc;
    --text:#0f172a; --muted:#475569; --accent:#0284c7; --accent-soft:rgba(2,132,199,.12);
    --border:#cbd5e1; --shadow:0 10px 28px rgba(15,23,42,.08);
  }
  body.theme-paper {
    --bg:#f4efe6; --panel:#fbf8f1; --card:#fffdf7; --card-sub:#f6f0e3;
    --text:#2b2620; --muted:#6b6052; --accent:#b45309; --accent-soft:rgba(180,83,9,.12);
    --border:#dfd4c0; --shadow:0 10px 28px rgba(68,51,30,.08);
  }
  * { box-sizing: border-box; }
  body {
    margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
    background:var(--bg); color:var(--text); min-height:100vh;
    display:flex; flex-direction:column; align-items:center; padding:22px 16px 36px;
  }
  .wrap { width:100%; max-width:920px; }
  header { display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px; margin-bottom:16px; }
  h1 { margin:0; font-size:22px; line-height:1.3; }
  .sub { color:var(--muted); font-size:13px; margin-top:4px; }
  .topbar-right { display:flex; flex-direction:column; align-items:flex-end; gap:8px; }
  .btn-workbench {
    display:inline-flex; align-items:center; gap:6px; text-decoration:none;
    background:linear-gradient(135deg,#0284c7,#2563eb); color:#ffffff;
    padding:8px 14px; border-radius:10px; font-size:13px; font-weight:600;
    box-shadow:0 4px 14px rgba(37,99,235,.28); transition:.15s;
  }
  .btn-workbench:hover { transform:translateY(-1px); filter:brightness(1.08); }
  .toolbar { display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
  button {
    background:var(--panel); color:var(--text); border:1px solid var(--border);
    padding:7px 12px; border-radius:10px; cursor:pointer; font-size:13px; transition:.15s;
  }
  button:hover { border-color:var(--accent); transform:translateY(-1px); }
  button.active { background:var(--accent); color:#0b1120; border-color:var(--accent); font-weight:600; }
  body.theme-light button.active, body.theme-paper button.active { color:#ffffff; }
  .stats { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; margin-bottom:16px; }
  .stat { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:11px; text-align:center; }
  .stat b { display:block; font-size:20px; margin-bottom:2px; }
  .stat span { font-size:12px; color:var(--muted); }
  .card {
    background:var(--card); border:1px solid var(--border); border-radius:18px;
    padding:26px 28px; min-height:310px; display:flex; flex-direction:column;
    justify-content:space-between; box-shadow:var(--shadow); cursor:pointer;
  }
  .badge-row { display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; gap:8px; flex-wrap:wrap; }
  .badges-right { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
  .tag { font-size:12px; padding:3px 10px; border-radius:999px; background:var(--accent-soft); color:var(--accent); }
  .type-pill { font-size:11px; padding:3px 9px; border-radius:999px; border:1px solid var(--border); color:var(--muted); font-weight:600; }
  .type-pill.cloze { border-color:rgba(245,158,11,.5); color:var(--hard); }
  .type-pill.derivation { border-color:rgba(34,197,94,.5); color:var(--good); }
  .side-label { font-size:12px; color:var(--muted); letter-spacing:.05em; font-weight:600; }
  .content { font-size:17px; line-height:1.8; word-break:break-word; }
  .content code { background:var(--card-sub); border:1px solid var(--border); padding:1px 6px; border-radius:6px; font-size:0.9em; }
  .cloze-pill {
    display:inline; cursor:pointer;
    padding:1px 8px; margin:0 2px; border-radius:7px; font-size:0.95em;
    background:var(--accent-soft); border:1px dashed var(--accent); color:var(--accent);
    font-weight:600; line-height:1.6;
  }
  .cloze-pill.open {
    background:rgba(34,197,94,.16); border:1px solid var(--good); color:var(--text);
  }
  .assist-row { display:flex; gap:8px; flex-wrap:wrap; margin-top:16px; }
  .mini-btn { font-size:12px; padding:5px 11px; border-radius:8px; background:var(--card-sub); }
  .hint-box {
    display:none; margin-top:12px; padding:11px 14px; border-radius:10px;
    background:var(--card-sub); border-left:3px solid var(--hard); font-size:14px; line-height:1.65;
  }
  .hint-box.shown { display:block; }
  .steps-wrap { display:none; margin-top:16px; padding-top:14px; border-top:1px dashed var(--border); }
  .steps-wrap.shown { display:block; }
  .steps-header { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px; }
  .steps-list { display:flex; flex-direction:column; gap:10px; }
  .step-item {
    background:var(--card-sub); border:1px solid var(--border); border-radius:12px;
    padding:12px 14px; font-size:15px; line-height:1.7;
  }
  .step-num { display:inline-block; font-size:11px; font-weight:700; color:var(--accent); margin-bottom:4px; }
  .divider { border:none; border-top:1px dashed var(--border); margin:20px 0 14px; }
  .answer { display:none; }
  .answer.shown { display:block; }
  .source-ref { margin-top:14px; font-size:12px; color:var(--muted); }
  .hint-footer { color:var(--muted); font-size:13px; text-align:center; margin-top:18px; }
  .actions { display:flex; justify-content:center; gap:10px; margin-top:16px; flex-wrap:wrap; }
  .btn-again { border-color:var(--again); color:var(--again); font-weight:600; }
  .btn-hard { border-color:var(--hard); color:var(--hard); font-weight:600; }
  .btn-good { border-color:var(--good); color:var(--good); font-weight:600; }
  .btn-easy { border-color:var(--easy); color:var(--easy); font-weight:600; }
  .nav { display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-top:14px; color:var(--muted); font-size:12.5px; }
  @media (max-width:640px) {
    .stats { grid-template-columns:repeat(2,1fr); }
    .topbar-right { align-items:flex-start; }
    .toolbar { justify-content:flex-start; }
    .card { padding:20px 18px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1 id="title"></h1>
      <div class="sub" id="subtitle"></div>
    </div>
    <div class="topbar-right">
      <a class="btn-workbench" id="workbenchLink" href="${workbenchUrl}" target="_blank" rel="noopener">🚀 在 AI 期末冲刺工作台打开 (FSRS-5)</a>
      <div class="toolbar">
        <button id="fAll" class="active" onclick="setFilter('all')">全部</button>
        <button id="fHard" onclick="setFilter('hard')">只看重来/困难</button>
        <button id="fAdv" onclick="setFilter('advanced')">挖空/推导</button>
        <button onclick="shuffleDeck()">打乱顺序</button>
        <button id="themeBtn" onclick="cycleTheme()">主题：深色</button>
        <button onclick="resetProgress()">重置进度</button>
      </div>
    </div>
  </header>
  <div class="stats">
    <div class="stat"><b id="sTotal">0</b><span>总题数</span></div>
    <div class="stat"><b id="sGood" style="color:var(--good)">0</b><span>良好 / 容易</span></div>
    <div class="stat"><b id="sHard" style="color:var(--hard)">0</b><span>困难</span></div>
    <div class="stat"><b id="sAgain" style="color:var(--again)">0</b><span>重来</span></div>
  </div>
  <div class="card" id="card" onclick="toggleAnswer()">
    <div>
      <div class="badge-row">
        <span class="side-label" id="counter"></span>
        <div class="badges-right">
          <span class="type-pill" id="cardTypeBadge"></span>
          <span class="tag" id="tags"></span>
        </div>
      </div>
      <div class="content" id="front"></div>
      <div class="assist-row" id="assistRow" onclick="event.stopPropagation()">
        <button type="button" class="mini-btn" id="hintBtn" style="display:none" onclick="toggleHint()">💡 显示提示 (H)</button>
        <button type="button" class="mini-btn" id="stepNextBtn" style="display:none" onclick="revealNextStep()">🪜 下一步推导 (N)</button>
        <button type="button" class="mini-btn" id="stepAllBtn" style="display:none" onclick="revealAllSteps()">展开全部推导</button>
      </div>
      <div class="hint-box" id="hintBox" onclick="event.stopPropagation()"></div>
      <div class="steps-wrap" id="stepsWrap" onclick="event.stopPropagation()">
        <div class="steps-header">
          <span class="side-label" id="stepsCounter">分步推导过程</span>
        </div>
        <div class="steps-list" id="stepsList"></div>
      </div>
      <div class="answer" id="answerBox">
        <hr class="divider">
        <div class="side-label" style="margin-bottom:8px;">参考解析 / 核心结论</div>
        <div class="content" id="back"></div>
        <div class="source-ref" id="sourceRef"></div>
      </div>
    </div>
    <div class="hint-footer" id="hintFooter">点击卡片空白处或按空格键 (Space) 翻转查看完整解析</div>
  </div>
  <div class="actions">
    <button onclick="prevCard()">← 上一张</button>
    <button class="btn-again" onclick="rate(1)">1 重来</button>
    <button class="btn-hard" onclick="rate(2)">2 困难</button>
    <button class="btn-good" onclick="rate(3)">3 良好</button>
    <button class="btn-easy" onclick="rate(4)">4 容易</button>
    <button onclick="nextCard()">下一张 →</button>
  </div>
  <div class="nav">
    <span>快捷键：Space 翻转 · 1-4 自评 · H 提示 · N 下一步推导 · ←/→ 切卡</span>
    <span id="statusText"></span>
  </div>
</div>
<script>
const DECK = ${safeData};
const STORAGE_KEY = "ai_finals_deck_v2_" + DECK.slug;
const THEME_KEY = "ai_finals_offline_theme";
const THEMES = [
  { id: "dark", cls: "", label: "主题：深色" },
  { id: "light", cls: "theme-light", label: "主题：亮色" },
  { id: "paper", cls: "theme-paper", label: "主题：护眼纸" }
];
let ratings = {};
try { ratings = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); } catch {}
let order = DECK.cards.map((_, i) => i);
let filterMode = "all";
let pos = 0;
let revealed = false;
let hintShown = false;
let stepsShown = 0;
let openedClozes = new Set();
let themeIdx = Math.max(0, THEMES.findIndex((t) => t.id === localStorage.getItem(THEME_KEY)));

function applyTheme() {
  document.body.classList.remove("theme-light", "theme-paper");
  if (THEMES[themeIdx].cls) document.body.classList.add(THEMES[themeIdx].cls);
  document.getElementById("themeBtn").textContent = THEMES[themeIdx].label;
  localStorage.setItem(THEME_KEY, THEMES[themeIdx].id);
}
function cycleTheme() {
  themeIdx = (themeIdx + 1) % THEMES.length;
  applyTheme();
}

document.getElementById("title").textContent = DECK.deckName;
document.getElementById("subtitle").textContent = "课程：" + (DECK.course || "人工智能专业期末复习") + " · 100% 离线 KaTeX 渲染 · 进度自动保存在本地";
applyTheme();

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function protectMath(raw, tokens) {
  const s = String(raw || "");
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] === "\\\\" && i + 1 < s.length) {
      if (s[i + 1] === "[") {
        const end = s.indexOf("\\\\]", i + 2);
        if (end !== -1) {
          tokens.push(s.slice(i, end + 2));
          out += "\\u0001M" + (tokens.length - 1) + "\\u0002";
          i = end + 2;
          continue;
        }
      } else if (s[i + 1] === "(") {
        const end = s.indexOf("\\\\)", i + 2);
        if (end !== -1) {
          tokens.push(s.slice(i, end + 2));
          out += "\\u0001M" + (tokens.length - 1) + "\\u0002";
          i = end + 2;
          continue;
        }
      }
      out += s[i] + s[i + 1];
      i += 2;
      continue;
    }
    if (s[i] === "$" && s[i + 1] === "$") {
      const end = s.indexOf("$$", i + 2);
      if (end !== -1) {
        tokens.push(s.slice(i, end + 2));
        out += "\\u0001M" + (tokens.length - 1) + "\\u0002";
        i = end + 2;
        continue;
      }
    }
    if (s[i] === "$") {
      let j = i + 1;
      let found = -1;
      while (j < s.length && s[j] !== "\\n") {
        if (s[j] === "\\\\" && j + 1 < s.length) { j += 2; continue; }
        if (s[j] === "$") { found = j; break; }
        j++;
      }
      if (found > i + 1) {
        tokens.push(s.slice(i, found + 1));
        out += "\\u0001M" + (tokens.length - 1) + "\\u0002";
        i = found + 1;
        continue;
      }
    }
    out += s[i];
    i++;
  }
  return out;
}

function formatTextSegment(raw) {
  const tokens = [];
  let s = protectMath(raw, tokens);
  s = escapeHtml(s);
  s = s.replace(/\\*\\*([^*]+?)\\*\\*/g, "<strong>$1</strong>");
  s = s.replace(/\`([^\`]+?)\`/g, "<code>$1</code>");
  s = s.replace(/\\r?\\n/g, "<br>");
  return s.replace(/\\u0001M(\\d+)\\u0002/g, (_, idx) => escapeHtml(tokens[Number(idx)]));
}

${workbench?.parseClozeSegments?.toString() ?? `function parseClozeSegments(raw) {
  const s = String(raw || "");
  const parts = [];
  let i = 0;
  let textStart = 0;
  while (i < s.length) {
    if (s[i] === "{" && s[i + 1] === "{" && (s[i + 2] === "c" || s[i + 2] === "C")) {
      let k = i + 3;
      while (k < s.length && s[k] >= "0" && s[k] <= "9") k++;
      if (k > i + 3 && s[k] === ":" && s[k + 1] === ":") {
        let j = k + 2;
        let depth = 0;
        let splitAt = -1;
        let closeAt = -1;
        while (j < s.length) {
          if (s[j] === "\\\\" && j + 1 < s.length) { j += 2; continue; }
          if (s[j] === "{") { depth++; j++; continue; }
          if (s[j] === "}") {
            if (depth === 0 && s[j + 1] === "}") { closeAt = j; break; }
            if (depth > 0) depth--;
            j++;
            continue;
          }
          if (splitAt < 0 && depth === 0 && s[j] === ":" && s[j + 1] === ":") {
            splitAt = j;
            j += 2;
            continue;
          }
          j++;
        }
        if (closeAt !== -1) {
          if (i > textStart) parts.push({ kind: "text", value: s.slice(textStart, i) });
          const innerStart = k + 2;
          const answer = splitAt !== -1 ? s.slice(innerStart, splitAt) : s.slice(innerStart, closeAt);
          const hint = splitAt !== -1 ? s.slice(splitAt + 2, closeAt).trim() : "";
          parts.push({ kind: "cloze", answer, hint });
          i = closeAt + 2;
          textStart = i;
          continue;
        }
      }
    }
    if (s[i] === "=" && s[i + 1] === "=") {
      const end = s.indexOf("==", i + 2);
      if (end > i + 2 && !s.slice(i + 2, end).includes("\\n")) {
        if (i > textStart) parts.push({ kind: "text", value: s.slice(textStart, i) });
        parts.push({ kind: "cloze", answer: s.slice(i + 2, end), hint: "" });
        i = end + 2;
        textStart = i;
        continue;
      }
    }
    i++;
  }
  if (textStart < s.length) parts.push({ kind: "text", value: s.slice(textStart) });
  return parts;
}`}

function renderRichHtml(raw, isRevealed, interactiveCloze) {
  const parts = parseClozeSegments(raw);
  let clozeIdx = 0;
  return parts.map((p) => {
    if (p.kind === "text") return formatTextSegment(p.value);
    const idx = clozeIdx++;
    const open = isRevealed || !interactiveCloze || openedClozes.has(idx);
    const label = open ? formatTextSegment(p.answer) : escapeHtml(p.hint ? "[ " + p.hint + " ]" : "[ ••• ]");
    return '<span role="button" tabindex="0" class="cloze-pill' + (open ? " open" : "") + '" onclick="toggleCloze(event,' + idx + ')" title="点击展开或隐藏该空">' + label + "</span>";
  }).join("");
}

function cardRatingKey(idx) {
  return DECK.cards[idx].id || String(idx);
}

function filteredIndices() {
  if (filterMode === "hard") {
    return order.filter((i) => {
      const r = ratings[cardRatingKey(i)];
      return r !== 3 && r !== 4;
    });
  }
  if (filterMode === "advanced") {
    return order.filter((i) => {
      const c = DECK.cards[i];
      return c.cardType === "cloze" || c.cardType === "derivation" || (Array.isArray(c.steps) && c.steps.length > 0);
    });
  }
  return order;
}

function updateStats() {
  let good = 0, hard = 0, again = 0;
  DECK.cards.forEach((_, i) => {
    const r = ratings[cardRatingKey(i)];
    if (r === 3 || r === 4) good++;
    else if (r === 2) hard++;
    else if (r === 1) again++;
  });
  document.getElementById("sTotal").textContent = DECK.cards.length;
  document.getElementById("sGood").textContent = good;
  document.getElementById("sHard").textContent = hard;
  document.getElementById("sAgain").textContent = again;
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

function resetCardViewState() {
  revealed = false;
  hintShown = false;
  stepsShown = 0;
  openedClozes = new Set();
}

function render() {
  updateStats();
  const list = filteredIndices();
  if (list.length === 0) {
    document.getElementById("counter").textContent = "全部通关！";
    document.getElementById("cardTypeBadge").textContent = "完成";
    document.getElementById("cardTypeBadge").className = "type-pill";
    document.getElementById("tags").textContent = "🎉 已完成当前筛选";
    document.getElementById("front").textContent = "当前筛选下已无待复习卡片！点击「全部」可再复习一遍。";
    document.getElementById("back").textContent = "";
    document.getElementById("hintBtn").style.display = "none";
    document.getElementById("stepNextBtn").style.display = "none";
    document.getElementById("stepAllBtn").style.display = "none";
    document.getElementById("hintBox").classList.remove("shown");
    document.getElementById("stepsWrap").classList.remove("shown");
    document.getElementById("answerBox").classList.remove("shown");
    document.getElementById("hintFooter").style.display = "none";
    return;
  }
  if (pos >= list.length) pos = 0;
  if (pos < 0) pos = list.length - 1;
  const idx = list[pos];
  const card = DECK.cards[idx];
  const steps = Array.isArray(card.steps) ? card.steps : [];
  const visibleSteps = revealed ? steps.length : Math.min(stepsShown, steps.length);

  document.getElementById("counter").textContent = "第 " + (pos + 1) + " / " + list.length + " 张";
  const typeEl = document.getElementById("cardTypeBadge");
  if (card.cardType === "cloze") { typeEl.textContent = "完形填空"; typeEl.className = "type-pill cloze"; }
  else if (card.cardType === "derivation") { typeEl.textContent = "分步推导"; typeEl.className = "type-pill derivation"; }
  else { typeEl.textContent = "核心概念"; typeEl.className = "type-pill"; }

  document.getElementById("tags").textContent = (card.tags && card.tags.length) ? card.tags.join(" · ") : (DECK.course || "考点");
  document.getElementById("front").innerHTML = renderRichHtml(card.front, revealed, true);
  document.getElementById("back").innerHTML = renderRichHtml(card.back, true, false);

  const hintBtn = document.getElementById("hintBtn");
  const hintBox = document.getElementById("hintBox");
  if (card.hint) {
    hintBtn.style.display = "inline-block";
    hintBtn.textContent = hintShown ? "💡 隐藏提示 (H)" : "💡 显示提示 (H)";
    hintBox.innerHTML = "<strong>思路提示：</strong>" + formatTextSegment(card.hint);
    hintBox.classList.toggle("shown", hintShown);
  } else {
    hintBtn.style.display = "none";
    hintBox.classList.remove("shown");
  }

  const stepNextBtn = document.getElementById("stepNextBtn");
  const stepAllBtn = document.getElementById("stepAllBtn");
  const stepsWrap = document.getElementById("stepsWrap");
  const stepsList = document.getElementById("stepsList");
  if (steps.length > 0) {
    const remaining = steps.length - visibleSteps;
    stepNextBtn.style.display = remaining > 0 ? "inline-block" : "none";
    stepNextBtn.textContent = "🪜 下一步推导 (" + visibleSteps + "/" + steps.length + ") [N]";
    stepAllBtn.style.display = remaining > 1 ? "inline-block" : "none";
    stepsWrap.classList.toggle("shown", visibleSteps > 0);
    document.getElementById("stepsCounter").textContent = "分步推导（已展开 " + visibleSteps + " / " + steps.length + " 步）";
    stepsList.innerHTML = steps.slice(0, visibleSteps).map((st, sIdx) => (
      '<div class="step-item"><div class="step-num">STEP ' + (sIdx + 1) + '</div><div>' + formatTextSegment(st) + "</div></div>"
    )).join("");
  } else {
    stepNextBtn.style.display = "none";
    stepAllBtn.style.display = "none";
    stepsWrap.classList.remove("shown");
    stepsList.innerHTML = "";
  }

  document.getElementById("answerBox").classList.toggle("shown", revealed);
  document.getElementById("sourceRef").textContent = card.sourceRef ? ("出处：" + card.sourceRef) : "";
  document.getElementById("hintFooter").style.display = revealed ? "none" : "block";

  const r = ratings[cardRatingKey(idx)];
  const labels = { 1: "重来", 2: "困难", 3: "良好", 4: "容易" };
  document.getElementById("statusText").textContent = "当前自评：" + (labels[r] || "未评估");
  renderMath();
}

function toggleCloze(e, idx) {
  e.stopPropagation();
  if (openedClozes.has(idx)) openedClozes.delete(idx);
  else openedClozes.add(idx);
  render();
}
function toggleHint() { hintShown = !hintShown; render(); }
function revealNextStep() {
  const list = filteredIndices();
  if (!list.length) return;
  const steps = DECK.cards[list[pos]].steps || [];
  if (stepsShown < steps.length) { stepsShown++; render(); }
}
function revealAllSteps() {
  const list = filteredIndices();
  if (!list.length) return;
  stepsShown = (DECK.cards[list[pos]].steps || []).length;
  render();
}
function toggleAnswer() { revealed = !revealed; render(); }
function nextCard() { resetCardViewState(); pos++; render(); }
function prevCard() { resetCardViewState(); pos--; render(); }
function rate(level) {
  const list = filteredIndices();
  if (!list.length) return;
  ratings[cardRatingKey(list[pos])] = level;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ratings));
  resetCardViewState();
  if (filterMode !== "hard" || (level !== 3 && level !== 4)) pos++;
  render();
}
function setFilter(mode) {
  filterMode = mode; pos = 0; resetCardViewState();
  document.getElementById("fAll").classList.toggle("active", mode === "all");
  document.getElementById("fHard").classList.toggle("active", mode === "hard");
  document.getElementById("fAdv").classList.toggle("active", mode === "advanced");
  render();
}
function shuffleDeck() {
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  pos = 0; resetCardViewState(); render();
}
function resetProgress() {
  if (!confirm("确定清空本牌组的离线自评记录？")) return;
  ratings = {}; localStorage.removeItem(STORAGE_KEY); pos = 0; resetCardViewState(); render();
}
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === "Space") { e.preventDefault(); toggleAnswer(); }
  else if (e.key === "ArrowRight") nextCard();
  else if (e.key === "ArrowLeft") prevCard();
  else if (e.key === "1") rate(1);
  else if (e.key === "2") rate(2);
  else if (e.key === "3") rate(3);
  else if (e.key === "4") rate(4);
  else if (e.key === "h" || e.key === "H") toggleHint();
  else if (e.key === "n" || e.key === "N") revealNextStep();
});
window.addEventListener("load", render);
</script>
</body>
</html>`;
}

function handleFlashcardDeckBuild(args, outputs, keepExisting = true) {
  const deckName = String(args.deckName || "").trim();
  if (!deckName) throw new Error("Missing required 'deckName'.");
  const cards = Array.isArray(args.cards) ? args.cards : [];
  if (cards.length === 0) throw new Error("'cards' must be a non-empty array of { front, back, tags? }.");
  const slug = sanitizeSlug(deckName);
  const now = new Date().toISOString();

  const outDir = args.outputDir ? String(args.outputDir) : path.join(DEFAULT_STUDY_ROOT, "flashcards");
  ensureDir(outDir);
  const tsvPath = path.join(outDir, `${slug}.tsv`);
  const deckJsonPath = path.join(outDir, `${slug}.deck.json`);
  const htmlPath = path.join(outDir, `${slug}.html`);
  const workbenchUrl = `${WORKBENCH_BASE_URL}/#deck=${encodeURIComponent(slug)}`;

  // Only live decks merge by card identity. A rescue export is a filtered snapshot.
  const merged = new Map();
  let current;
  if (existsSync(deckJsonPath)) {
    current = JSON.parse(readFileSync(deckJsonPath, "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(current?.cards)) throw new Error("Invalid .deck.json. Original preserved.");
    if (keepExisting && path.relative(outDir, path.join(DEFAULT_STUDY_ROOT, "flashcards")) === "") {
      for (const c of current.cards) {
        const front = String(c?.front || "").trim();
        const id = String(c?.id || "").trim() || computeCardId(slug, front);
        if (!front || merged.has(id)) throw new Error("Invalid or duplicate deck card. Original preserved.");
        merged.set(id, { ...c, id, front, tags: normalizeStringArray(c.tags) });
      }
    }
  }
  const course = String(args.course || current?.course || "AI Finals").trim();
  for (const [idx, input] of cards.entries()) {
    const front = String(input?.front || "").trim();
    const id = String(input?.id || "").trim() || computeCardId(slug, front);
    // Omitted metadata survives an answer correction. Explicit "" and [] still clear it.
    const previous = merged.get(id);
    const c = { ...previous, ...input };
    const steps = Array.isArray(c.steps) ? c.steps.map(s => String(s ?? "").trim()).filter(Boolean) : [];
    const cloze = workbench?.hasClozeSyntax(front);
    const back = String(input?.back || "").trim() || (cloze ? workbench.revealClozeText(front) : "");
    if (!front || !back) throw new Error(`Card at index ${idx} must have non-empty 'front' and 'back'.`);
    const inheritedType = previous?.front === front ? previous.cardType : undefined;
    const rawType = String(input?.cardType ?? inheritedType ?? "").trim().toLowerCase();
    const cardType = VALID_CARD_TYPES.has(rawType) ? rawType : cloze ? "cloze" : steps.length ? "derivation" : "basic";
    const hint = typeof c.hint === "string" ? c.hint.trim() : "";
    const sourceRef = typeof c.sourceRef === "string" ? c.sourceRef.trim() : "";
    merged.set(id, { ...previous, id, cardType, front, back, hint, steps, tags: normalizeStringArray(c.tags), sourceRef });
  }
  const normalized = [...merged.values()];
  const includeAnkiHeaders = args.ankiHeaders !== false;
  let tsvContent;
  if (workbench) {
    const tagged = normalized.map(c => ({
      ...c, tags: [...c.tags, ...(c.cardType && c.cardType !== "basic" ? [c.cardType] : [])],
    }));
    tsvContent = workbench.exportDeckToAnkiTsv({ deckName, course }, tagged, { includeHeaders: includeAnkiHeaders });
  } else {
    const escTsv = (s) => String(s ?? "").replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
    const tsvRows = normalized.map((c) => {
      const tagList = [course, ...c.tags];
      if (c.cardType && c.cardType !== "basic") tagList.push(c.cardType);
      const tagStr = [...new Set(tagList.map((t) => t.replace(/\s+/g, "_")).filter(Boolean))].join(" ");
      return `${escTsv(c.front)}\t${escTsv(c.back)}\t${tagStr}`;
    });
    const safeDeckHeader = `${course.replace(/[\r\n\t]+/g, " ")}::${deckName.replace(/[\r\n\t]+/g, " ")}`;
    tsvContent = includeAnkiHeaders
      ? ["#separator:tab", "#html:true", `#deck:${safeDeckHeader}`, "#tags column:3", ...tsvRows].join("\n") + "\n"
      : `${tsvRows.join("\n")}\n`;
  }

  const deckJsonObj = {
    ...current,
    schemaVersion: 1,
    deckName,
    course,
    generatedBy: SERVER_NAME,
    updatedAt: now,
    cards: normalized,
  };

  outputs.push(
    [tsvPath, tsvContent],
    [deckJsonPath, JSON.stringify(deckJsonObj, null, 2) + "\n"],
    [htmlPath, buildFlashcardHtml({ deckName, slug, course, updatedAt: now, cards: normalized })],
  );

  return {
    ok: true,
    deckName,
    course,
    cardCount: normalized.length,
    ankiTsvPath: tsvPath,
    interactiveHtmlPath: htmlPath,
    deckJsonPath,
    workbenchUrl,
  };
}

function handleMistakeLogManage(args, outputs) {
  function saveMistakes(jsonPath, mdPath, items) {
    outputs.push([jsonPath, JSON.stringify(items, null, 2) + "\n"], [mdPath, renderMistakesMarkdown(items)]);
  }
  const action = args.action || "list";
  const studyRoot = args.studyRoot ? String(args.studyRoot) : DEFAULT_STUDY_ROOT;
  const jsonPath = path.join(studyRoot, "mistakes.json");
  const mdPath = path.join(studyRoot, "mistakes.md");
  const items = readMistakes(jsonPath);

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
    const byCourse = Object.create(null);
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
      tags: normalizeStringArray(args.tags),
      source: typeof args.source === "string" ? args.source.trim() : "",
      cardId: typeof args.cardId === "string" && args.cardId.trim() ? args.cardId.trim() : null,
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
    if (args.tags !== undefined) found.tags = normalizeStringArray(args.tags);
    if (args.source !== undefined) found.source = String(args.source || "").trim();
    if (args.cardId !== undefined) found.cardId = String(args.cardId || "").trim() || null;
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

  if (action === "export_flashcards") {
    const maxMastery = args.maxMastery !== undefined ? Math.max(1, Math.min(5, Number(args.maxMastery))) : 2;
    const courseRaw = typeof args.course === "string" ? args.course.trim() : "";
    const courseFilter = courseRaw ? courseRaw.toLowerCase() : null;
    const matched = items.filter((it) => {
      if ((Number(it.mastery) || 1) > maxMastery) return false;
      if (courseFilter && !String(it.course || "").toLowerCase().includes(courseFilter)) return false;
      return true;
    });
    if (matched.length === 0) {
      return {
        ok: false,
        matched: 0,
        cardCount: 0,
        message: "No matching mistakes found for export_flashcards.",
        jsonPath,
        mdPath,
      };
    }
    const deckName =
      typeof args.deckName === "string" && args.deckName.trim()
        ? args.deckName.trim()
        : courseRaw
          ? `${courseRaw}-高危错题急救牌组`
          : "AI-高危错题急救牌组";
    const deckCourse = courseRaw || "期末高危错题急救";
    const outputDir = args.outputDir ? String(args.outputDir) : path.join(studyRoot, "flashcards");
    const slug = sanitizeSlug(deckName);

    let linkedChanged = false;
    const cards = matched.map((m) => {
      const front = `[${m.course} · ${m.topic}]\n${m.question}`;
      const back = m.myError ? `${m.correctKey}\n\n⚠️ 易错警醒：${m.myError}` : m.correctKey;
      const hint = m.myError
        ? `警惕曾犯错因：${m.myError}`
        : `所属考点：${m.course} / ${m.topic}（当前熟练度 ${m.mastery}/5）`;
      const cardId = typeof m.cardId === "string" && m.cardId.trim() ? m.cardId.trim() : computeCardId(slug, front);
      if (!m.cardId) {
        m.cardId = cardId;
        linkedChanged = true;
      }
      const tags = normalizeStringArray([m.course, m.topic, ...(Array.isArray(m.tags) ? m.tags : []), "错题急救"]);
      const sourceRef = `mistake:${m.id}${m.source ? ` (${m.source})` : ""}`;
      return { id: cardId, cardType: "basic", front, back, hint, steps: [], tags, sourceRef };
    });

    if (linkedChanged) {
      saveMistakes(jsonPath, mdPath, items);
    }

    const deckResult = handleFlashcardDeckBuild({
      deckName,
      course: deckCourse,
      cards,
      outputDir,
    }, outputs, false);
    return {
      ...deckResult,
      matched: matched.length,
      exportedMistakeIds: matched.map((m) => m.id),
      jsonPath,
      mdPath,
    };
  }

  throw new Error(`Unsupported action '${action}'. Allowed: list, stats, add, update_mastery, delete, export_flashcards.`);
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
      "Generate 3 synced study outputs: an Anki 2.1.54+ .tsv deck, a structured .deck.json sidecar (auto-synced with the local FSRS-5 Study Workbench at http://127.0.0.1:18777), and a 100% offline interactive KaTeX HTML study page supporting cloze deletions ({{c1::ans::hint}}), progressive derivation steps, hints, and 4-level FSRS-style rating.",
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
              id: { type: "string", description: "Optional explicit card ID (deterministic SHA-1 ID generated when omitted)." },
              cardType: {
                type: "string",
                enum: ["basic", "cloze", "derivation"],
                description: "Card format: 'basic' (default), 'cloze' ({{c1::ans::hint}}), or 'derivation' (progressive steps).",
              },
              front: { type: "string", description: "Question / cloze prompt (supports LaTeX $...$ / $$...$$ and {{c1::ans::hint}})." },
              back: { type: "string", description: "Answer / final conclusion / key takeaway." },
              hint: { type: "string", description: "Optional recall hint shown on demand (H)." },
              steps: {
                type: "array",
                items: { type: "string" },
                description: "Optional progressive math derivation steps revealed one by one.",
              },
              tags: { type: "array", items: { type: "string" } },
              sourceRef: { type: "string", description: "Optional lecture slide, textbook chapter, or paper reference." },
            },
            required: ["front", "back"],
          },
        },
        ankiHeaders: { type: "boolean", description: "Include Anki 2.1.54+ metadata headers in .tsv (default true)." },
        outputDir: { type: "string", description: "Optional output directory (defaults to $AI_STUDY_ROOT/flashcards)." },
      },
      required: ["deckName", "cards"],
      additionalProperties: false,
    },
  },
  {
    name: "mistake_log_manage",
    description:
      "Manage the persistent AI finals mistake notebook (mistakes.json + auto-rendered mistakes.md) and export high-risk mistakes directly to an FSRS-ready flashcard deck. Actions: 'list', 'stats', 'add', 'update_mastery', 'delete', 'export_flashcards'.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "stats", "add", "update_mastery", "delete", "export_flashcards"] },
        course: { type: "string", description: "Course name (e.g. '概率统计', '机器学习', '最优化')." },
        topic: { type: "string", description: "Chapter or topic name." },
        question: { type: "string", description: "Problem statement or concept." },
        myError: { type: "string", description: "What went wrong / trap to avoid." },
        correctKey: { type: "string", description: "Verified solution / key formula." },
        mastery: { type: "integer", minimum: 1, maximum: 5, description: "Mastery level 1 (high risk) to 5 (mastered)." },
        maxMastery: { type: "integer", minimum: 1, maximum: 5, description: "Filter for 'list' or 'export_flashcards' (default 2 for export_flashcards)." },
        id: { type: "string", description: "Mistake ID for 'update_mastery' or 'delete'." },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags for 'add' or 'update_mastery'." },
        source: { type: "string", description: "Optional origin label (e.g. 'mock_exam', 'lecture_ch3') for 'add' or 'update_mastery'." },
        cardId: { type: "string", description: "Optional linked flashcard ID for 'add' or 'update_mastery'." },
        deckName: { type: "string", description: "Optional deck title for action='export_flashcards'." },
        outputDir: { type: "string", description: "Optional flashcards output directory for action='export_flashcards'." },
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
    case "mistake_log_manage": {
      const deck = name === "flashcard_deck_build";
      const root = deck && args.outputDir ? path.dirname(path.resolve(args.outputDir))
        : !deck && args.studyRoot ? args.studyRoot : DEFAULT_STUDY_ROOT;
      const outputs = [];
      const run = () => {
        const result = deck ? handleFlashcardDeckBuild(args, outputs) : handleMistakeLogManage(args, outputs);
        writeBatch(outputs);
        return result;
      };
      if (!deck && ["list", "stats"].includes(args.action || "list")) return run();
      return withStudyLock(root, run);
    }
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
