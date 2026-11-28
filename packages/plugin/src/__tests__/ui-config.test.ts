import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, it } from "node:test";

const templateDir = fileURLToPath(new URL("../", import.meta.url));
const uiTemplate = readFileSync(`${templateDir}ui.template.html`, "utf8");
const manifest = JSON.parse(readFileSync(`${templateDir}../manifest.json`, "utf8")) as {
  networkAccess?: { allowedDomains?: string[]; devAllowedDomains?: string[] };
};

describe("plugin UI bridge configuration", () => {
  it("connects the WebSocket to localhost (required by Figma devAllowedDomains)", () => {
    assert.match(uiTemplate, /new WebSocket\("ws:\/\/localhost:"/);
    assert.doesNotMatch(uiTemplate, /new WebSocket\("ws:\/\/127\.0\.0\.1:/);
  });

  it("manifest devAllowedDomains uses localhost only (Figma rejects 127.0.0.1 in devAllowedDomains)", () => {
    const domains = manifest.networkAccess?.devAllowedDomains ?? [];
    assert.ok(
      domains.some((d) => d.startsWith("ws://localhost:")),
      `devAllowedDomains must allow ws://localhost, got: ${JSON.stringify(domains)}`,
    );
    for (const d of domains) {
      assert.match(d, /^(ws|http):\/\/localhost(:\d+)?$/, `invalid devAllowedDomain: ${d}`);
    }
    assert.deepEqual(manifest.networkAccess?.allowedDomains, ["none"], "production domains must stay locked");
  });

  it("filters window.onmessage to parent/top/synthetic Figma plugin messages", () => {
    assert.match(uiTemplate, /event\.source !== parent && event\.source !== window\.top/);
  });

  it("returns a bounded RPC error instead of sending oversized plugin payloads", () => {
    const script = uiTemplate
      .match(/<script>([\s\S]*?)<\/script>/)?.[1]
      ?.replaceAll("__FIGCP_TOKEN__", "test-token")
      .replaceAll("__FIGCP_PORT__", "1994");
    assert.ok(script);
    const sent: string[] = [];
    let socket: MockWebSocket | undefined;
    class MockWebSocket {
      static readonly OPEN = 1;
      static readonly CONNECTING = 0;
      readyState = MockWebSocket.CONNECTING;
      constructor(_url: string) { socket = this; }
      send(data: string) { sent.push(data); }
      close() { this.readyState = 3; }
    }
    const parent = { postMessage: () => {} };
    const context = createContext({
      document: { getElementById: () => ({ className: "", textContent: "", onclick: null }) },
      parent,
      WebSocket: MockWebSocket,
      setTimeout,
      clearTimeout,
      Map,
      Blob,
      console,
    });
    context.window = context;
    runInContext(script, context);
    socket!.readyState = MockWebSocket.OPEN;

    context.window.onmessage({
      source: parent,
      data: { pluginMessage: { type: "rpc_response", id: "small", ok: true, result: { value: 1 }, logs: [] } },
    });
    assert.equal(JSON.parse(sent[0]!).id, "small");

    context.window.onmessage({
      source: parent,
      data: {
        pluginMessage: {
          type: "rpc_response",
          id: "huge",
          ok: true,
          result: "x".repeat(15 * 1024 * 1024 + 1),
          logs: [],
        },
      },
    });
    const response = JSON.parse(sent[1]!);
    assert.equal(response.id, "huge");
    assert.equal(response.ok, false);
    assert.equal(response.error.name, "PayloadTooLargeError");
    assert.ok(sent[1]!.length < 10_000);
  });
});
