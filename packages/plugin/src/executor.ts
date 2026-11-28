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
    const result = new Array(value.length);
    for (let index = 0; index < value.length; index++) {
      if (index in value) {
        result[index] = safeSerialize(value[index], maxDepth - 1, seen);
      }
    }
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

interface ReparentedNodeRecord {
  node: { id: string; type: string; parent?: unknown };
  parent: {
    children?: unknown[];
    insertChild?: (index: number, child: unknown) => void;
    appendChild?: (child: unknown) => void;
    removed?: boolean;
  };
  index: number;
}

interface ExecutionState {
  aborted: boolean;
  mutated: boolean;
  mutatedOutsideCreatedResources: boolean;
  checkpointAttempted: boolean;
  createdResources: Array<{ kind: string; target: { remove?: () => void; removed?: boolean } }>;
  reparentedNodes: ReparentedNodeRecord[];
}

const CREATION_METHODS = new Set([
  "createFrame", "createText", "createRectangle", "createEllipse", "createComponent", "createVector", "createLine", "createPolygon", "createStar", "createSection", "createBooleanOperation", "createPage", "createNodeFromSvg", "createInstance", "clone", "createPaintStyle", "createTextStyle", "createEffectStyle", "createVariable", "createVariableCollection",
]);

const MUTATING_METHOD_RE =
  /^(create|append|insert|remove|resize|set|add|combine|group|ungroup|delete|rename|boolean|flatten|detach|swap|commit|trigger|clone|importComponentByKeyAsync)/i;

const REPARENT_METHODS = new Set(["appendChild", "insertChild"]);

const ARRAY_CALLBACK_METHODS = new Set([
  "every", "filter", "find", "findIndex", "findLast", "findLastIndex",
  "flatMap", "forEach", "map", "reduce", "reduceRight", "some",
]);

const ARRAY_IDENTITY_SEARCH_METHODS = new Set(["includes", "indexOf", "lastIndexOf"]);

const isNonConfigurableDescriptorCompatible = (
  current: PropertyDescriptor,
  next: PropertyDescriptor,
): boolean => {
  if (current.configurable) return true;
  if (next.configurable === true) return false;
  if (next.enumerable !== undefined && next.enumerable !== current.enumerable) return false;
  if ("value" in current) {
    if ("get" in next || "set" in next) return false;
    if (next.writable === true && current.writable !== true) return false;
    if (
      "value" in next &&
      current.writable !== true &&
      !Object.is(next.value, current.value)
    ) {
      return false;
    }
  } else {
    if ("value" in next || "writable" in next) return false;
    if ("get" in next && next.get !== current.get) return false;
    if ("set" in next && next.set !== current.set) return false;
  }
  return true;
};

function createGuardedFigmaProxy<T>(target: T, state: ExecutionState): T {
  if (typeof Proxy !== "function" || target === null || typeof target !== "object") {
    return target;
  }
  if (target instanceof Uint8Array || target instanceof Promise) {
    return target;
  }

  const cache = new WeakMap<object, unknown>();
  const proxyToTarget = new WeakMap<object, unknown>();

  const unwrap = (val: unknown, memo = new WeakMap<object, unknown>()): unknown => {
    if (val === null || typeof val !== "object") return val;

    // If it's a proxy, extract the underlying target directly.
    let current = val;
    while (typeof current === "object" && current !== null && proxyToTarget.has(current)) {
      current = proxyToTarget.get(current) as object;
    }
    if (current !== val) {
      const cached = memo.get(current);
      if (cached !== undefined) return cached;
      if (Array.isArray(current)) {
        const res: unknown[] = [];
        memo.set(current, res);
        for (const item of current) {
          res.push(unwrap(item, memo));
        }
        return res;
      }
      return current;
    }

    const cached = memo.get(val);
    if (cached !== undefined) return cached;

    if (Array.isArray(val)) {
      const res: unknown[] = [];
      memo.set(val, res);
      for (const item of val) {
        res.push(unwrap(item, memo));
      }
      return res;
    }

    const proto = Object.getPrototypeOf(val);
    if (proto === Object.prototype) {
      const res: Record<string, unknown> = {};
      memo.set(val, res);
      for (const k of Object.keys(val)) {
        res[k] = unwrap((val as Record<string, unknown>)[k], memo);
      }
      return res;
    }

    return val;
  };

  const isCreatedTarget = (obj: object): boolean =>
    state.createdResources.some((resource) => resource.target === obj);

  const isNodeLike = (value: unknown): value is { id: string; type: string; parent?: unknown } =>
    Boolean(
      value &&
      typeof value === "object" &&
      typeof (value as { id?: unknown }).id === "string" &&
      typeof (value as { type?: unknown }).type === "string",
    );

  const functionCache = new WeakMap<
    object,
    Map<string, WeakMap<(...args: unknown[]) => unknown, (...args: unknown[]) => unknown>>
  >();

  const wrapFunction = (
    value: (...args: unknown[]) => unknown,
    propName: string,
    owner: object,
  ): ((...args: unknown[]) => unknown) => {
    let byProperty = functionCache.get(owner);
    if (!byProperty) {
      byProperty = new Map();
      functionCache.set(owner, byProperty);
    }
    let byFunction = byProperty.get(propName);
    if (!byFunction) {
      byFunction = new WeakMap();
      byProperty.set(propName, byFunction);
    }
    const cached = byFunction.get(value);
    if (cached) return cached;

    const wrapped = (...args: unknown[]) => {
      if (state.aborted) {
        throw new Error("Plugin script aborted after timeout");
      }
      const argMemo = new WeakMap<object, unknown>();
      const unwrappedArgs = args.map((arg, index) => {
        if (
          Array.isArray(owner) &&
          ((ARRAY_CALLBACK_METHODS.has(propName) && index === 1) ||
            ARRAY_IDENTITY_SEARCH_METHODS.has(propName))
        ) {
          return arg;
        }
        return unwrap(arg, argMemo);
      });
      const reparentRecords: ReparentedNodeRecord[] = [];
      if (MUTATING_METHOD_RE.test(propName)) {
        state.mutated = true;
        const reparentsExistingNode =
          REPARENT_METHODS.has(propName) &&
          unwrappedArgs.some((arg) => isNodeLike(arg) && !isCreatedTarget(arg));
        if (
          (!CREATION_METHODS.has(propName) && !isCreatedTarget(owner)) ||
          reparentsExistingNode
        ) {
          state.mutatedOutsideCreatedResources = true;
        }
        if (REPARENT_METHODS.has(propName) && isCreatedTarget(owner)) {
          for (const arg of unwrappedArgs) {
            if (!isNodeLike(arg) || isCreatedTarget(arg)) continue;
            const parent = arg.parent;
            if (!parent || typeof parent !== "object") continue;
            const children = (parent as { children?: unknown }).children;
            reparentRecords.push({
              node: arg,
              parent: parent as ReparentedNodeRecord["parent"],
              index: Array.isArray(children) ? children.indexOf(arg) : -1,
            });
          }
        }
      }
      if (reparentRecords.length > 0) {
        state.reparentedNodes.push(...reparentRecords);
      }
      const receiver = Array.isArray(owner) ? cache.get(owner) ?? owner : owner;
      const res = value.apply(receiver, unwrappedArgs);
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
    byFunction.set(value, wrapped);
    return wrapped;
  };

  const wrapPropertyValue = (value: unknown, prop: PropertyKey, owner: object): unknown =>
    typeof value === "function"
      ? wrapFunction(value as (...args: unknown[]) => unknown, String(prop), owner)
      : wrap(value);

  const wrap = (obj: unknown): unknown => {
    if (obj === null || typeof obj !== "object") return obj;
    let rawObj: object = obj;
    while (proxyToTarget.has(rawObj)) {
      rawObj = proxyToTarget.get(rawObj) as object;
    }
    if (rawObj !== obj) return wrap(rawObj);
    if (obj instanceof Uint8Array || obj instanceof Promise) return obj;
    if (cache.has(obj)) return cache.get(obj);

    const isArray = Array.isArray(obj);
    // Proxy a mutable facade for native objects and arrays. QuickJS exposes
    // non-configurable, non-writable properties; proxying those values forces
    // invariant-safe raw returns that bypass mutation guards.
    const proxyTarget: object = isArray ? obj.slice() : {};
    const handler: ProxyHandler<object> = {
      get(_innerTarget, prop) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        const value = Reflect.get(obj, prop, obj);
        if (typeof value === "function") {
          const propName = typeof prop === "string" ? prop : "";
          return wrapFunction(value as (...args: unknown[]) => unknown, propName, obj);
        }
        return wrap(value);
      },
      set(_innerTarget, prop, newValue) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        state.mutated = true;
        if (!isCreatedTarget(obj)) {
          state.mutatedOutsideCreatedResources = true;
        }
        return Reflect.set(obj, prop, unwrap(newValue), obj);
      },
      defineProperty(_innerTarget, prop, descriptor) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        const rawDescriptor =
          "value" in descriptor
            ? { ...descriptor, value: unwrap(descriptor.value) }
            : descriptor;
        const existingDescriptor = Reflect.getOwnPropertyDescriptor(obj, prop);
        if (!existingDescriptor && !Object.isExtensible(obj)) return false;

        // Validate against a plain descriptor simulation first. This preserves
        // native object state when wrapping a value would violate Proxy
        // non-configurable/non-writable identity invariants.
        const simulation = {};
        if (existingDescriptor) {
          Reflect.defineProperty(simulation, prop, existingDescriptor);
        }
        if (!Reflect.defineProperty(simulation, prop, rawDescriptor)) return false;
        const resultingDescriptor = Reflect.getOwnPropertyDescriptor(simulation, prop);
        if (!resultingDescriptor) return false;
        const targetDescriptor =
          "value" in resultingDescriptor
            ? {
                ...resultingDescriptor,
                value: wrapPropertyValue(resultingDescriptor.value, prop, obj),
              }
            : resultingDescriptor;
        if (!isNonConfigurableDescriptorCompatible(targetDescriptor, descriptor)) {
          return false;
        }
        const currentTargetDescriptor = Reflect.getOwnPropertyDescriptor(_innerTarget, prop);
        if (
          currentTargetDescriptor &&
          !isNonConfigurableDescriptorCompatible(currentTargetDescriptor, targetDescriptor)
        ) {
          return false;
        }
        if (!currentTargetDescriptor && !Object.isExtensible(_innerTarget)) return false;

        const defined = Reflect.defineProperty(obj, prop, rawDescriptor);
        if (!defined) return false;
        state.mutated = true;
        if (!isCreatedTarget(obj)) {
          state.mutatedOutsideCreatedResources = true;
        }
        Reflect.defineProperty(_innerTarget, prop, targetDescriptor);
        return true;
      },
      has(_innerTarget, prop) {
        return prop in obj;
      },
      deleteProperty(_innerTarget, prop) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        state.mutated = true;
        if (!isCreatedTarget(obj)) {
          state.mutatedOutsideCreatedResources = true;
        }
        const deleted = Reflect.deleteProperty(obj, prop);
        if (deleted) Reflect.deleteProperty(_innerTarget, prop);
        return deleted;
      },
      getOwnPropertyDescriptor(_innerTarget, prop) {
        if (state.aborted) {
          throw new Error("Plugin script aborted after timeout");
        }
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        if (!desc) return undefined;
        const targetDescriptor = Reflect.getOwnPropertyDescriptor(_innerTarget, prop);
        const configurable = targetDescriptor
          ? targetDescriptor.configurable
          : isArray
            ? desc.configurable
            : true;
        if (!("value" in desc)) {
          return { ...desc, configurable };
        }
        const wrappedValue = wrapPropertyValue(desc.value, prop, obj);
        return {
          ...desc,
          configurable,
          value: wrappedValue,
        };
      },
    };

    handler.ownKeys = () => Reflect.ownKeys(obj);
    handler.preventExtensions = (_innerTarget) => {
      if (state.aborted) {
        throw new Error("Plugin script aborted after timeout");
      }
      state.mutated = true;
      if (!isCreatedTarget(obj)) {
        state.mutatedOutsideCreatedResources = true;
      }
      for (const key of Reflect.ownKeys(_innerTarget)) {
        if (Reflect.getOwnPropertyDescriptor(obj, key)) continue;
        const targetDescriptor = Reflect.getOwnPropertyDescriptor(_innerTarget, key);
        if (targetDescriptor && !targetDescriptor.configurable) return false;
        if (!Reflect.deleteProperty(_innerTarget, key)) return false;
      }
      for (const key of Reflect.ownKeys(obj)) {
        const desc = Reflect.getOwnPropertyDescriptor(obj, key);
        if (!desc) continue;
        const targetDescriptor =
          "value" in desc
            ? { ...desc, value: wrapPropertyValue(desc.value, key, obj) }
            : desc;
        if (!Reflect.defineProperty(_innerTarget, key, targetDescriptor)) return false;
      }
      if (!Reflect.setPrototypeOf(_innerTarget, Reflect.getPrototypeOf(obj))) return false;
      if (!Reflect.preventExtensions(obj)) return false;
      return Reflect.preventExtensions(_innerTarget);
    };
    if (!isArray) {
      handler.getPrototypeOf = () => Reflect.getPrototypeOf(obj);
    }

    const proxy = new Proxy(proxyTarget, handler);
    cache.set(obj, proxy);
    proxyToTarget.set(proxy, obj);
    if (isArray) {
      for (const key of Reflect.ownKeys(obj)) {
        const desc = Reflect.getOwnPropertyDescriptor(obj, key);
        if (!desc || desc.configurable) continue;
        Reflect.defineProperty(
          proxyTarget,
          key,
          "value" in desc
            ? { ...desc, value: wrapPropertyValue(desc.value, key, obj) }
            : desc,
        );
      }
    }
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
    const state: ExecutionState = {
      aborted: false,
      mutated: false,
      mutatedOutsideCreatedResources: false,
      checkpointAttempted: false,
      createdResources: [],
      reparentedNodes: [],
    };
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
      const figmaEntry = guardedFigma;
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
      let reparentRestoreFailed = false;
      if (options.rollbackOnError !== false && state.reparentedNodes.length > 0) {
        let restored = 0;
        let failed = 0;
        for (const record of [...state.reparentedNodes].reverse()) {
          try {
            if (record.parent.removed === true) throw new Error("Original parent was removed");
            if (record.node.parent !== record.parent) {
              const children = Array.isArray(record.parent.children) ? record.parent.children : [];
              const index = record.index >= 0 ? Math.min(record.index, children.length) : children.length;
              if (typeof record.parent.insertChild === "function") {
                record.parent.insertChild(index, record.node);
              } else if (typeof record.parent.appendChild === "function") {
                record.parent.appendChild(record.node);
              } else {
                throw new Error("Original parent cannot accept children");
              }
            }
            if (record.node.parent !== record.parent) throw new Error("Original parent was not restored");
            restored++;
          } catch {
            failed++;
          }
        }
        reparentRestoreFailed = failed > 0;
        logs.push({
          level: "warn",
          args: [`Reparent rollback restored ${restored} existing node(s); failed ${failed}.`],
        });
      }
      if (
        options.rollbackOnError !== false &&
        state.createdResources.length > 0 &&
        !reparentRestoreFailed
      ) {
        rollback = { attempted: 0, removed: 0 };
        for (const resource of [...state.createdResources].reverse()) {
          if (resource.target.removed === true || typeof resource.target.remove !== "function") continue;
          rollback.attempted++;
          try {
            resource.target.remove();
            rollback.removed++;
          } catch {
            /* best effort */
          }
        }
        logs.push({ level: "warn", args: [`Rollback attempted for ${rollback.attempted} created resource(s); removed ${rollback.removed}.`] });
      } else if (reparentRestoreFailed) {
        logs.push({
          level: "warn",
          args: ["Skipped created-resource rollback because an existing node could not be restored safely."],
        });
      }
      const mutationsRemain =
        !rollback ||
        state.mutatedOutsideCreatedResources ||
        rollback.removed < rollback.attempted;
      if (
        mutationsRemain &&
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
