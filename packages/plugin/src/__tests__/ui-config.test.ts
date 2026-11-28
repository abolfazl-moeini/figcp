import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const templateDir = fileURLToPath(new URL("../", import.meta.url));
const uiTemplate = readFileSync(`${templateDir}ui.template.html`, "utf8");
const manifest = JSON.parse(readFileSync(`${templateDir}../manifest.json`, "utf8")) as {
  networkAccess?: { allowedDomains?: string[]; devAllowedDomains?: string[] };
};

describe("plugin UI bridge configuration", () => {
  it("connects the WebSocket to 127.0.0.1 (matching the leader bind address), not localhost", () => {
    // The leader binds 127.0.0.1 only (leader.ts host default). WHATWG Fetch leaves
    // localhost->::1 address selection implementation-defined, so the UI must dial
    // the same explicit IPv4 loopback the server listens on.
    assert.match(uiTemplate, /new WebSocket\("ws:\/\/127\.0\.0\.1:"/);
    assert.doesNotMatch(uiTemplate, /new WebSocket\("ws:\/\/localhost:/);
    assert.match(uiTemplate, /127\.0\.0\.1/);
  });

  it("manifest devAllowedDomains covers both 127.0.0.1 and localhost on the bridge port", () => {
    const domains = manifest.networkAccess?.devAllowedDomains ?? [];
    assert.ok(
      domains.some((d) => d.startsWith("ws://127.0.0.1:")),
      `devAllowedDomains must allow ws://127.0.0.1, got: ${JSON.stringify(domains)}`,
    );
    assert.ok(
      domains.some((d) => d.startsWith("ws://localhost:")),
      `devAllowedDomains must allow ws://localhost for older installs, got: ${JSON.stringify(domains)}`,
    );
    // Loopback-only security rule (AGENTS.md #7)
    for (const d of domains) {
      assert.match(d, /^(ws|http):\/\/(127\.0\.0\.1|localhost)(:\d+)?$/, `non-loopback domain: ${d}`);
    }
    assert.deepEqual(manifest.networkAccess?.allowedDomains, ["none"], "production domains must stay locked");
  });

  it("filters window.onmessage to parent-frame plugin messages only", () => {
    assert.match(uiTemplate, /event\.source\s*!==?\s*parent/);
  });
});
