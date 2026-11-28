import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { registerUiLevelMcpClients } from "../cli/ui-level-addon.ts";

describe("ui-level addon MCP registration", () => {
  it("registers ui-level in ~/.gemini/config/mcp_config.json (Antigravity 2.x global config path)", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-uilevel-antigravity-"));
    try {
      mkdirSync(join(fakeHome, ".gemini", "config"), { recursive: true });

      const res = registerUiLevelMcpClients({ homeDir: fakeHome });

      const cfg = JSON.parse(readFileSync(join(fakeHome, ".gemini", "config", "mcp_config.json"), "utf8"));
      assert.equal(cfg.mcpServers["ui-level"].type, "stdio");
      assert.equal(cfg.mcpServers["ui-level"].args[0], "-y");
      assert.ok(res.updatedClients.some((c) => c.startsWith("Antigravity")));
      // The legacy ~/.gemini/antigravity location must NOT be created on 2.x installs
      assert.equal(existsSync(join(fakeHome, ".gemini", "antigravity", "mcp_config.json")), false);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("falls back to legacy ~/.gemini/antigravity/mcp_config.json on older installs without a config dir", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-uilevel-antigravity-legacy-"));
    try {
      mkdirSync(join(fakeHome, ".gemini", "antigravity"), { recursive: true });

      const res = registerUiLevelMcpClients({ homeDir: fakeHome });

      const cfg = JSON.parse(readFileSync(join(fakeHome, ".gemini", "antigravity", "mcp_config.json"), "utf8"));
      assert.equal(cfg.mcpServers["ui-level"].type, "stdio");
      assert.ok(res.updatedClients.some((c) => c.startsWith("Antigravity")));
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("skips Antigravity when no .gemini directory exists", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-uilevel-nogemini-"));
    try {
      const res = registerUiLevelMcpClients({ homeDir: fakeHome });

      assert.equal(existsSync(join(fakeHome, ".gemini")), false);
      assert.ok(res.skippedClients.includes("Antigravity"));
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
