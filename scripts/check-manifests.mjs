import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = file => JSON.parse(readFileSync(file, "utf8"));
const market = json(path.join(root, ".agents/plugins/marketplace.json"));
const expected = ["ai-finals-coach", "ai-flashcard-forge", "ai-math-visualizer", "ai-paper-reader"];
assert.deepEqual(market.plugins.map(entry => entry.name).sort(), expected);
assert.deepEqual(readdirSync(root).filter(name => name.startsWith("ai-")).sort(), expected);

for (const { name, source } of market.plugins) {
  assert.deepEqual(source, { source: "local", path: "./" + name });
  const dir = path.join(root, name);
  const plugin = json(path.join(dir, ".codex-plugin/plugin.json"));
  assert.equal(plugin.name, name);
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.equal(plugin.license, "MIT");
  for (const asset of [plugin.interface.logo, plugin.interface.composerIcon, plugin.skills + name + "/SKILL.md"]) {
    assert.ok(asset.startsWith("./") && !asset.includes(".."), name + ": expected a relative plugin asset");
    assert.ok(statSync(path.join(dir, asset)).isFile(), name + ": missing " + asset);
  }
  if (name !== "ai-finals-coach") continue;
  assert.equal(plugin.mcpServers, "./.mcp.json");
  const server = json(path.join(dir, plugin.mcpServers)).mcpServers["ai-study-tools"];
  assert.equal(server.command, "node");
  assert.equal(server.cwd, ".");
  assert.deepEqual(server.args, ["./runtime/ai-study-mcp.mjs"]);
  assert.ok(server.env_vars.includes("AI_STUDY_ROOT"));
  assert.ok(statSync(path.join(dir, server.args[0])).isFile());
}
console.log("Validated marketplace, 4 plugins, skill files, icons and MCP configuration.");
