import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const globals = globalThis as typeof globalThis & { figma?: unknown; __html__?: string };
const originalFigma = globals.figma;
const originalHtml = globals.__html__;

afterEach(() => {
  if (originalFigma === undefined) delete globals.figma;
  else globals.figma = originalFigma;
  if (originalHtml === undefined) delete globals.__html__;
  else globals.__html__ = originalHtml;
});

describe("plugin RPC routing", () => {
  it("forwards maxNodes to the design-context inspector", async () => {
    const root: any = {
      id: "root",
      name: "root",
      type: "FRAME",
      visible: true,
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
      children: Array.from({ length: 5 }, (_, i) => ({
        id: `child-${i}`,
        name: `child-${i}`,
        type: "RECTANGLE",
        visible: true,
      })),
    };
    const responses: any[] = [];
    const ui: any = {
      postMessage: (message: unknown) => responses.push(message),
    };
    globals.figma = {
      root: { name: "Routing Test" },
      currentPage: { name: "Page", selection: [], on: () => {}, off: () => {} },
      showUI: () => {},
      on: () => {},
      getNodeByIdAsync: async () => root,
      ui,
    };
    globals.__html__ = "";

    await import(`../code.ts?max-nodes-test=${Date.now()}-${Math.random()}`);
    assert.equal(typeof ui.onmessage, "function");
    await ui.onmessage({
      type: "rpc_request",
      id: "context-request",
      method: "get_design_context",
      params: { nodeId: "root", maxNodes: 3 },
      timeoutMs: 30_000,
    });

    const response = responses.find((entry) => entry.id === "context-request");
    assert.equal(response?.ok, true);
    assert.equal(response?.result.root.children.length, 2);
    assert.equal(response?.result.root.truncatedChildrenCount, 3);
    assert.equal(response?.result.truncated, true);
    assert.equal(response?.result.truncatedNodeCount, 3);
  });
});
