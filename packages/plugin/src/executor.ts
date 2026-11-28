import type { LogEntry, RpcErrorPayload } from "@figcp/shared";

export interface ExecutionOptions {
  timeoutMs?: number;
  commitUndo?: boolean;
  rollbackOnError?: boolean;
}

export interface ExecutionOutcome {
  ok: true;
  result: unknown;
  logs: LogEntry[];
  durationMs: number;
}

export interface ExecutionFailure {
  ok: false;
  error: RpcErrorPayload;
  logs: LogEntry[];
  durationMs: number;
}

export type ExecutionResult = ExecutionOutcome | ExecutionFailure;

/**
 * Safely converts arbitrary values (including Figma SceneNodes with circular refs)
 * into JSON-serializable plain structures.
 */
export function safeSerialize(value: unknown, maxDepth = 6, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") return value;
  if (t === "bigint") return value.toString();
  if (t === "function" || t === "symbol") return undefined;

  if (maxDepth <= 0) return "[MaxDepth]";

  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const result = value.map((item) => safeSerialize(item, maxDepth - 1, seen));
    seen.delete(value);
    return result;
  }

  if (value instanceof Uint8Array) {
    return Array.from(value);
  }

  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) return "[Circular]";
    seen.add(obj);

    // Collapse Figma SceneNode-like objects to compact descriptors so stray nodes
    // do not blow up JSON serialization or flood the MCP response.
    if (typeof obj.id === "string" && typeof obj.type === "string" && "parent" in obj) {
      const descriptor = {
        id: obj.id,
        name: typeof obj.name === "string" ? obj.name : undefined,
        type: obj.type,
      };
      seen.delete(obj);
      return descriptor;
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const serialized = safeSerialize(obj[key], maxDepth - 1, seen);
      if (serialized !== undefined) {
        out[key] = serialized;
      }
    }
    seen.delete(obj);
    return out;
  }

  return String(value);
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg === undefined) return "undefined";
  if (typeof arg === "symbol") return String(arg);
  if (typeof arg === "function") {
    return `[Function: ${arg.name || "anonymous"}]`;
  }
  try {
    const serialized = JSON.stringify(safeSerialize(arg, 4));
    return serialized === undefined ? String(arg) : serialized;
  } catch {
    return String(arg);
  }
}

interface ExecutionState {
  aborted: boolean;
  mutated: boolean;
  checkpointAttempted: boolean;
  createdResources: Array<{ kind: string; target: { remove?: () => void; removed?: boolean } }>;
}

const CREATION_METHODS = new Set([
  "createFrame", "createText", "createRectangle", "createEllipse", "createComponent", "createVector", "createLine", "createPolygon", "createStar", "createSection", "createBooleanOperation", "createPage", "createNodeFromSvg", "createInstance", "clone", "createPaintStyle", "createTextStyle", "createEffectStyle", "createVariable", "createVariableCollection",
]);

const proxyToRawTarget = new WeakMap<object, unknown>();
function unwrapProxyValue(val: unknown): unknown {
  let cur = val;
  while (typeof cur === "object" && cur !== null && proxyToRawTarget.has(cur)) {
    cur = proxyToRawTarget.get(cur);
  }
  return cur;
}

const MUTATING_METHOD_RE =
  /^(create|append|insert|remove|resize|set|add|combine|group|ungroup|delete|rename|boolean|flatten|detach|swap|commit|trigger|clone|importComponentByKeyAsync)/i;

function createGuardedFigmaProxy<T>(target: T, state: ExecutionState): T {
  if (typeof Proxy !== "function" || target === null || typeof target !== "object") {
    return target;
  }
  if (target instanceof Uint8Array || target instanceof Promise) {
    return target;
  }

  const cache = new WeakMap<object, unknown>();
  const proxyToTarget = new WeakMap<object, unknown>();

  const unwrap = (val: unknown, seen = new WeakSet<object>()): unknown => {
    if (val === null || typeof val !== "object") return val;
    if (seen.has(val)) return val;

    // If it's a proxy, extract the underlying target directly
    let current = val;
    while (typeof current === "object" && current !== null && proxyToTarget.has(current)) {
      current = proxyToTarget.get(current) as object;
    }
    if (current !== val) {
      return current;
    }

    if (Array.isArray(val)) {
      seen.add(val);
      return val.map((item) => unwrap(item, seen));
    }

    const proto = Object.getPrototypeOf(val);
    if (proto === Object.prototype) {
      seen.add(val);
      let cloned = false;
      const res: Record<string, unknown> = {};
      for (const k of Object.keys(val)) {
        const orig = (val as Record<string, unknown>)[k];
        const unwrappedProp = unwrap(orig, seen);
        res[k] = unwrappedProp;
        if (unwrappedProp !== orig) {
          cloned = true;
        }
      }
      return cloned ? res : val;
    }

    return val;
  };

  const wrap = (obj: unknown): unknown => {
    if (obj === null || typeof obj !== "object") return obj;
    if (obj instanceof Uint8Array || obj instanceof Promise) return obj;
    if (cache.has(obj)) return cache.get(obj);

    const proxy = new Proxy(obj as Record<string | symbol, unknown>, {
      get(innerTarget, prop) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        const value = Reflect.get(innerTarget, prop, innerTarget);
        const desc = Object.getOwnPropertyDescriptor(innerTarget, prop);
        if (desc && !desc.configurable && !desc.writable) {
          return value;
        }
        if (typeof value === "function") {
          const propName = typeof prop === "string" ? prop : "";
          return (...args: unknown[]) => {
            if (state.aborted) {
              throw new Error("Plugin script aborted after timeout");
            }
            if (MUTATING_METHOD_RE.test(propName)) {
              state.mutated = true;
            }
            const unwrappedArgs = args.map((arg) => unwrap(arg));
            const res = (value as (...a: unknown[]) => unknown).apply(innerTarget, unwrappedArgs);
            if (CREATION_METHODS.has(propName) && res && typeof res === "object" && typeof (res as { remove?: unknown }).remove === "function") {
              const kind = /Style/.test(propName) ? "style" : /VariableCollection/.test(propName) ? "collection" : /Variable/.test(propName) ? "variable" : "node";
              if (!state.createdResources.some((r) => r.target === res)) {
                state.createdResources.push({ kind, target: res as { remove?: () => void; removed?: boolean } });
              }
            }
            if (res && typeof (res as PromiseLike<unknown>).then === "function") {
              return Promise.resolve(res).then((resolved) => {
                if (state.aborted) {
                  throw new Error("Plugin script aborted after timeout");
                }
                return wrap(resolved);
              });
            }
            return wrap(res);
          };
        }
        return wrap(value);
      },
      set(innerTarget, prop, newValue) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        state.mutated = true;
        const unwrappedValue = unwrap(newValue);
        return Reflect.set(innerTarget, prop, unwrappedValue, innerTarget);
      },
    });

    cache.set(obj, proxy);
    proxyToTarget.set(proxy, obj);
    proxyToRawTarget.set(proxy, obj);
    return proxy;
  };

  return wrap(target) as T;
}

export class SerialPluginExecutor {
  private queue: Promise<void> = Promise.resolve();
  private activeId = 0;

  runTask<T>(fn: () => Promise<T> | T): Promise<T> {
    const task = () => Promise.resolve().then(fn);
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  execute(
    code: string,
    figmaApi: unknown,
    helpersApi: unknown | ((guardedFigma: unknown) => unknown),
    options: ExecutionOptions = {},
  ): Promise<ExecutionResult> {
    return this.runTask(() => this.runExclusive(code, figmaApi, helpersApi, options));
  }

  private async runExclusive(
    code: string,
    figmaApi: unknown,
    helpersApi: unknown | ((guardedFigma: unknown) => unknown),
    options: ExecutionOptions,
  ): Promise<ExecutionResult> {
    const executionId = ++this.activeId;
    const startedAt = Date.now();
    const timeoutMs = options.timeoutMs ?? 30_000;
    const shouldCommitUndo = options.commitUndo ?? true;

    const logs: LogEntry[] = [];
    const state: ExecutionState = { aborted: false, mutated: false, checkpointAttempted: false, createdResources: [] };
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;

    const pushLog = (level: LogEntry["level"], args: unknown[]): void => {
      if (state.aborted || executionId !== this.activeId) return;
      logs.push({ level, args: args.map(formatLogArg) });
    };

    const scopedConsole = {
      ...console,
      log: (...args: unknown[]) => pushLog("log", args),
      warn: (...args: unknown[]) => pushLog("warn", args),
      error: (...args: unknown[]) => pushLog("error", args),
      info: (...args: unknown[]) => pushLog("log", args),
      debug: (...args: unknown[]) => pushLog("log", args),
    };

    const signal = {
      get aborted() {
        return state.aborted;
      },
    };

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      console.log = (...args: unknown[]) => pushLog("log", args);
      console.warn = (...args: unknown[]) => pushLog("warn", args);
      console.error = (...args: unknown[]) => pushLog("error", args);

      const guardedFigma = createGuardedFigmaProxy(figmaApi, state);
      const figmaEntry: unknown =
        typeof Proxy === "function" && guardedFigma && typeof guardedFigma === "object"
          ? new Proxy(
              {},
              {
                get(_t, prop) {
                  const val = Reflect.get(guardedFigma as object, prop);
                  if (typeof prop === "string" && CREATION_METHODS.has(prop) && typeof val === "function") {
                    return (...args: unknown[]) => {
                      const created = (val as (...a: unknown[]) => unknown).apply(guardedFigma, args);
                      const raw = unwrapProxyValue(created);
                      if (raw && typeof raw === "object" && typeof (raw as { remove?: unknown }).remove === "function") {
                        const kind = /Style/.test(prop)
                          ? "style"
                          : /VariableCollection/.test(prop)
                            ? "collection"
                            : /Variable/.test(prop)
                              ? "variable"
                              : "node";
                        if (!state.createdResources.some((r) => r.target === raw)) {
                          state.createdResources.push({
                            kind,
                            target: raw as { remove?: () => void; removed?: boolean },
                          });
                        }
                      }
                      return created;
                    };
                  }
                  return val;
                },
                set(_t, prop, newValue) {
                  return Reflect.set(guardedFigma as object, prop, newValue);
                },
                has(_t, prop) {
                  return prop in (guardedFigma as object);
                },
              },
            )
          : guardedFigma;
      const resolvedHelpers =
        typeof helpersApi === "function"
          ? (helpersApi as (f: unknown) => unknown)(figmaEntry)
          : helpersApi;

      // Use indirect eval so it works inside Figma's QuickJS sandbox where
      // AsyncFunction constructor is restricted.
      const compiledFn = (0, eval)(
        `(async function(figma, helpers, console, signal, figcp) {\n${code}\n})`,
      ) as (f: unknown, h: unknown, c: unknown, s: unknown, p: unknown) => Promise<unknown>;

      const execPromise = Promise.resolve().then(() =>
        compiledFn(figmaEntry, resolvedHelpers, scopedConsole, signal, resolvedHelpers),
      );

      let rawResult: unknown;
      if (typeof setTimeout === "function") {
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            state.aborted = true;
            reject(new Error(`Plugin script timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        });
        rawResult = await Promise.race([execPromise, timeoutPromise]);
      } else {
        rawResult = await execPromise;
      }

      if (
        !state.aborted &&
        shouldCommitUndo &&
        state.mutated &&
        figmaApi &&
        typeof (figmaApi as { commitUndo?: unknown }).commitUndo === "function"
      ) {
        state.checkpointAttempted = true;
        try { (figmaApi as { commitUndo: () => void }).commitUndo(); }
        catch (err) { logs.push({level:"warn",args:[`Undo checkpoint unavailable: ${err instanceof Error ? err.message : String(err)}`]}); }
      }

      return {
        ok: true,
        result: safeSerialize(rawResult),
        logs,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      let rollback: { attempted: number; removed: number } | undefined;
      if (options.rollbackOnError !== false && state.createdResources.length > 0) {
        rollback = { attempted: state.createdResources.length, removed: 0 };
        for (const resource of [...state.createdResources].reverse()) {
          if (resource.target.removed === true || typeof resource.target.remove !== "function") continue;
          try { resource.target.remove(); rollback.removed++; } catch { /* best effort */ }
        }
        logs.push({ level: "warn", args: [`Rollback attempted for ${rollback.attempted} created resource(s); removed ${rollback.removed}.`] });
      }
      if (
        !rollback &&
        shouldCommitUndo &&
        state.mutated &&
        !state.checkpointAttempted &&
        figmaApi &&
        typeof (figmaApi as { commitUndo?: unknown }).commitUndo === "function"
      ) {
        try {
          state.checkpointAttempted = true;
          (figmaApi as { commitUndo: () => void }).commitUndo();
        } catch {
          // Ignore commitUndo errors on failure cleanup
        }
      }
      const errorObj = err instanceof Error ? err : new Error(String(err));
      const errorPayload: RpcErrorPayload & { rolledBack?: { attempted: number; removed: number } } = {
        name: errorObj.name || "Error", message: errorObj.message || String(err), stack: errorObj.stack,
        ...(rollback ? { rolledBack: rollback } : {}),
      };
      return {
        ok: false,
        error: errorPayload,
        ...(rollback ? { rolledBack: rollback } : {}),
        logs,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      state.aborted = true;
      if (timer !== undefined && typeof clearTimeout === "function") {
        clearTimeout(timer);
      }
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }
  }
}
