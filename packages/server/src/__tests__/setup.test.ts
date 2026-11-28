import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runDoctor } from "../cli/doctor.ts";
import { antigravityConfigDir, antigravityMcpConfigPath, mergeTomlServerEntry, runSetup } from "../cli/setup.ts";

describe("CLI --setup installer", () => {
  it("writes plugin files with baked token/port and merges MCP client configs (Cursor stdio + OpenCode V2) with preserved backups", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-setup-"));
    const fakeDist = mkdtempSync(join(tmpdir(), "figcp-dist-"));

    try {
      // Prepare fake plugin dist
      writeFileSync(join(fakeDist, "manifest.json"), JSON.stringify({ name: "figcp", port: "1994" }), "utf8");
      writeFileSync(join(fakeDist, "code.js"), "// compiled code", "utf8");
      writeFileSync(join(fakeDist, "ui.template.html"), "PORT=__FIGCP_PORT__;TOKEN=__FIGCP_TOKEN__", "utf8");

      // Prepare existing Cursor & OpenCode V1/V2 configs
      mkdirSync(join(fakeHome, ".cursor"), { recursive: true });
      const originalCursor = JSON.stringify({ mcpServers: { existing: { command: "echo" } } });
      writeFileSync(join(fakeHome, ".cursor", "mcp.json"), originalCursor, "utf8");

      mkdirSync(join(fakeHome, ".config", "opencode"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".config", "opencode", "opencode.json"),
        JSON.stringify({
          mcp: {
            figcp: { type: "local", command: ["old"] },
            servers: { other: { type: "local", command: ["echo"] } },
          },
        }),
        "utf8",
      );

      // Prepare Claude Code dir
      writeFileSync(join(fakeHome, ".claude.json"), JSON.stringify({ mcpServers: {} }), "utf8");

      // Prepare Codex CLI dir & config.toml
      mkdirSync(join(fakeHome, ".codex"), { recursive: true });
      writeFileSync(join(fakeHome, ".codex", "config.toml"), 'model = "gpt-5"\n', "utf8");

      // 1. Dry-run writes nothing
      const dry = runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist, dryRun: true });
      assert.equal(dry.dryRun, true);
      assert.equal(existsSync(join(fakeHome, ".figcp", "token")), false);

      // 2. Real setup writes plugin + merges configs + creates backups
      const res = runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist, port: 2026 });
      assert.equal(existsSync(res.tokenPath), true);
      assert.equal(existsSync(join(res.pluginDir, "code.js")), true);
      assert.equal(existsSync(join(res.pluginDir, "ui.html")), true);

      const uiMode = statSync(join(res.pluginDir, "ui.html")).mode & 0o777;
      assert.equal(uiMode, 0o600);

      const token = readFileSync(res.tokenPath, "utf8").trim();
      const uiHtml = readFileSync(join(res.pluginDir, "ui.html"), "utf8");
      assert.ok(uiHtml.includes("PORT=2026"));
      assert.ok(uiHtml.includes(`TOKEN=${token}`));

      assert.equal(existsSync(join(fakeHome, ".cursor", "mcp.json.figcp.bak")), true);
      const cursorCfg = JSON.parse(readFileSync(join(fakeHome, ".cursor", "mcp.json"), "utf8"));
      assert.ok(cursorCfg.mcpServers.existing);
      assert.equal(cursorCfg.mcpServers.figcp.type, "stdio");

      const claudeCfg = JSON.parse(readFileSync(join(fakeHome, ".claude.json"), "utf8"));
      assert.equal(claudeCfg.mcpServers.figcp.type, "stdio");

      assert.equal(existsSync(join(fakeHome, ".codex", "config.toml.figcp.bak")), true);
      const codexToml = readFileSync(join(fakeHome, ".codex", "config.toml"), "utf8");
      assert.ok(codexToml.includes('[mcp_servers.figcp]'));
      assert.ok(codexToml.includes('FIGCP_PORT = "2026"'));
      assert.ok(codexToml.includes('model = "gpt-5"'));

      const ocCfg = JSON.parse(readFileSync(join(fakeHome, ".config", "opencode", "opencode.json"), "utf8"));
      assert.ok(ocCfg.mcp.servers.other);
      assert.equal(ocCfg.mcp.servers.figcp.type, "local");
      assert.equal("figcp" in ocCfg.mcp, false);

      // 3. Re-running setup preserves original .figcp.bak and cleanly replaces TOML sections without orphaned keys
      runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist, port: 2027 });
      assert.equal(readFileSync(join(fakeHome, ".cursor", "mcp.json.figcp.bak"), "utf8"), originalCursor);
      const codexTomlAfter = readFileSync(join(fakeHome, ".codex", "config.toml"), "utf8");
      assert.equal(codexTomlAfter.match(/\[mcp_servers\.figcp\]/g)?.length, 1);
      assert.equal(codexTomlAfter.match(/\[mcp_servers\.figcp\.env\]/g)?.length, 1);
      assert.equal(codexTomlAfter.match(/^command\s*=/gm)?.length, 1);
      assert.equal(codexTomlAfter.match(/^args\s*=/gm)?.length, 1);
      assert.equal(codexTomlAfter.match(/^FIGCP_HOME\s*=/gm)?.length, 1);
      assert.equal(codexTomlAfter.match(/^FIGCP_PORT\s*=/gm)?.length, 1);
      assert.equal(codexTomlAfter.includes('FIGCP_PORT = "2026"'), false);
      assert.ok(codexTomlAfter.includes('FIGCP_PORT = "2027"'));
      assert.ok(codexTomlAfter.includes('model = "gpt-5"'));
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeDist, { recursive: true, force: true });
    }
  });

  it("throws when plugin artifacts are missing and skips null/non-object client configs", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-setup-err-"));
    const emptyDist = mkdtempSync(join(tmpdir(), "figcp-dist-empty-"));
    const validDist = mkdtempSync(join(tmpdir(), "figcp-dist-ok-"));

    try {
      assert.throws(
        () => runSetup({ homeDir: fakeHome, pluginDistDir: emptyDist }),
        /Missing built plugin artifact/,
      );

      writeFileSync(join(validDist, "manifest.json"), "{}", "utf8");
      writeFileSync(join(validDist, "code.js"), "", "utf8");
      writeFileSync(join(validDist, "ui.template.html"), "", "utf8");

      mkdirSync(join(fakeHome, ".cursor"), { recursive: true });
      writeFileSync(join(fakeHome, ".cursor", "mcp.json"), "null", "utf8");

      const res = runSetup({ homeDir: fakeHome, pluginDistDir: validDist });
      assert.ok(res.skippedClients.includes("Cursor"));
      assert.equal(readFileSync(join(fakeHome, ".cursor", "mcp.json"), "utf8"), "null");
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(emptyDist, { recursive: true, force: true });
      rmSync(validDist, { recursive: true, force: true });
    }
  });

  it("diagnoses environment health via runDoctor", async () => {
    const report = await runDoctor();
    assert.ok(Array.isArray(report.checks));
    assert.ok(report.checks.some((c) => c.name === "Node.js Runtime" && c.ok));
    assert.ok(report.checks.some((c) => c.name === "Bridge Health"));
  });

  it("replaces middle TOML sections cleanly without leaving orphaned keys", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "figcp-toml-"));
    try {
      const tomlPath = join(tempDir, "config.toml");
      writeFileSync(
        tomlPath,
        [
          '[projects."/tmp/demo"]',
          'trust_level = "trusted"',
          "",
          "[mcp_servers.figcp]",
          'command = "old-node"',
          'args = ["old.js"]',
          "",
          "[mcp_servers.figcp.env]",
          'FIGCP_PORT = "1111"',
          "",
          "[tui]",
          "enabled = true",
          "",
        ].join("\n"),
        "utf8",
      );

      const status = mergeTomlServerEntry(
        tomlPath,
        "figcp",
        "new-node",
        ["new.js"],
        { FIGCP_HOME: "/tmp/.figcp", FIGCP_PORT: "1994" },
        false,
      );
      assert.equal(status, "updated");

      const updated = readFileSync(tomlPath, "utf8");
      assert.equal(updated.includes("old-node"), false);
      assert.equal(updated.includes("1111"), false);
      assert.equal(updated.match(/\[mcp_servers\.figcp\]/g)?.length, 1);
      assert.equal(updated.match(/\[mcp_servers\.figcp\.env\]/g)?.length, 1);
      assert.ok(updated.includes('[projects."/tmp/demo"]\ntrust_level = "trusted"'));
      assert.ok(updated.includes("[tui]\nenabled = true"));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("registers figcp in ~/.gemini/config/mcp_config.json (Antigravity 2.x global config path)", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-setup-antigravity-"));
    const fakeDist = mkdtempSync(join(tmpdir(), "figcp-dist-antigravity-"));

    try {
      writeFileSync(join(fakeDist, "manifest.json"), "{}", "utf8");
      writeFileSync(join(fakeDist, "code.js"), "", "utf8");
      writeFileSync(join(fakeDist, "ui.template.html"), "", "utf8");

      // Antigravity 2.x customization root with an existing global MCP config
      mkdirSync(join(fakeHome, ".gemini", "config"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".gemini", "config", "mcp_config.json"),
        JSON.stringify({ mcpServers: { existing: { command: "echo" } } }),
        "utf8",
      );

      runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist });

      const cfg = JSON.parse(readFileSync(join(fakeHome, ".gemini", "config", "mcp_config.json"), "utf8"));
      assert.ok(cfg.mcpServers.existing);
      assert.equal(cfg.mcpServers.figcp.type, "stdio");
      // The legacy ~/.gemini/antigravity location must NOT be created on 2.x installs
      assert.equal(existsSync(join(fakeHome, ".gemini", "antigravity", "mcp_config.json")), false);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeDist, { recursive: true, force: true });
    }
  });

  it("falls back to legacy ~/.gemini/antigravity/mcp_config.json on older installs without a config dir", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-setup-antigravity-legacy-"));
    const fakeDist = mkdtempSync(join(tmpdir(), "figcp-dist-antigravity-legacy-"));

    try {
      writeFileSync(join(fakeDist, "manifest.json"), "{}", "utf8");
      writeFileSync(join(fakeDist, "code.js"), "", "utf8");
      writeFileSync(join(fakeDist, "ui.template.html"), "", "utf8");

      // Old Antigravity install: only the legacy directory exists
      mkdirSync(join(fakeHome, ".gemini", "antigravity"), { recursive: true });

      runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist });

      const cfg = JSON.parse(readFileSync(join(fakeHome, ".gemini", "antigravity", "mcp_config.json"), "utf8"));
      assert.equal(cfg.mcpServers.figcp.type, "stdio");
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeDist, { recursive: true, force: true });
    }
  });

  it("installs the Antigravity skill into ~/.gemini/config/skills (2.x customization root)", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-setup-skill-"));
    const fakeDist = mkdtempSync(join(tmpdir(), "figcp-dist-skill-"));

    try {
      writeFileSync(join(fakeDist, "manifest.json"), "{}", "utf8");
      writeFileSync(join(fakeDist, "code.js"), "", "utf8");
      writeFileSync(join(fakeDist, "ui.template.html"), "", "utf8");

      mkdirSync(join(fakeHome, ".gemini", "config"), { recursive: true });
      mkdirSync(join(fakeHome, ".agents"), { recursive: true });

      const res = runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist, installSkill: true });

      assert.equal(
        existsSync(join(fakeHome, ".gemini", "config", "skills", "figcp", "SKILL.md")),
        true,
        "SKILL.md must land in ~/.gemini/config/skills (documented Antigravity 2.x skills root)",
      );
      assert.ok(res.installedSkills?.includes(join(fakeHome, ".gemini", "config", "skills", "figcp", "SKILL.md")));
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeDist, { recursive: true, force: true });
    }
  });

  it("doctor detects Antigravity configured in ~/.gemini/config/mcp_config.json", async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-doctor-antigravity-"));
    const fakeFigcpHome = join(fakeHome, ".figcp-home");

    try {
      mkdirSync(join(fakeFigcpHome, "plugin"), { recursive: true });
      writeFileSync(join(fakeFigcpHome, "token"), "a".repeat(32), { encoding: "utf8", mode: 0o600 });
      for (const f of ["manifest.json", "code.js", "ui.html"]) {
        writeFileSync(join(fakeFigcpHome, "plugin", f), "{}", "utf8");
      }

      mkdirSync(join(fakeHome, ".gemini", "config"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".gemini", "config", "mcp_config.json"),
        JSON.stringify({ mcpServers: { figcp: { type: "stdio", command: "node" } } }),
        "utf8",
      );

      const report = await runDoctor({ homeDir: fakeHome, figcpHome: fakeFigcpHome, port: 59731 });
      const clientsCheck = report.checks.find((c) => c.name === "MCP Client Integrations");
      assert.ok(clientsCheck?.ok);
      assert.ok(
        clientsCheck.message.includes("Antigravity"),
        `doctor must detect Antigravity via ~/.gemini/config/mcp_config.json, got: ${clientsCheck.message}`,
      );
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("resolves the Antigravity customization root: config dir wins, legacy dir fallback, config default", () => {
    const configDir = (home: string) => join(home, ".gemini", "config");
    const legacyDir = (home: string) => join(home, ".gemini", "antigravity");

    // 1. Antigravity 2.x install: config dir exists -> wins over legacy
    const modernHome = mkdtempSync(join(tmpdir(), "figcp-agy-modern-"));
    try {
      mkdirSync(configDir(modernHome), { recursive: true });
      mkdirSync(legacyDir(modernHome), { recursive: true });
      assert.equal(antigravityConfigDir(modernHome), configDir(modernHome));
      assert.equal(antigravityMcpConfigPath(modernHome), join(configDir(modernHome), "mcp_config.json"));
    } finally {
      rmSync(modernHome, { recursive: true, force: true });
    }

    // 2. Old install: only the legacy dir exists -> fallback
    const legacyHome = mkdtempSync(join(tmpdir(), "figcp-agy-legacy-"));
    try {
      mkdirSync(legacyDir(legacyHome), { recursive: true });
      assert.equal(antigravityConfigDir(legacyHome), legacyDir(legacyHome));
    } finally {
      rmSync(legacyHome, { recursive: true, force: true });
    }

    // 3. Fresh/no install: neither dir exists -> documented config default
    const emptyHome = mkdtempSync(join(tmpdir(), "figcp-agy-empty-"));
    try {
      assert.equal(antigravityConfigDir(emptyHome), configDir(emptyHome));
    } finally {
      rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  it("re-bakes the port into installed manifest devAllowedDomains without dropping loopback families", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-setup-manifest-"));
    const fakeDist = mkdtempSync(join(tmpdir(), "figcp-dist-manifest-"));

    try {
      writeFileSync(join(fakeDist, "manifest.json"), JSON.stringify({
        networkAccess: {
          allowedDomains: ["none"],
          devAllowedDomains: [
            "http://127.0.0.1:1994",
            "ws://127.0.0.1:1994",
            "http://localhost:1994",
            "ws://localhost:1994",
          ],
        },
      }), "utf8");
      writeFileSync(join(fakeDist, "code.js"), "", "utf8");
      writeFileSync(join(fakeDist, "ui.template.html"), "", "utf8");

      const res = runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist, port: 2026 });
      const installed = JSON.parse(readFileSync(join(res.pluginDir, "manifest.json"), "utf8")) as {
        networkAccess?: { allowedDomains?: string[]; devAllowedDomains?: string[] };
      };
      assert.deepEqual(installed.networkAccess?.devAllowedDomains, [
        "http://127.0.0.1:2026",
        "ws://127.0.0.1:2026",
        "http://localhost:2026",
        "ws://localhost:2026",
      ]);
      assert.deepEqual(installed.networkAccess?.allowedDomains, ["none"]);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeDist, { recursive: true, force: true });
    }
  });

  it("respects FIGCP_HOME over default userHome/.figcp in runSetup", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "figcp-home-"));
    const customFigcpHome = mkdtempSync(join(tmpdir(), "figcp-env-home-"));
    const fakeDist = mkdtempSync(join(tmpdir(), "figcp-dist-env-"));
    const prevEnv = process.env.FIGCP_HOME;
    process.env.FIGCP_HOME = customFigcpHome;
    try {
      writeFileSync(join(fakeDist, "manifest.json"), "{}", "utf8");
      writeFileSync(join(fakeDist, "code.js"), "", "utf8");
      writeFileSync(join(fakeDist, "ui.template.html"), "PORT=__FIGCP_PORT__;TOKEN=__FIGCP_TOKEN__", "utf8");
      mkdirSync(join(fakeHome, ".cursor"), { recursive: true });

      const res = runSetup({ homeDir: fakeHome, pluginDistDir: fakeDist });
      assert.equal(res.tokenPath, join(customFigcpHome, "token"));
      assert.equal(existsSync(join(fakeHome, ".figcp", "token")), false);
      const cursor = JSON.parse(readFileSync(join(fakeHome, ".cursor", "mcp.json"), "utf8"));
      assert.equal(cursor.mcpServers.figcp.env.FIGCP_HOME, customFigcpHome);
    } finally {
      if (prevEnv === undefined) delete process.env.FIGCP_HOME;
      else process.env.FIGCP_HOME = prevEnv;
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(customFigcpHome, { recursive: true, force: true });
      rmSync(fakeDist, { recursive: true, force: true });
    }
  });
});
