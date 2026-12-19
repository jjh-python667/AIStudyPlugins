#!/usr/bin/env node
/**
 * Offline smoke test for AIStudyPlugins manifests and ai-study-mcp.mjs stdio JSON-RPC server.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SCRIPT = path.join(ROOT, "ai-finals-coach", "runtime", "ai-study-mcp.mjs");

// 1. Validate marketplace & all plugin manifests
const marketplace = JSON.parse(readFileSync(path.join(ROOT, ".agents", "plugins", "marketplace.json"), "utf8"));
assert.equal(marketplace.plugins.length, 4, "expected 4 plugins in marketplace.json");
for (const entry of marketplace.plugins) {
  const pluginDir = path.resolve(ROOT, entry.source.path);
  const manifestPath = path.join(pluginDir, ".codex-plugin", "plugin.json");
  assert.ok(existsSync(manifestPath), `missing manifest: ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.name, entry.name);
  assert.ok(existsSync(path.join(pluginDir, manifest.interface.logo)), `missing logo for ${entry.name}`);
  if (manifest.mcpServers) {
    const mcpCfgPath = path.join(pluginDir, manifest.mcpServers);
    assert.ok(existsSync(mcpCfgPath), `missing mcp config: ${mcpCfgPath}`);
    const mcpCfg = JSON.parse(readFileSync(mcpCfgPath, "utf8"));
    const srv = mcpCfg.mcpServers?.["ai-study-tools"];
    assert.ok(srv, "missing ai-study-tools MCP entry");
    assert.ok(existsSync(path.resolve(pluginDir, srv.args[0])), "MCP script path does not resolve from plugin dir");
  }
}

// 2. Spawn ai-study-mcp.mjs with isolated temp AI_STUDY_ROOT
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ai-study-mcp-smoke-"));
const child = spawn(process.execPath, [MCP_SCRIPT], {
  cwd: path.join(ROOT, "ai-finals-coach"),
  env: { ...process.env, AI_STUDY_ROOT: tmpRoot },
  stdio: ["pipe", "pipe", "pipe"],
});

const rl = readline.createInterface({ input: child.stdout });
const pending = new Map();
let nextId = 1;

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});

function callRpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout for ${method}`));
    }, 10_000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

function parseToolPayload(resp) {
  assert.ok(resp.result && !resp.result.isError, `tool call failed: ${JSON.stringify(resp)}`);
  return JSON.parse(resp.result.content[0].text);
}

function assertOfflineHtml(htmlText, label) {
  assert.ok(htmlText.includes("../app/vendor/katex/katex.min.css"), `${label}: missing offline katex.min.css`);
  assert.ok(htmlText.includes("../app/vendor/katex/katex.min.js"), `${label}: missing offline katex.min.js`);
  assert.ok(
    htmlText.includes("../app/vendor/katex/contrib/auto-render.min.js"),
    `${label}: missing offline auto-render.min.js`,
  );
  assert.ok(!/cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/i.test(htmlText), `${label}: contains external CDN`);
  assert.ok(!/https:\/\//i.test(htmlText), `${label}: contains external https:// URL`);
  assert.ok(htmlText.includes("http://127.0.0.1:18777/#deck="), `${label}: missing local workbench link`);
}

try {
  const initResp = await callRpc("initialize", { protocolVersion: "2024-11-05" });
  assert.equal(initResp.result.serverInfo.name, "ai-study-tools");

  const pingResp = await callRpc("ping");
  assert.deepEqual(pingResp.result, {});

  const listResp = await callRpc("tools/list");
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    "arxiv_search",
    "arxiv_get_paper",
    "wikipedia_lookup",
    "study_material_extract",
    "flashcard_deck_build",
    "mistake_log_manage",
  ]);

  // Test study_material_extract on temp .md and .ipynb
  const mdSample = path.join(tmpRoot, "lecture.md");
  writeFileSync(mdSample, "# Backpropagation\nChain rule derivation.", "utf8");
  const mdOut = parseToolPayload(
    await callRpc("tools/call", { name: "study_material_extract", arguments: { filePath: mdSample } }),
  );
  assert.equal(mdOut.format, "md");
  assert.ok(mdOut.content.includes("Chain rule"));

  const nbSample = path.join(tmpRoot, "demo.ipynb");
  writeFileSync(
    nbSample,
    JSON.stringify({ cells: [{ cell_type: "code", source: ["import numpy as np\n"] }] }),
    "utf8",
  );
  const nbOut = parseToolPayload(
    await callRpc("tools/call", { name: "study_material_extract", arguments: { filePath: nbSample } }),
  );
  assert.equal(nbOut.format, "ipynb");
  assert.equal(nbOut.cellCount, 1);

  // Test flashcard_deck_build (backwards-compatible minimal card + synced .deck.json + offline HTML + Anki headers)
  const basicFront = "Why scale by $1/\\sqrt{d_k}$?";
  const deckOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "flashcard_deck_build",
      arguments: {
        deckName: "Smoke Test Deck",
        course: "Deep Learning",
        cards: [{ front: basicFront, back: "Prevent softmax saturation.", tags: ["Transformer"] }],
      },
    }),
  );
  assert.equal(deckOut.ok, true);
  assert.equal(deckOut.cardCount, 1);
  assert.ok(existsSync(deckOut.ankiTsvPath));
  assert.ok(existsSync(deckOut.interactiveHtmlPath));
  assert.ok(existsSync(deckOut.deckJsonPath));
  assert.equal(deckOut.workbenchUrl, "http://127.0.0.1:18777/#deck=Smoke-Test-Deck");

  const expectedDetId = `card_${createHash("sha1").update(`Smoke-Test-Deck\0${basicFront}`, "utf8").digest("hex").slice(0, 10)}`;
  const basicDeckJson = JSON.parse(readFileSync(deckOut.deckJsonPath, "utf8"));
  assert.equal(basicDeckJson.schemaVersion, 1);
  assert.equal(basicDeckJson.generatedBy, "ai-study-tools");
  assert.equal(basicDeckJson.cards.length, 1);
  assert.equal(basicDeckJson.cards[0].id, expectedDetId);
  assert.equal(basicDeckJson.cards[0].cardType, "basic");

  const basicTsv = readFileSync(deckOut.ankiTsvPath, "utf8");
  assert.ok(basicTsv.startsWith("#separator:tab\n#html:true\n#deck:Deep Learning::Smoke Test Deck\n#tags column:3\n"));

  const basicHtml = readFileSync(deckOut.interactiveHtmlPath, "utf8");
  assertOfflineHtml(basicHtml, "basic deck HTML");

  // Test flashcard_deck_build with Cloze + Progressive Derivation Steps + explicit ID
  const richDeckOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "flashcard_deck_build",
      arguments: {
        deckName: "Cloze And Derivation Test",
        course: "Optimization",
        cards: [
          {
            cardType: "cloze",
            front: "GD step size for $L$-smooth function is {{c1::$1/L$::step}}.",
            back: "$\\eta = 1/L$ guarantees monotonic decrease.",
            hint: "Recall Descent Lemma",
            tags: ["GD", "Convex"],
            sourceRef: "Lecture 4 p.12",
          },
          {
            id: "card_custom_ridge",
            cardType: "derivation",
            front: "Derive Ridge closed-form solution.",
            back: "$\\hat{w} = (X^TX + \\lambda I)^{-1}X^Ty$",
            hint: "Set gradient to zero",
            steps: ["Write $J(w) = \\|Xw-y\\|_2^2 + \\lambda\\|w\\|_2^2$", "Solve $(X^TX + \\lambda I)w = X^Ty$"],
            tags: ["Ridge"],
            sourceRef: "Lecture 2",
          },
        ],
      },
    }),
  );
  assert.equal(richDeckOut.ok, true);
  assert.equal(richDeckOut.cardCount, 2);
  const richJson = JSON.parse(readFileSync(richDeckOut.deckJsonPath, "utf8"));
  assert.equal(richJson.cards[0].cardType, "cloze");
  assert.ok(richJson.cards[0].front.includes("{{c1::$1/L$::step}}"));
  assert.equal(richJson.cards[0].hint, "Recall Descent Lemma");
  assert.equal(richJson.cards[0].sourceRef, "Lecture 4 p.12");
  assert.match(richJson.cards[0].id, /^card_[0-9a-f]{10}$/);
  assert.equal(richJson.cards[1].id, "card_custom_ridge");
  assert.equal(richJson.cards[1].cardType, "derivation");
  assert.deepEqual(richJson.cards[1].steps, [
    "Write $J(w) = \\|Xw-y\\|_2^2 + \\lambda\\|w\\|_2^2$",
    "Solve $(X^TX + \\lambda I)w = X^Ty$",
  ]);
  const richHtml = readFileSync(richDeckOut.interactiveHtmlPath, "utf8");
  assertOfflineHtml(richHtml, "rich deck HTML");
  assert.ok(richHtml.includes("card_custom_ridge"));
  assert.ok(richHtml.includes("1 重来") && richHtml.includes("4 容易"));

  // Test mistake_log_manage full CRUD + tags/source/cardId + export_flashcards
  const addOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "mistake_log_manage",
      arguments: {
        action: "add",
        course: "Probability",
        topic: "Bayes",
        question: "Compute posterior",
        myError: "Forgot normalizing constant P(B)",
        correctKey: "P(A|B)=P(B|A)P(A)/P(B)",
        mastery: 1,
        tags: ["posterior", "conditional"],
        source: "mock_exam",
        cardId: "card_bayes_001",
      },
    }),
  );
  assert.equal(addOut.ok, true);
  const id = addOut.entry.id;
  assert.deepEqual(addOut.entry.tags, ["posterior", "conditional"]);
  assert.equal(addOut.entry.source, "mock_exam");
  assert.equal(addOut.entry.cardId, "card_bayes_001");

  const addOut2 = parseToolPayload(
    await callRpc("tools/call", {
      name: "mistake_log_manage",
      arguments: {
        action: "add",
        course: "Deep Learning",
        topic: "Normalization",
        question: "BN vs LN axis",
        correctKey: "BN over batch, LN over hidden features",
        mastery: 2,
      },
    }),
  );
  assert.equal(addOut2.ok, true);
  const id2 = addOut2.entry.id;

  const statsOut = parseToolPayload(
    await callRpc("tools/call", { name: "mistake_log_manage", arguments: { action: "stats" } }),
  );
  assert.equal(statsOut.total, 2);
  assert.equal(statsOut.highRiskCount, 2);

  // Verify upgraded mistakes.md includes course summary table
  const mistakesMd = readFileSync(addOut.mdPath, "utf8");
  assert.ok(mistakesMd.includes("课程掌握度概览"), "mistakes.md should include course summary table");
  assert.ok(mistakesMd.includes("高危未掌握"), "mistakes.md should show high-risk count");

  // Test export_flashcards on high-risk mistakes (mastery <= 2)
  const expOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "mistake_log_manage",
      arguments: {
        action: "export_flashcards",
        maxMastery: 2,
        deckName: "Smoke Mistake Rescue",
      },
    }),
  );
  assert.equal(expOut.ok, true);
  assert.equal(expOut.matched, 2);
  assert.equal(expOut.cardCount, 2);
  assert.deepEqual(expOut.exportedMistakeIds, [id, id2]);
  assert.ok(existsSync(expOut.deckJsonPath));
  assert.ok(existsSync(expOut.ankiTsvPath));
  assert.ok(existsSync(expOut.interactiveHtmlPath));
  assert.equal(expOut.workbenchUrl, "http://127.0.0.1:18777/#deck=Smoke-Mistake-Rescue");
  assertOfflineHtml(readFileSync(expOut.interactiveHtmlPath, "utf8"), "exported mistakes HTML");
  const expDeckJson = JSON.parse(readFileSync(expOut.deckJsonPath, "utf8"));
  assert.equal(expDeckJson.cards[0].id, "card_bayes_001");
  assert.match(expDeckJson.cards[1].id, /^card_[0-9a-f]{10}$/);

  // Test update_mastery preserving and updating metadata
  const updOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "mistake_log_manage",
      arguments: { action: "update_mastery", id, mastery: 4, tags: ["posterior", "mastered"] },
    }),
  );
  assert.equal(updOut.entry.mastery, 4);
  assert.deepEqual(updOut.entry.tags, ["posterior", "mastered"]);
  assert.equal(updOut.entry.source, "mock_exam");
  assert.equal(updOut.entry.cardId, "card_bayes_001");

  // Delete both test mistakes
  const delOut1 = parseToolPayload(
    await callRpc("tools/call", { name: "mistake_log_manage", arguments: { action: "delete", id } }),
  );
  assert.equal(delOut1.total, 1);
  const delOut2 = parseToolPayload(
    await callRpc("tools/call", { name: "mistake_log_manage", arguments: { action: "delete", id: id2 } }),
  );
  assert.equal(delOut2.total, 0);

  // Paired install: drive the real stdio MCP and a separate StudyStore in one temp root.
  const app = path.resolve(ROOT, "../../Study/app");
  if (existsSync(path.join(app, "lib/store.mjs"))) {
    const io = "study-files.mjs";
    assert.equal(readFileSync(path.join(app, "lib", io), "utf8").replace(/\r\n/g, "\n"),
      readFileSync(path.join(path.dirname(MCP_SCRIPT), io), "utf8").replace(/\r\n/g, "\n"));
    const { StudyStore } = await import(pathToFileURL(path.join(app, "lib/store.mjs")).href);
    const opts = { studyRoot: tmpRoot, memoryPath: path.join(tmpRoot, "isolated.jsonl") };
    const store = new StudyStore(opts);
    const rpc = (name, args) => callRpc("tools/call", { name, arguments: args }).then(parseToolPayload);
    const deck = "Concurrent";
    const seed = await store.addCards({ deckId: deck, front: "seed", back: "s" });
    await store.reviewCard({ cardId: seed.card.id, rating: 3 });
    const jobs = [];
    for (let i = 0; i < 12; i++) {
      const q = { course: "ML", topic: "Test", correctKey: "k" };
      jobs.push(rpc("mistake_log_manage", { action: "add", ...q, question: "mcp-" + i }));
      jobs.push(rpc("flashcard_deck_build", { deckName: deck, cards: [{ front: "mcp-" + i, back: "b" }] }));
      await store.addMistake({ ...q, question: "app-" + i });
      await store.addCards({ deckId: deck, front: "app-" + i, back: "b" });
    }
    await Promise.all(jobs);
    const final = new StudyStore(opts);
    const mistakes = final.loadMistakes();
    assert.equal(new Set(mistakes.map(m => m.question)).size, 24);
    const md = readFileSync(final.mistakesMdPath, "utf8");
    assert.ok(mistakes.every(m => md.includes(m.id)));
    const cards = JSON.parse(readFileSync(path.join(tmpRoot, "flashcards", deck + ".deck.json"), "utf8")).cards;
    assert.equal(new Set(cards.map(c => c.front)).size, 25);
    assert.equal(final.state.cards[seed.card.id].fsrs.reps, 1);
    writeFileSync(mdSample, String.raw`# 矩阵
\(\frac{x_{i}}{\sqrt{d_k}}\)`);
    const extracted = await rpc("study_material_extract", { filePath: mdSample });
    assert.equal(extracted.formulas.length, 1);
    assert.ok(extracted.candidateCards.length);
    // Legacy sidecars omit optional fields. An answer correction is not a metadata reset.
    const oldDeck = path.join(tmpRoot, "flashcards", "Legacy.deck.json");
    writeFileSync(oldDeck, JSON.stringify({ course: "数理统计", cards: [
      { front: "旧卡", back: "旧答案" },
      { id: "legacy-id", front: "公式", back: "a", cardType: "derivation", steps: ["先化简"],
        hint: "提示", tags: ["重点"], sourceRef: "讲义" },
    ] }));
    const update = { deckName: "Legacy", cards: [{ id: "legacy-id", front: "公式", back: "b" }] };
    await rpc("flashcard_deck_build", update);
    const merged = JSON.parse(readFileSync(oldDeck, "utf8"));
    assert.equal(merged.course, "数理统计");
    assert.equal(merged.cards.length, 2);
    assert.ok(merged.cards[0].id);
    assert.deepEqual(merged.cards[1], { id: "legacy-id", front: "公式", back: "b", cardType: "derivation",
      steps: ["先化简"], hint: "提示", tags: ["重点"], sourceRef: "讲义" });
    update.cards[0].tags = [];
    update.cards[0].hint = "";
    update.cards.push({ front: String.raw`{{c1::$\frac{x}{y}$::比值}}`, back: "" });
    await rpc("flashcard_deck_build", update);
    const cleared = JSON.parse(readFileSync(oldDeck, "utf8")).cards;
    assert.deepEqual(cleared[1].tags, []);
    assert.equal(cleared[1].hint, "");
    assert.equal(cleared[2].cardType, "cloze");
    assert.ok(cleared[2].back.includes(String.raw`\frac{x}{y}`));

    const dup = JSON.stringify({ cards: [merged.cards[0], merged.cards[0]] });
    writeFileSync(oldDeck, dup);
    const duplicate = await callRpc("tools/call", { name: "flashcard_deck_build", arguments: update });
    assert.ok(duplicate.result?.isError || duplicate.error);
    assert.equal(readFileSync(oldDeck, "utf8"), dup);

    writeFileSync(final.mistakesJsonPath, "[broken");
    const denied = await callRpc("tools/call", { name: "mistake_log_manage",
      arguments: { action: "add", course: "a", topic: "b", question: "c", correctKey: "d" } });
    assert.ok(denied.result?.isError || denied.error);
    assert.equal(readFileSync(final.mistakesJsonPath, "utf8"), "[broken");
    console.log("Paired MCP/workbench: 24 mistakes, 25 cards, retained FSRS, extraction and corruption checks passed.");
  }

  console.log("AIStudyPlugins smoke-test PASSED (4 manifests + 6 MCP tools + offline deck.json/cloze/derivation/export_flashcards verified).");
} finally {
  child.stdin.end();
  child.kill();
  rmSync(tmpRoot, { recursive: true, force: true });
}
