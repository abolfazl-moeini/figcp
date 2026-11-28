import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { safeSerialize, SerialPluginExecutor } from "../executor.ts";

describe("SerialPluginExecutor", () => {
  it("commits only when a script mutates, including a cooperative timeout", async () => {
    let checkpoints = 0;
    const figma = {
      currentPage: { name: "Page 1" },
      set name(_value: string) {},
      commitUndo: () => { checkpoints++; },
      clone: () => ({ id: "clone" }),
    };
    const executor = new SerialPluginExecutor();

    const read = await executor.execute(`return figma.currentPage.name;`, figma, {});
    assert.equal(read.ok, true);
    assert.equal(checkpoints, 0);

    const partialTimeout = await executor.execute(
      `figma.name = "changed"; await new Promise(() => {});`,
      figma,
      {},
      { timeoutMs: 20 },
    );
    assert.equal(partialTimeout.ok, false);
    assert.equal(checkpoints, 1);

    const cloneThenThrow = await executor.execute(
      `figma.clone(); throw new Error("failed after clone");`, figma, {},
    );
    assert.equal(cloneThenThrow.ok, false);
    assert.equal(checkpoints, 2);
  });
  it("preserves repeated references while marking actual cycles", () => {
    const shared = { value: 1 };
    assert.deepEqual(safeSerialize({ first: shared, second: shared }), {
      first: { value: 1 }, second: { value: 1 },
    });
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    assert.deepEqual(safeSerialize(cycle), { self: "[Circular]" });
  });
  it("executes async code, captures logs, and commits undo on success", async () => {
    let undoCommitted = 0;
    const mockFigma = {
      commitUndo: () => {
        undoCommitted++;
      },
    };
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `console.log("hello", 123);
       console.warn("careful");
       console.error("minor");
       return await Promise.resolve({ answer: 42 });`,
      mockFigma,
      {},
    );

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.deepEqual(res.result, { answer: 42 });
      assert.equal(res.logs.length, 3);
      assert.equal(res.logs[0]?.level, "log");
      assert.equal(res.logs[1]?.level, "warn");
      assert.equal(res.logs[2]?.level, "error");
    }
    assert.equal(undoCommitted, 0);
  });

  it("captures thrown errors + stack trace and skips commitUndo", async () => {
    let undoCommitted = 0;
    const mockFigma = {
      commitUndo: () => {
        undoCommitted++;
      },
    };
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(`console.log("before"); throw new Error("boom");`, mockFigma, {});

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.error.message, "boom");
      assert.ok(typeof res.error.stack === "string" && res.error.stack.includes("boom"));
      assert.equal(res.logs.length, 1);
    }
    assert.equal(undoCommitted, 0);
  });

  it("serializes concurrent executions without cross-contaminating logs", async () => {
    const executor = new SerialPluginExecutor();
    const p1 = executor.execute(
      `console.log("first-start");
       await new Promise(r => setTimeout(r, 40));
       console.log("first-end");
       return 1;`,
      {},
      {},
    );
    const p2 = executor.execute(`console.log("second"); return 2;`, {}, {});

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.deepEqual(
      r1.logs.map((l) => l.args[0]),
      ["first-start", "first-end"],
    );
    assert.deepEqual(
      r2.logs.map((l) => l.args[0]),
      ["second"],
    );
  });

  it("safely collapses circular Figma-like SceneNodes", async () => {
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `const parent = { id: "0:1", name: "Page 1", type: "PAGE", parent: null };
       const child = { id: "1:2", name: "Button", type: "FRAME", parent };
       parent.children = [child];
       return child;`,
      {},
      {},
    );

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.deepEqual(res.result, { id: "1:2", name: "Button", type: "FRAME" });
    }
  });

  it("enforces timeoutMs and keeps queue usable afterwards", async () => {
    const executor = new SerialPluginExecutor();
    const hung = await executor.execute(`await new Promise(() => {});`, {}, {}, { timeoutMs: 60 });
    assert.equal(hung.ok, false);
    if (!hung.ok) {
      assert.match(hung.error.message, /timed out after 60ms/);
    }

    const followUp = await executor.execute(`return "recovered";`, {}, {});
    assert.equal(followUp.ok, true);
    if (followUp.ok) {
      assert.equal(followUp.result, "recovered");
    }
  });

  it("serializes undefined, function, and symbol console args as strings", async () => {
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `console.log(undefined, () => {}, Symbol("tok")); return true;`,
      {},
      {},
    );
    assert.equal(res.ok, true);
    assert.deepEqual(res.logs[0]?.args, ["undefined", "[Function: anonymous]", "Symbol(tok)"]);
  });

  it("blocks post-timeout figma mutations and log contamination from timed-out async code", async () => {
    let createdAfterTimeout = 0;
    let undoCommitted = 0;
    const mockFigma = {
      createFrame: () => {
        createdAfterTimeout++;
        return { id: "9:9", type: "FRAME" };
      },
      commitUndo: () => {
        undoCommitted++;
      },
    };
    const executor = new SerialPluginExecutor();
    const timedOut = await executor.execute(
      `await new Promise(r => setTimeout(r, 80));
       console.log("late-log");
       figma.createFrame();`,
      mockFigma,
      {},
      { timeoutMs: 25 },
    );
    assert.equal(timedOut.ok, false);

    const next = await executor.execute(
      `await new Promise(r => setTimeout(r, 90));
       console.log("clean-log");
       return "ok";`,
      mockFigma,
      {},
    );
    assert.equal(next.ok, true);
    assert.equal(createdAfterTimeout, 0);
    assert.equal(undoCommitted, 0);
    assert.deepEqual(
      next.logs.map((l) => l.args[0]),
      ["clean-log"],
    );
  });

  it("commits undo on mutate-then-throw so partial mutations remain revertible", async () => {
    let undoCommitted = 0;
    const mockFigma = {
      createFrame: () => ({ id: "1:1", type: "FRAME" }),
      commitUndo: () => {
        undoCommitted++;
      },
    };
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `figma.createFrame(); throw new Error("halfway failure");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.equal(undoCommitted, 1);
  });

  it("serializes runTask alongside execute calls", async () => {
    const order: string[] = [];
    const executor = new SerialPluginExecutor();
    const p1 = executor.execute(
      `await new Promise(r => setTimeout(r, 30)); return "exec";`,
      {},
      {},
    ).then((r) => {
      order.push("execute");
      return r;
    });
    const p2 = executor.runTask(() => {
      order.push("task");
      return "inspected";
    });
    const [, tRes] = await Promise.all([p1, p2]);
    assert.equal(tRes, "inspected");
    assert.deepEqual(order, ["execute", "task"]);
  });

  it("unwraps proxy instances passed into native methods or property setters", async () => {
    const rawChild = { id: "2:1", type: "TEXT", name: "Text" };
    let receivedChild: unknown;
    let receivedSelection: unknown;
    const rawFrame = {
      id: "1:1",
      type: "FRAME",
      name: "Frame",
      appendChild: (node: unknown) => {
        receivedChild = node;
      },
    };
    const mockFigma = {
      currentPage: {
        set selection(val: unknown) {
          receivedSelection = val;
        },
      },
      createFrame: () => rawFrame,
      createText: () => rawChild,
      commitUndo: () => {},
    };
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `const f = figma.createFrame();
       const t = figma.createText();
       f.appendChild(t);
       figma.currentPage.selection = [t];
       return true;`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    assert.equal(receivedChild, rawChild);
    assert.ok(Array.isArray(receivedSelection));
    assert.equal((receivedSelection as unknown[])[0], rawChild);
  });

  it("binds helpers dynamically via factory and enforces abort and mutate-then-throw commitUndo", async () => {
    let undoCommitted = 0;
    const rawFrame = { id: "1:1", type: "FRAME" };
    const mockFigma = {
      createFrame: () => rawFrame,
      commitUndo: () => {
        undoCommitted++;
      },
    };
    const helpersFactory = (guardedFigma: any) => ({
      buildFrame: () => {
        guardedFigma.createFrame();
      },
    });
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `helpers.buildFrame(); throw new Error("helper fail");`,
      mockFigma,
      helpersFactory,
    );
    assert.equal(res.ok, false);
    assert.equal(undoCommitted, 1);
  });

  it("rolls back newly created nodes and styles in reverse order on failure", async () => {
    const removed: string[] = [];
    const mockFigma = {
      createFrame: () => ({ remove: () => removed.push("frame") }),
      createText: () => ({ remove: () => removed.push("text") }),
      createPaintStyle: () => ({ remove: () => removed.push("style") }),
      commitUndo: () => assert.fail("rollback should not checkpoint"),
    };
    const res = await new SerialPluginExecutor().execute(
      `figma.createFrame(); figma.createText(); figma.createPaintStyle(); throw new Error("rollback");`, mockFigma, {});
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["style", "text", "frame"]);
    if (!res.ok) assert.deepEqual((res.error as any).rolledBack, { attempted: 3, removed: 3 });
  });

  it("rolls back on timeout, supports opting out, protects queried nodes, and aliases helpers as figcp", async () => {
    const removed: string[] = [];
    let commits = 0;
    const existing = { remove: () => removed.push("existing") };
    const mockFigma = {
      createFrame: () => ({ remove: () => removed.push("created") }),
      getNodeById: () => existing,
      commitUndo: () => { commits++; },
    };
    const executor = new SerialPluginExecutor();
    const timeout = await executor.execute(`figma.createFrame(); await new Promise(() => {});`, mockFigma, {}, { timeoutMs: 10 });
    assert.equal(timeout.ok, false);
    assert.deepEqual(removed, ["created"]);
    const optOut = await executor.execute(`figma.createFrame(); throw Error("keep");`, mockFigma, {}, { rollbackOnError: false });
    assert.equal(optOut.ok, false);
    assert.equal(commits, 1);
    const existingFailure = await executor.execute(`figma.getNodeById("x"); throw Error("existing");`, mockFigma, {});
    assert.equal(existingFailure.ok, false);
    assert.deepEqual(removed, ["created"]);
    const helpers = { hexToRgb: (x: string) => x };
    const alias = await executor.execute(`return figcp.hexToRgb("#fff");`, {}, helpers);
    assert.equal(alias.ok && alias.result, "#fff");
  });

  it("rolls back non-configurable native creation methods (QuickJS parity)", async () => {
    const removed: string[] = [];
    const mockFigma: Record<string, unknown> = {
      commitUndo: () => assert.fail("rollback should not checkpoint"),
    };
    Object.defineProperty(mockFigma, "createFrame", {
      value: () => ({ remove: () => removed.push("frame") }),
      writable: false,
      configurable: false,
    });
    Object.defineProperty(mockFigma, "createText", {
      value: () => ({ remove: () => removed.push("text") }),
      writable: false,
      configurable: false,
    });
    const res = await new SerialPluginExecutor().execute(
      `figma.createFrame(); figma.createText(); throw new Error("quickjs-rb");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["text", "frame"]);
    if (!res.ok) assert.deepEqual((res.error as any).rolledBack, { attempted: 2, removed: 2 });
  });

  it("guards raw nodes returned by non-configurable native creation methods", async () => {
    let commits = 0;
    const mockFigma: Record<string, unknown> = {
      commitUndo: () => { commits++; },
    };
    Object.defineProperty(mockFigma, "createFrame", {
      value: () => ({ id: "1:1", type: "FRAME", name: "before" }),
      writable: false,
      configurable: false,
    });
    const res = await new SerialPluginExecutor().execute(
      `const frame = figma.createFrame(); frame.name = "after"; return frame.name;`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.result, "after");
    assert.equal(commits, 1);
  });

  it("guards and rolls back nested non-configurable native creation methods", async () => {
    const removed: string[] = [];
    const variables: Record<string, unknown> = {};
    Object.defineProperty(variables, "createVariable", {
      value: () => ({ id: "Variable/1:1", name: "before", remove: () => removed.push("variable") }),
      writable: false,
      configurable: false,
    });
    const mockFigma: Record<string, unknown> = { variables };
    Object.defineProperty(mockFigma, "variables", {
      value: variables,
      writable: false,
      configurable: false,
    });
    const executor = new SerialPluginExecutor();
    const res = await executor.execute(
      `figma.variables.createVariable(); throw new Error("nested rollback");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["variable"]);
    if (!res.ok) assert.deepEqual((res.error as any).rolledBack, { attempted: 1, removed: 1 });
  });

  it("checkpoints existing mutations that remain after created resources are rolled back", async () => {
    const removed: string[] = [];
    let commits = 0;
    const existing = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: () => existing,
      createFrame: () => ({ remove: () => removed.push("created") }),
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1"); node.name = "after"; figma.createFrame(); throw new Error("partial");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.equal(existing.name, "after");
    assert.deepEqual(removed, ["created"]);
    assert.equal(commits, 1);
  });

  it("restores existing nodes before removing created containers", async () => {
    const removed: string[] = [];
    let commits = 0;
    const existingParent: any = {
      children: [] as any[],
      insertChild(index: number, child: any) {
        if (child.parent && child.parent !== this && Array.isArray(child.parent.children)) {
          const parentIndex = child.parent.children.indexOf(child);
          if (parentIndex >= 0) child.parent.children.splice(parentIndex, 1);
        }
        const currentIndex = this.children.indexOf(child);
        if (currentIndex >= 0) this.children.splice(currentIndex, 1);
        this.children.splice(index, 0, child);
        child.parent = this;
      },
    };
    const existing: any = { id: "1:1", type: "FRAME", name: "existing", parent: existingParent };
    existingParent.children.push(existing);
    const created: any = {
      id: "1:2",
      type: "FRAME",
      children: [] as any[],
      appendChild(child: any) {
        if (child.parent && Array.isArray(child.parent.children)) {
          const oldIndex = child.parent.children.indexOf(child);
          if (oldIndex >= 0) child.parent.children.splice(oldIndex, 1);
        }
        child.parent = this;
        this.children.push(child);
      },
      remove() {
        removed.push("created");
        for (const child of this.children) child.removed = true;
        this.children = [];
        this.removed = true;
      },
    };
    const mockFigma = {
      getNodeById: () => existing,
      createFrame: () => created,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const frame = figma.createFrame();
       frame.appendChild(node);
       throw new Error("reparent rollback");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["created"]);
    assert.equal(existing.parent, existingParent);
    assert.deepEqual(existingParent.children, [existing]);
    assert.equal(existing.removed, undefined);
    assert.equal(commits, 1);
    if (!res.ok) assert.deepEqual((res.error as any).rolledBack, { attempted: 1, removed: 1 });
  });

  it("restores an existing node when a reparent mutates before throwing", async () => {
    const removed: string[] = [];
    const originalParent: any = {
      children: [] as any[],
      insertChild(index: number, child: any) {
        if (child.parent && Array.isArray(child.parent.children)) {
          child.parent.children.splice(child.parent.children.indexOf(child), 1);
        }
        child.parent = this;
        this.children.splice(index, 0, child);
      },
    };
    const existing: any = { id: "1:1", type: "FRAME", parent: originalParent };
    originalParent.children.push(existing);
    const created: any = {
      id: "1:2",
      type: "FRAME",
      children: [] as any[],
      appendChild(child: any) {
        if (child.parent && Array.isArray(child.parent.children)) {
          child.parent.children.splice(child.parent.children.indexOf(child), 1);
        }
        child.parent = this;
        this.children.push(child);
        throw new Error("append failed after reparent");
      },
      remove() {
        removed.push("created");
        for (const child of this.children) child.removed = true;
        this.children = [];
        this.removed = true;
      },
    };
    const mockFigma = {
      getNodeById: () => existing,
      createFrame: () => created,
      commitUndo: () => {},
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const frame = figma.createFrame();
       frame.appendChild(node);`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["created"]);
    assert.equal(existing.parent, originalParent);
    assert.deepEqual(originalParent.children, [existing]);
    assert.equal(existing.removed, undefined);
  });

  it("restores nested reparents in reverse order before rollback", async () => {
    const removed: string[] = [];
    const existingParent: any = {
      children: [] as any[],
      insertChild(index: number, child: any) {
        if (child.parent && child.parent !== this && Array.isArray(child.parent.children)) {
          const parentIndex = child.parent.children.indexOf(child);
          if (parentIndex >= 0) child.parent.children.splice(parentIndex, 1);
        }
        const currentIndex = this.children.indexOf(child);
        if (currentIndex >= 0) this.children.splice(currentIndex, 1);
        this.children.splice(index, 0, child);
        child.parent = this;
      },
    };
    const existing: any = { id: "1:1", type: "FRAME", parent: existingParent };
    existingParent.children.push(existing);
    const makeFrame = (id: string): any => ({
      id,
      type: "FRAME",
      children: [] as any[],
      appendChild(child: any) {
        if (child.parent && Array.isArray(child.parent.children)) {
          const oldIndex = child.parent.children.indexOf(child);
          if (oldIndex >= 0) child.parent.children.splice(oldIndex, 1);
        }
        child.parent = this;
        this.children.push(child);
      },
      remove() {
        removed.push(id);
        for (const child of this.children) child.removed = true;
        this.children = [];
        this.removed = true;
      },
    });
    const first = makeFrame("1:2");
    const second = makeFrame("1:3");
    let createdCount = 0;
    const mockFigma = {
      getNodeById: () => existing,
      createFrame: () => (++createdCount === 1 ? first : second),
      commitUndo: () => {},
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const first = figma.createFrame();
       first.appendChild(node);
       const second = figma.createFrame();
       second.appendChild(node);
       throw new Error("nested reparent rollback");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["1:3", "1:2"]);
    assert.equal(existing.parent, existingParent);
    assert.deepEqual(existingParent.children, [existing]);
    assert.equal(existing.removed, undefined);
  });

  it("unwraps repeated shared references throughout native arguments", async () => {
    const rawNode = { id: "1:1", type: "FRAME", name: "shared" };
    let received: any;
    const mockFigma = {
      getNodeById: () => rawNode,
      consume: (value: unknown) => { received = value; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const shared = { node: figma.getNodeById("1:1") };
       figma.consume({ first: shared, second: shared });`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    assert.equal(received.first, received.second);
    assert.equal(received.first.node, rawNode);
    assert.equal(received.second.node, rawNode);
  });

  it("guards native objects and creation methods exposed through property descriptors", async () => {
    const removed: string[] = [];
    let commits = 0;
    const page = { selection: [] as unknown[] };
    const mockFigma: Record<string, unknown> = {
      commitUndo: () => { commits++; },
    };
    Object.defineProperty(mockFigma, "currentPage", {
      value: page,
      writable: false,
      configurable: false,
    });
    Object.defineProperty(mockFigma, "createFrame", {
      value: () => ({ remove: () => removed.push("created") }),
      writable: false,
      configurable: false,
    });
    const res = await new SerialPluginExecutor().execute(
      `const page = Object.getOwnPropertyDescriptor(figma, "currentPage").value;
       page.selection = [{ id: "1:1" }];
       Object.getOwnPropertyDescriptor(figma, "createFrame").value();
       throw new Error("descriptor rollback");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(removed, ["created"]);
    assert.equal(commits, 1);
  });

  it("guards array elements exposed through property descriptors", async () => {
    let commits = 0;
    const child = { id: "1:2", type: "TEXT", name: "before" };
    const node = { id: "1:1", type: "FRAME", children: [child] };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const descriptor = Object.getOwnPropertyDescriptor(node.children, 0);
       descriptor.value.name = "after";`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    assert.equal(child.name, "after");
    assert.equal(commits, 1);
  });

  it("guards Object.defineProperty mutations on native node facades", async () => {
    let commits = 0;
    const node = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.defineProperty(node, "name", { value: "after", writable: true, enumerable: true, configurable: true });
       return node.name;`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.result, "after");
    assert.equal(node.name, "after");
    assert.equal(commits, 1);
  });

  it("guards array iteration callbacks and preserves proxy identity", async () => {
    let commits = 0;
    const child = { id: "1:2", type: "TEXT", name: "before" };
    const node = { id: "1:1", type: "FRAME", children: [child] };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       node.children.forEach((child) => { child.name = "after"; });
       return [node.children[0].name, node.children.map((child) => child)[0] === node.children[0]];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, ["after", true]);
    assert.equal(child.name, "after");
    assert.equal(commits, 1);
  });

  it("supports Object.freeze on native node facades without proxy invariant errors", async () => {
    let commits = 0;
    const node = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.freeze(node);
       return [node.name, Object.isFrozen(node)];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, ["before", true]);
    assert.equal(Object.isFrozen(node), true);
    assert.equal(commits, 1);
  });

  it("preserves guarded function identity on frozen native facades", async () => {
    let commits = 0;
    const rename = () => "renamed";
    const node = { id: "1:1", type: "FRAME", name: "before", rename };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.freeze(node);
       const descriptor = Object.getOwnPropertyDescriptor(node, "rename");
       return [
         node.rename === node.rename,
         descriptor.value === node.rename,
         node.rename()
       ];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, [true, true, "renamed"]);
    assert.equal(Object.isFrozen(node), true);
    assert.equal(commits, 1);
  });

  it("preserves guarded function identity in frozen arrays", async () => {
    let commits = 0;
    const callback = () => "called";
    const node = { id: "1:1", type: "FRAME", callbacks: [callback] };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const callbacks = Object.freeze(node.callbacks);
       const descriptor = Object.getOwnPropertyDescriptor(callbacks, 0);
       return [
         callbacks[0] === callbacks[0],
         descriptor.value === callbacks[0],
         callbacks[0]()
       ];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, [true, true, "called"]);
    assert.equal(Object.isFrozen(node.callbacks), true);
    assert.equal(commits, 1);
  });

  it("preserves proxies for array callback and identity-search arguments", async () => {
    let commits = 0;
    const first = { id: "1:2", type: "TEXT", name: "first" };
    const second = { id: "1:3", type: "TEXT", name: "second" };
    const node = { id: "1:1", type: "FRAME", children: [first, second] };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const children = figma.getNodeById("1:1").children;
       const reduced = children.reduce((acc, _child, index) => {
         if (index === 0) acc.name = "reduced";
         return acc;
       }, children[0]);
       children.forEach(function () { this.name = "this-arg"; }, children[1]);
       return [
         children.includes(children[0]),
         children.indexOf(children[1]),
         children.lastIndexOf(children[0]),
         reduced.name,
         children[1].name
       ];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, [true, 1, 0, "reduced", "this-arg"]);
    assert.equal(first.name, "reduced");
    assert.equal(second.name, "this-arg");
    assert.equal(commits, 1);
  });

  it("deeply unwraps proxy-backed arrays before native property assignment", async () => {
    let commits = 0;
    let received: unknown;
    const child = { id: "1:2", type: "TEXT", name: "child" };
    const page = {
      get selection() { return []; },
      set selection(value: unknown) { received = value; },
    };
    const node = { id: "1:1", type: "FRAME", children: [child] };
    const mockFigma = {
      currentPage: page,
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `figma.currentPage.selection = figma.getNodeById("1:1").children.map((child) => child);`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    assert.ok(Array.isArray(received));
    assert.equal((received as unknown[])[0], child);
    assert.equal(commits, 1);
  });

  it("returns plain serializable arrays instead of live guarded proxies", async () => {
    const child: { id: string; type: string; name: string; parent: unknown } = {
      id: "1:2", type: "TEXT", name: "child", parent: null,
    };
    const node = { id: "1:1", type: "FRAME", children: [child] };
    child.parent = node;
    const mockFigma = { getNodeById: () => node };
    const res = await new SerialPluginExecutor().execute(
      `return figma.getNodeById("1:1").children;`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.doesNotThrow(() => JSON.stringify(res.result));
      assert.deepEqual(res.result, [{ id: "1:2", name: "child", type: "TEXT" }]);
    }
  });

  it("mirrors normalized attributes for partial property descriptors", async () => {
    let commits = 0;
    const node = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.defineProperty(node, "name", { value: "after" });
       return Object.getOwnPropertyDescriptor(node, "name");`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.deepEqual(res.result, {
        value: "after",
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    assert.equal(node.name, "after");
    assert.equal(commits, 1);
  });

  it("rejects incompatible object descriptors before mutating native nodes", async () => {
    let commits = 0;
    const node: any = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.defineProperty(node, "meta", { value: { tag: "x" } });`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.equal(Object.hasOwn(node, "meta"), false);
    assert.equal(commits, 0);
  });

  it("rejects incompatible function descriptors before mutating native nodes", async () => {
    let commits = 0;
    const node: any = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.defineProperty(node, "handler", { value: () => "handled" });`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.equal(Object.hasOwn(node, "handler"), false);
    assert.equal(commits, 0);
  });

  it("accepts proxy-valued descriptors when identity remains compatible", async () => {
    let commits = 0;
    const child = { id: "1:2", type: "TEXT", name: "child" };
    const node: any = { id: "1:1", type: "FRAME", name: "before" };
    const mockFigma = {
      getNodeById: (id: string) => id === "1:1" ? node : child,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const child = figma.getNodeById("1:2");
       Object.defineProperty(node, "meta", { value: child });
       return [node.meta === child, node.meta.name];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, [true, "child"]);
    assert.equal(node.meta, child);
    assert.equal(commits, 1);
  });

  it("rejects incompatible object transitions before mutating native nodes", async () => {
    let commits = 0;
    const node: any = { id: "1:1", type: "FRAME", meta: { tag: "before" } };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.defineProperty(node, "meta", {
         value: { tag: "after" },
         writable: false,
         configurable: false
       });`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, false);
    assert.deepEqual(node.meta, { tag: "before" });
    assert.equal(commits, 0);
  });

  it("allows non-writable descriptors that retain existing object identity", async () => {
    let commits = 0;
    const meta = { tag: "stable" };
    const node: any = { id: "1:1", type: "FRAME", meta };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       Object.defineProperty(node, "meta", { writable: false, configurable: false });
       return node.meta.tag;`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.result, "stable");
    assert.equal(node.meta, meta);
    assert.equal(commits, 1);
  });

  it("preserves object-valued fromIndex arguments for identity searches", async () => {
    let commits = 0;
    const child = { id: "1:2", type: "TEXT", name: "before" };
    const node = { id: "1:1", type: "FRAME", children: [child] };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const children = figma.getNodeById("1:1").children;
       const fromIndex = {
         node: children[0],
         valueOf() { this.node.name = "after"; return 0; }
       };
       return children.indexOf(children[0], fromIndex);`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.result, 0);
    assert.equal(child.name, "after");
    assert.equal(commits, 1);
  });

  it("guards frozen array elements without violating proxy invariants", async () => {
    let commits = 0;
    const child = { id: "1:2", type: "TEXT", name: "before" };
    const node = { id: "1:1", type: "FRAME", children: [child] };
    const mockFigma = {
      getNodeById: () => node,
      commitUndo: () => { commits++; },
    };
    const res = await new SerialPluginExecutor().execute(
      `const node = figma.getNodeById("1:1");
       const children = Object.freeze(node.children);
       const descriptor = Object.getOwnPropertyDescriptor(children, 0);
       descriptor.value.name = "after";
       return [children[0].name, Object.isFrozen(children)];`,
      mockFigma,
      {},
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.deepEqual(res.result, ["after", true]);
    assert.equal(child.name, "after");
    assert.equal(Object.isFrozen(node.children), true);
    assert.equal(commits, 1);
  });
});
