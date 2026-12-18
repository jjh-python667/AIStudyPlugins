#!/usr/bin/env node
/**
 * Offline smoke test for AIStudyPlugins manifests and ai-study-mcp.mjs stdio JSON-RPC server.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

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

  // Test flashcard_deck_build
  const deckOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "flashcard_deck_build",
      arguments: {
        deckName: "Smoke Test Deck",
        course: "Deep Learning",
        cards: [{ front: "Why scale by $1/\\sqrt{d_k}$?", back: "Prevent softmax saturation.", tags: ["Transformer"] }],
      },
    }),
  );
  assert.equal(deckOut.ok, true);
  assert.ok(existsSync(deckOut.ankiTsvPath));
  assert.ok(existsSync(deckOut.interactiveHtmlPath));

  // Test mistake_log_manage full CRUD
  const addOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "mistake_log_manage",
      arguments: {
        action: "add",
        course: "Probability",
        topic: "Bayes",
        question: "Compute posterior",
        correctKey: "P(A|B)=P(B|A)P(A)/P(B)",
        mastery: 1,
      },
    }),
  );
  assert.equal(addOut.ok, true);
  const id = addOut.entry.id;

  const statsOut = parseToolPayload(
    await callRpc("tools/call", { name: "mistake_log_manage", arguments: { action: "stats" } }),
  );
  assert.equal(statsOut.total, 1);
  assert.equal(statsOut.highRiskCount, 1);

  const updOut = parseToolPayload(
    await callRpc("tools/call", {
      name: "mistake_log_manage",
      arguments: { action: "update_mastery", id, mastery: 4 },
    }),
  );
  assert.equal(updOut.entry.mastery, 4);

  const delOut = parseToolPayload(
    await callRpc("tools/call", { name: "mistake_log_manage", arguments: { action: "delete", id } }),
  );
  assert.equal(delOut.total, 0);

  console.log("AIStudyPlugins smoke-test PASSED (4 manifests + 6 MCP tools verified).");
} finally {
  child.stdin.end();
  child.kill();
  rmSync(tmpRoot, { recursive: true, force: true });
}
