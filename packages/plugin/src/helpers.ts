export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface RgbaColor extends RgbColor {
  a: number;
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(clean)) {
    throw new Error(`Invalid hex color: "${hex}". Expected #RGB or #RRGGBB.`);
  }
  const expanded =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;

  return {
    r: parseInt(expanded.slice(0, 2), 16) / 255,
    g: parseInt(expanded.slice(2, 4), 16) / 255,
    b: parseInt(expanded.slice(4, 6), 16) / 255,
  };
}

export function hexToRgba(hex: string): RgbaColor {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{8}$/.test(clean)) {
    const rgb = hexToRgb(clean.slice(0, 6));
    return { ...rgb, a: parseInt(clean.slice(6, 8), 16) / 255 };
  }
  if (/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(clean)) {
    return { ...hexToRgb(clean), a: 1 };
  }
  throw new Error(`Invalid hex color: "${hex}". Expected #RGB, #RRGGBB, or #RRGGBBAA.`);
}

export interface MinimalFigmaForHelpers {
  loadFontAsync(fontName: FontName): Promise<void>;
  listAvailableFontsAsync(): Promise<Array<{ fontName: FontName }>>;
  variables: {
    getLocalVariableCollectionsAsync(): Promise<Array<{ id: string; name: string }>>;
    getLocalVariablesAsync(): Promise<Array<{ id: string; name: string; variableCollectionId: string }>>;
    getVariableByIdAsync?(id: string): Promise<Variable | null>;
    createVariableCollection?(name: string): { id: string; name: string; modes: Array<{ modeId: string; name: string }> };
    createVariable?(name: string, collection: unknown, resolvedType: string): Variable;
    setBoundVariableForPaint(paint: SolidPaint, field: "color", variable: Variable | null): SolidPaint;
  };
  getLocalPaintStylesAsync?(): Promise<Array<{ id: string; name: string }>>;
  getLocalTextStylesAsync?(): Promise<Array<{ id: string; name: string }>>;
  getLocalEffectStylesAsync?(): Promise<Array<{ id: string; name: string }>>;
  currentPage: {
    selection: readonly SceneNode[];
    findOne?(predicate: (node: SceneNode) => boolean): SceneNode | null;
  };
  viewport: {
    scrollAndZoomIntoView(nodes: readonly BaseNode[]): void;
  };
}

export function createPluginHelpers(figmaApi: MinimalFigmaForHelpers) {
  const api = figmaApi as any;
  const rtlPattern = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
  const normalizeFontStyle = (value: string): string => value.replace(/[-_\s]+/g, "").toLowerCase();
  return {
    hexToRgb,
    hexToRgba,

    async loadFontSmart(familyOrName: string | FontName, styleOrOptions?: string | { fallbackFamily?: string }, maybeOptions: { fallbackFamily?: string } = {}) {
      const requested = typeof familyOrName === "string" ? { family: familyOrName, style: typeof styleOrOptions === "string" ? styleOrOptions : "Regular" } : familyOrName;
      const opts = (styleOrOptions !== null && typeof styleOrOptions === "object" ? styleOrOptions : maybeOptions) ?? {};
      const available = await figmaApi.listAvailableFontsAsync();
      const familyKey = normalizeFontStyle(requested.family);
      let candidates = available.filter((f) => normalizeFontStyle(f.fontName.family) === familyKey);
      let fallbackUsed = false;
      if (!candidates.length) { fallbackUsed = true; const fallback = opts.fallbackFamily ?? "Inter"; candidates = available.filter((f) => normalizeFontStyle(f.fontName.family) === normalizeFontStyle(fallback)); }
      if (!candidates.length) throw new Error(`No installed font found for ${requested.family} or fallback ${opts.fallbackFamily ?? "Inter"}.`);
      const desired = normalizeFontStyle(requested.style);
      const wantsItalic=desired.includes("italic");
      const italicCandidates=candidates.filter((f)=>normalizeFontStyle(f.fontName.style).includes("italic")===wantsItalic);
      if(italicCandidates.length)candidates=italicCandidates;
      const exact = candidates.find((f) => normalizeFontStyle(f.fontName.style) === desired);
      const weights: Record<string, number> = { thin:100, extralight:200, ultralight:200, light:300, regular:400, normal:400, medium:500, semibold:600, demibold:600, bold:700, extrabold:800, ultrabold:800, black:900, heavy:900 };
      const desiredWeight = weights[desired.replace("italic", "")] ?? (Number(desired.replace("italic", "")) || 400);
      const selected = exact ?? candidates.sort((a,b) => Math.abs((weights[normalizeFontStyle(a.fontName.style).replace("italic", "")] ?? 400)-desiredWeight)-Math.abs((weights[normalizeFontStyle(b.fontName.style).replace("italic", "")] ?? 400)-desiredWeight))[0]!;
      await figmaApi.loadFontAsync(selected.fontName);
      return { ...selected.fontName, fallbackUsed: fallbackUsed || !exact };
    },

    async createText(parent: any, characters: string, opts: any = {}) {
      const node = api.createText();
      const font = await this.loadFontSmart(opts.fontName ?? opts.fontFamily ?? "Inter", opts.fontStyle ?? "Regular", { fallbackFamily: opts.fallbackFamily });
      node.fontName = { family: font.family, style: font.style };
      node.characters = characters;
      if (opts.fontSize !== undefined) node.fontSize = opts.fontSize;
      if (opts.lineHeight !== undefined) node.lineHeight = opts.lineHeight;
      if (opts.textAutoResize) node.textAutoResize = opts.textAutoResize;
      const paintFromInput = (input: any): any => {
        if (typeof input === "string") {
          const rgba = hexToRgba(input);
          return [{ type: "SOLID", color: { r: rgba.r, g: rgba.g, b: rgba.b }, ...(rgba.a < 1 ? { opacity: rgba.a } : {}) }];
        }
        return input?.id ? this.makeBoundPaint(input) : input;
      };
      if (opts.fills) node.fills = paintFromInput(opts.fills);
      node.textAlignHorizontal = opts.textAlignHorizontal ?? (rtlPattern.test(characters) ? "RIGHT" : "LEFT");
      if (opts.name) node.name = opts.name;
      if (parent && typeof parent.appendChild === "function") parent.appendChild(node);
      return node;
    },

    createFrame(parent: any, opts: any = {}) {
      const node = api.createFrame();
      node.name = opts.name ?? node.name;
      if (opts.width !== undefined || opts.height !== undefined) this.resizeFrameSafe(node, opts.width ?? node.width, opts.height ?? node.height, opts.sizing ?? {});
      if (opts.autoLayout) {
        this.setAutoLayout(node, {
          ...opts.autoLayout,
          ...(opts.sizing?.primary && !opts.autoLayout.primarySizing ? { primarySizing: opts.sizing.primary } : {}),
          ...(opts.sizing?.counter && !opts.autoLayout.counterSizing ? { counterSizing: opts.sizing.counter } : {}),
        });
      }
      const paintFromInput = (input: any): any => {
        if (typeof input === "string") {
          const rgba = hexToRgba(input);
          return [{ type: "SOLID", color: { r: rgba.r, g: rgba.g, b: rgba.b }, ...(rgba.a < 1 ? { opacity: rgba.a } : {}) }];
        }
        return input?.id ? this.makeBoundPaint(input) : input;
      };
      if (opts.fills) node.fills = paintFromInput(opts.fills);
      if (opts.strokes) node.strokes = paintFromInput(opts.strokes);
      if (opts.cornerRadius !== undefined) node.cornerRadius = opts.cornerRadius;
      if (parent && typeof parent.appendChild === "function") parent.appendChild(node);
      return node;
    },

    createRtlRow(parent: any, opts: any = {}) {
      return this.createFrame(parent, { ...opts, autoLayout: { ...(opts.autoLayout ?? {}), direction: "HORIZONTAL", primaryAlign: opts.autoLayout?.primaryAlign ?? "MAX" } });
    },

    fixRtlOrder(frame: any) {
      if (!frame || !Array.isArray(frame.children) || frame.children.length < 2) {
        return frame?.children ?? [];
      }
      const children = [...frame.children].reverse();
      if (typeof frame.insertChild === "function") children.forEach((child, index) => frame.insertChild(index, child));
      else for (const child of children) frame.appendChild(child);
      return children;
    },

    async autoBindTokens(rootNode: any, opts: any = {}) {
      const vars: Variable[] = await api.variables.getLocalVariablesAsync();
      const collections = opts.collectionHint ? await api.variables.getLocalVariableCollectionsAsync() : [];
      const selectedCollection = opts.collectionHint ? collections.find((c: any) => c.name.includes(opts.collectionHint)) : undefined;
      const pool = selectedCollection ? vars.filter((v: any) => v.variableCollectionId === selectedCollection.id) : vars;
      const result = { boundFills: 0, boundStrokes: 0, boundSpacing: 0, boundRadius: 0, skippedAmbiguous: [] as string[] };
      const cache = new Map<string, unknown>();
      const resolve = async (v: any, hops = 0): Promise<unknown> => {
        if (hops > 10) return undefined;
        if (cache.has(v.id)) return cache.get(v.id);
        const mode = Object.keys(v.valuesByMode ?? {})[0];
        let val = mode ? v.valuesByMode[mode] : undefined;
        if (val && typeof val === "object" && val.type === "VARIABLE_ALIAS") {
          const alias = vars.find((x: any) => x.id === val.id) ?? await api.variables.getVariableByIdAsync?.(val.id);
          val = alias ? await resolve(alias, hops + 1) : undefined;
        }
        cache.set(v.id, val);
        return val;
      };
      const colorHex = (v: any, opacityOverride?: number): string | null => {
        const c = v?.color ?? v;
        if (!c || typeof c.r !== "number" || typeof c.g !== "number" || typeof c.b !== "number") return null;
        const alpha = (typeof c.a === "number" ? c.a : 1) * (typeof opacityOverride === "number" ? opacityOverride : 1);
        return `#${[c.r, c.g, c.b].map((x: number) => Math.round(x * 255).toString(16).padStart(2, "0")).join("")}${alpha < 1 ? Math.round(alpha * 255).toString(16).padStart(2, "0") : ""}`.toLowerCase();
      };
      const hasBoundEntry = (boundVal: unknown, index?: number): boolean => {
        if (Array.isArray(boundVal)) {
          return index !== undefined ? boundVal[index] !== undefined : boundVal.length > 0;
        }
        return Boolean(boundVal);
      };
      const choose = async (value: string | number | null, preference: string[], label: string): Promise<Variable | null> => {
        if (value === null) return null;
        const matching: Variable[] = [];
        for (const v of pool) {
          const resolved = await resolve(v as any);
          if (typeof value === "string" ? colorHex(resolved) === value.toLowerCase() : resolved === value) {
            matching.push(v);
          }
        }
        if (!matching.length) return null;
        matching.sort((a: any, b: any) => Number(!preference.some((p) => a.name.toLowerCase().includes(p))) - Number(!preference.some((p) => b.name.toLowerCase().includes(p))));
        const top = matching.filter((v: any) => preference.some((p) => v.name.toLowerCase().includes(p)));
        if (opts.strict && matching.length > 1 && top.length !== 1) {
          result.skippedAmbiguous.push(label);
          return null;
        }
        return matching[0] ?? null;
      };
      const visit = async (node: any): Promise<void> => {
        const binds = node.boundVariables ?? {};
        const fills = Array.isArray(node.fills) ? node.fills : [];
        const fillsCopy = [...fills];
        let fillsChanged = false;
        for (let i = 0; opts.bindFills !== false && i < fills.length; i++) {
          const p = fills[i];
          if (p?.type !== "SOLID" || p.visible === false || p.boundVariables?.color || hasBoundEntry(binds.fills, i)) continue;
          const v = await choose(colorHex(p.color, p.opacity), node.type === "TEXT" ? ["text", "ink", "fg"] : ["bg", "surface"], `${node.name}.fills`);
          if (v) {
            fillsCopy[i] = api.variables.setBoundVariableForPaint(p, "color", v);
            fillsChanged = true;
            result.boundFills++;
          }
        }
        if (fillsChanged) node.fills = fillsCopy;

        const strokes = Array.isArray(node.strokes) ? node.strokes : [];
        const strokesCopy = [...strokes];
        let strokesChanged = false;
        for (let i = 0; opts.bindStrokes !== false && i < strokes.length; i++) {
          const p = strokes[i];
          if (p?.type !== "SOLID" || p.visible === false || p.boundVariables?.color || hasBoundEntry(binds.strokes, i)) continue;
          const v = await choose(colorHex(p.color, p.opacity), ["border", "stroke"], `${node.name}.strokes`);
          if (v) {
            strokesCopy[i] = api.variables.setBoundVariableForPaint(p, "color", v);
            strokesChanged = true;
            result.boundStrokes++;
          }
        }
        if (strokesChanged) node.strokes = strokesCopy;
        const isAutoLayout = typeof node.layoutMode === "string" && node.layoutMode !== "NONE";
        const hasAutoLayoutProps = isAutoLayout || (node.layoutMode === undefined && typeof node.itemSpacing === "number");
        if (opts.bindSpacing !== false && hasAutoLayoutProps && !binds.itemSpacing && typeof node.itemSpacing === "number" && node.itemSpacing > 0) {
          const v = await choose(node.itemSpacing, ["space", "gap", "pad"], `${node.name}.itemSpacing`);
          if (v) { node.setBoundVariable?.("itemSpacing", v); result.boundSpacing++; }
        }
        if (opts.bindRadius !== false && !binds.cornerRadius && typeof node.cornerRadius === "number" && node.cornerRadius > 0) {
          const v = await choose(node.cornerRadius, ["radius", "corner"], `${node.name}.cornerRadius`);
          if (v) { node.setBoundVariable?.("cornerRadius", v); result.boundRadius++; }
        }
        for (const key of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]) {
          if (opts.bindSpacing !== false && hasAutoLayoutProps && !binds[key] && typeof node[key] === "number" && node[key] > 0) {
            const v = await choose(node[key], ["space", "gap", "pad"], `${node.name}.${key}`);
            if (v) { node.setBoundVariable?.(key, v); result.boundSpacing++; }
          }
        }
        if (Array.isArray(node.children)) for (const child of node.children) await visit(child);
      };
      await visit(rootNode);
      return result;
    },

    async requireFont(fontName: FontName): Promise<void> {
      const available = await figmaApi.listAvailableFontsAsync();
      const familyMatches = available.filter(
        (f) => f.fontName.family.toLowerCase() === fontName.family.toLowerCase(),
      );
      if (familyMatches.length === 0) {
        throw new Error(
          `Font family "${fontName.family}" is not installed in Figma Desktop. Install the local OS font or choose an installed font.`,
        );
      }
      const exactMatch = familyMatches.find(
        (f) => f.fontName.style.toLowerCase() === fontName.style.toLowerCase(),
      );
      if (!exactMatch) {
        const availableStyles = familyMatches.map((f) => `"${f.fontName.style}"`).join(", ");
        throw new Error(
          `Font style "${fontName.style}" not found for family "${fontName.family}". Available installed styles: ${availableStyles}.`,
        );
      }
      await figmaApi.loadFontAsync(exactMatch.fontName);
    },

    async loadFontSafe(fontName: FontName): Promise<{ ok: true } | { ok: false; message: string; suggestions: FontName[] }> {
      try {
        await figmaApi.loadFontAsync(fontName);
        return { ok: true };
      } catch (err) {
        const available = await figmaApi.listAvailableFontsAsync();
        const familyLower = fontName.family.toLowerCase();
        const suggestions = available
          .filter((f) => f.fontName.family.toLowerCase().includes(familyLower.slice(0, 6)))
          .slice(0, 10)
          .map((f) => f.fontName);

        return {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
          suggestions,
        };
      }
    },

    async setTextSafe(
      textNode: { fontName: FontName | typeof figma.mixed; characters: string },
      characters: string,
      fontName: FontName,
    ): Promise<void> {
      await figmaApi.loadFontAsync(fontName);
      textNode.fontName = fontName;
      textNode.characters = characters;
    },

    resizeFrameSafe(
      frame: {
        resize: (width: number, height: number) => void;
        layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL" | "GRID";
        primaryAxisSizingMode?: "FIXED" | "AUTO";
        counterAxisSizingMode?: "FIXED" | "AUTO";
      },
      width: number,
      height: number,
      sizing: { primary?: "FIXED" | "AUTO"; counter?: "FIXED" | "AUTO" } = {},
    ): void {
      // Always resize BEFORE applying sizing modes because Figma's resize() resets both to FIXED.
      frame.resize(width, height);
      // Guard against layoutMode NONE / GRID / undefined where setting sizing modes throws in Figma
      if (frame.layoutMode === "HORIZONTAL" || frame.layoutMode === "VERTICAL" || frame.layoutMode === undefined) {
        if (frame.layoutMode !== undefined || ("primaryAxisSizingMode" in frame && "counterAxisSizingMode" in frame)) {
          if (sizing.primary && "primaryAxisSizingMode" in frame) frame.primaryAxisSizingMode = sizing.primary;
          if (sizing.counter && "counterAxisSizingMode" in frame) frame.counterAxisSizingMode = sizing.counter;
        }
      }
    },

    setAutoLayout(
      frame: {
        layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL";
        itemSpacing?: number;
        paddingTop?: number;
        paddingRight?: number;
        paddingBottom?: number;
        paddingLeft?: number;
        primaryAxisSizingMode?: "FIXED" | "AUTO";
        counterAxisSizingMode?: "FIXED" | "AUTO";
        primaryAxisAlignItems?: "MIN" | "CENTER" | "MAX" | "SPACE_BETWEEN";
        counterAxisAlignItems?: "MIN" | "CENTER" | "MAX" | "BASELINE";
      },
      options: {
        direction?: "HORIZONTAL" | "VERTICAL";
        spacing?: number;
        padding?: number | { top?: number; right?: number; bottom?: number; left?: number };
        primarySizing?: "FIXED" | "AUTO";
        counterSizing?: "FIXED" | "AUTO";
        primaryAlign?: "MIN" | "CENTER" | "MAX" | "SPACE_BETWEEN";
        counterAlign?: "MIN" | "CENTER" | "MAX" | "BASELINE";
      } = {},
    ): void {
      frame.layoutMode = options.direction ?? "HORIZONTAL";
      if (options.spacing !== undefined) frame.itemSpacing = options.spacing;
      if (typeof options.padding === "number") {
        frame.paddingTop = options.padding;
        frame.paddingRight = options.padding;
        frame.paddingBottom = options.padding;
        frame.paddingLeft = options.padding;
      } else if (options.padding && typeof options.padding === "object") {
        if (options.padding.top !== undefined) frame.paddingTop = options.padding.top;
        if (options.padding.right !== undefined) frame.paddingRight = options.padding.right;
        if (options.padding.bottom !== undefined) frame.paddingBottom = options.padding.bottom;
        if (options.padding.left !== undefined) frame.paddingLeft = options.padding.left;
      }
      if (options.primarySizing) frame.primaryAxisSizingMode = options.primarySizing;
      if (options.counterSizing) frame.counterAxisSizingMode = options.counterSizing;
      if (options.primaryAlign) frame.primaryAxisAlignItems = options.primaryAlign;
      if (options.counterAlign) frame.counterAxisAlignItems = options.counterAlign;
    },

    async bindVariable(
      node: { setBoundVariable?: (field: string, variable: Variable | null) => void },
      field: string,
      variable: Variable | string | null,
    ): Promise<void> {
      if (typeof node.setBoundVariable !== "function") return;
      if (variable === null) {
        node.setBoundVariable(field, null);
        return;
      }
      if (typeof variable === "string") {
        if (typeof figmaApi.variables.getVariableByIdAsync === "function") {
          const resolved = await figmaApi.variables.getVariableByIdAsync(variable);
          if (!resolved) {
            throw new Error(`Variable "${variable}" not found.`);
          }
          node.setBoundVariable(field, resolved);
          return;
        }
        const allVars = await figmaApi.variables.getLocalVariablesAsync();
        const found = allVars.find((v) => v.id === variable);
        if (!found) {
          throw new Error(`Variable "${variable}" not found.`);
        }
        node.setBoundVariable(field, found as unknown as Variable);
        return;
      }
      node.setBoundVariable(field, variable);
    },

    async getOrCreateVariable(
      collectionName: string,
      varName: string,
      resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN",
      value: unknown,
    ): Promise<Variable> {
      const [collections, allVars] = await Promise.all([
        figmaApi.variables.getLocalVariableCollectionsAsync(),
        figmaApi.variables.getLocalVariablesAsync(),
      ]);
      let col = collections.find((c) => c.name === collectionName) as
        | { id: string; name: string; modes: Array<{ modeId: string; name: string }> }
        | undefined;
      if (!col) {
        if (typeof figmaApi.variables.createVariableCollection !== "function") {
          throw new Error(`Collection "${collectionName}" not found and createVariableCollection is unavailable.`);
        }
        col = figmaApi.variables.createVariableCollection(collectionName);
      }
      const existing = allVars.find((v) => v.variableCollectionId === col!.id && v.name === varName);
      if (existing) {
        return existing as unknown as Variable;
      }
      if (typeof figmaApi.variables.createVariable !== "function") {
        throw new Error(`Variable "${varName}" not found and createVariable is unavailable.`);
      }
      const created = figmaApi.variables.createVariable(varName, col, resolvedType);
      const defaultModeId = col.modes?.[0]?.modeId;
      if (defaultModeId && value !== undefined && typeof (created as { setValueForMode?: unknown }).setValueForMode === "function") {
        const formatted =
          resolvedType === "COLOR" && typeof value === "string" ? hexToRgba(value) : value;
        (created as { setValueForMode: (m: string, v: unknown) => void }).setValueForMode(defaultModeId, formatted);
      }
      return created;
    },

    async setTextStyleSafe(
      textNode: { textStyleId?: string; setTextStyleIdAsync?: (id: string) => Promise<void> },
      styleName: string,
    ): Promise<boolean> {
      if (typeof figmaApi.getLocalTextStylesAsync !== "function") return false;
      const styles = await figmaApi.getLocalTextStylesAsync();
      const match = styles.find((s) => s.name === styleName || s.name.endsWith(`/${styleName}`));
      if (!match) return false;
      if (typeof textNode.setTextStyleIdAsync === "function") {
        await textNode.setTextStyleIdAsync(match.id);
      } else {
        textNode.textStyleId = match.id;
      }
      return true;
    },

    async findStyle(name: string, type: "paint" | "text" | "effect" = "paint") {
      if (type === "paint" && typeof figmaApi.getLocalPaintStylesAsync === "function") {
        const styles = await figmaApi.getLocalPaintStylesAsync();
        return styles.find((s) => s.name === name || s.name.endsWith(`/${name}`)) ?? null;
      }
      if (type === "text" && typeof figmaApi.getLocalTextStylesAsync === "function") {
        const styles = await figmaApi.getLocalTextStylesAsync();
        return styles.find((s) => s.name === name || s.name.endsWith(`/${name}`)) ?? null;
      }
      if (type === "effect" && typeof figmaApi.getLocalEffectStylesAsync === "function") {
        const styles = await figmaApi.getLocalEffectStylesAsync();
        return styles.find((s) => s.name === name || s.name.endsWith(`/${name}`)) ?? null;
      }
      return null;
    },

    async findComponent(name: string) {
      if (typeof figmaApi.currentPage.findOne === "function") {
        return (
          figmaApi.currentPage.findOne(
            (n) => (n.type === "COMPONENT" || n.type === "COMPONENT_SET") && (n.name === name || n.name.endsWith(`/${name}`)),
          ) ?? null
        );
      }
      return null;
    },

    makeBoundPaint(colorVar: Variable | null | undefined, fallbackHex = "#808080"): SolidPaint[] {
      const base: SolidPaint = { type: "SOLID", color: hexToRgb(fallbackHex) };
      if (!colorVar) return [base];
      return [figmaApi.variables.setBoundVariableForPaint(base, "color", colorVar)];
    },

    async findVariable(collectionHint: string | null, varName: string) {
      const [collections, allVars] = await Promise.all([
        figmaApi.variables.getLocalVariableCollectionsAsync(),
        figmaApi.variables.getLocalVariablesAsync(),
      ]);
      const col = collectionHint ? collections.find((c) => c.name.includes(collectionHint)) : undefined;
      const pool = col ? allVars.filter((v) => v.variableCollectionId === col.id) : allVars;
      return pool.find((v) => v.name === varName || v.name.endsWith(`/${varName}`)) ?? null;
    },

    reveal(nodes: readonly SceneNode[]): void {
      figmaApi.currentPage.selection = nodes;
      figmaApi.viewport.scrollAndZoomIntoView(nodes);
    },
  };
}
