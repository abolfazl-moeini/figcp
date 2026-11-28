# Phase 5 Plan: Lean Design-Engine Upgrade (Absorbing `figwright`'s Best Capabilities at Zero Tool Bloat)

**Goal:** Combine `figcp`'s structural advantages (8-tool lean MCP surface, native JS execution, deterministic geometry/RTL linter) with every high-ROI capability mined from `awdr74100/figwright`'s codebase (high-fidelity codegen grounding, component/style deduplication, Dev Mode annotations, codebase token matching, large-page budgeting, and plugin skew detection) — **strictly via TDD and without adding a single new MCP tool**.

**Status:** Planning only — do **not** implement code until approved.

---

## 1. Ground-Truth Audit: `figwright` vs `figcp@0.3.0`

Based on direct code inspection of `figcp` (`main`) and `awdr74100/figwright` (`/tmp/figwright`):

### 1.1 Claims Already Solved in `figcp` (No Duplication Needed)
| Claim / Feature | Status in `figcp@0.3.0` | Verified Code Evidence |
| :--- | :--- | :--- |
| **Multi-File Routing** | ✅ Already built | `packages/server/src/transport/bridge.ts` (`fileKey` registry), `figma_status`, disambiguation errors across all tools. |
| **WebSocket Heartbeat & Auto-Reconnect** | ✅ Already built | `bridge.ts` (`heartbeatTimer`) + `packages/plugin/src/ui.template.html` (`scheduleReconnect()` exponential backoff). |
| **Direct SVG/PNG Export to Disk** | ✅ Already built | `export_node_assets` in `packages/server/src/mcp.ts` (`outputDir`, `filename`, path-traversal guard). |
| **Basic Sandbox Helpers** | ⚠️ Partial | `packages/plugin/src/helpers.ts` has `setTextSafe`, `resizeFrameSafe`, `setAutoLayout`, `bindVariable`, `makeBoundPaint`, `getOrCreateVariable`, but lacks smart font resolution, one-liner builders, RTL helpers, and auto-binding. |

### 1.2 High-Value Features `figwright` Has That `figcp` Lacks (Adopt Into Existing 8 Tools)
| # | Capability from `figwright` / Ecosystem | `figwright` Reference | How `figcp` Absorbs It (0 New MCP Tools, Minimal Tokens) | Token Impact |
| :--- | :--- | :--- | :--- | :--- |
| **G1** | **Atomic Rollback on Failure** | `handlers/batch.ts` (2,752 LOC 2-phase inverse engine) | ~60 LOC resource tracker in `createGuardedFigmaProxy` (`executor.ts`) — auto-removes newly created nodes/styles/variables on throw or timeout (`rollbackOnError: true`). | **0 tokens** |
| **G2** | **Component Instance Deduplication + Overrides** | `handlers/get-design-context.ts:528-638` (`dedupeComponents`, `textOverrides`, `propertyOverrides`) | Inside `get_design_context`: expand only the **first** instance of each `mainComponentId`; emit `deduped: true` + `textOverrides` + `propertyOverrides` (from `instance.overrides`) for repeats. | **-50% to -85% tokens** on repeated lists/cards |
| **G3** | **Style Deduplication & Alpha Folding** | `shared/src/design-context-dedupe.ts` (FNV-1a hash, `#RRGGBBAA`, `globalVars.styles`) | Inside `get_design_context`: fold opacity into `#RRGGBBAA`, hoist repeated fills/strokes/effects/typography into `globalVars.styles` (`fill_*`, `text_*`), emit style refs **before** `children`. | **-30% to -60% tokens** |
| **G4** | **Smart Tree Pruning + Icon Collapse** | Framelink / `design-context.ts` no-op stripping | Inside `get_design_context`: omit default values & zero-all padding, flatten unstyled single-child wrappers, collapse small pure-vector subtrees (`<= 48px`) into `isVectorIcon: true` (+ optional bulk `exportAssetsDir`). | **-40% to -70% tokens** |
| **G5** | **High-Fidelity CSS Grounding Fields** | `design-context.ts`, `serializer.ts`, `gradient-angle.ts` | Fix silent drops in `inspectors.ts`: mixed-style `TEXT` `segments[]` (`getStyledTextSegments`), gradients + aspect-ratio-corrected `cssAngle`, `IMAGE` `scaleMode`, per-corner `cornerRadii`, per-side `strokeWeights`/`strokeAlign`/`dashPattern`, `layoutSizingHorizontal/Vertical`, `min/maxWidth/Height`, `overflowDirection`, `textDecoration`/`textCase`/`maxLines`, `componentPropertyReferences`, `breakpointHint`. | **Near-zero** (all omitted at no-op defaults!) |
| **G6** | **Dev Mode Annotations & Canvas `[SPEC]` Rules** | `plugin/src/annotations.ts`, `get_annotations` | Surface `node.annotations` + on-canvas `[SPEC]` / `NOTE:` / `RULE:` notes as top-level `specRules[]` in `get_design_context` (and strip sticky notes from UI tree). | **Tiny, high-signal** |
| **G7** | **Zero-Config Project Token Auto-Matching** | `mcp/src/tokens/css-scan.ts`, `join/token-map.ts` | Lightweight CSS `:root` / Tailwind `@theme` hex scanner inside `get_design_context` when `workspaceDir` is available — returns compact `projectTokens` ONLY for raw hex colors present in the inspected frame. | **Tiny** (only used colors) |
| **G8** | **Compact Design System Snapshot & Fast Mode** | Token-budget discipline | Add `format: "compact"` (Markdown ~300–600 tokens) and `includeComponents?: boolean` (skip 50-page scan) to `inspect_design_system`. | **-60% to -80% tokens** |
| **G9** | **Large-File Budgeting & Selection-First UX** | `result-budget.ts`, section planning, `get_selection` | Add `selection` + `selectionCount` + `pluginSkewWarning` to `figma_status`; add `maxNodes` cap (default `300`) to `inspect_node_bounds` & `get_design_context` (+ `sections[]` outline fallback on oversized pages). | **Prevents context explosion** |
| **G10** | **Smart Font Resolver, RTL Builders & Auto-Binder** | `figcp` code-exec reliability gaps | Add `loadFontSmart`, `createText`, `createFrame`, `createRtlRow`, `fixRtlOrder`, `autoBindTokens` + `figcp.*` alias in `run_figma_js` sandbox. | **Negative** (shorter agent JS scripts) |
| **G11** | **Expanded RTL Linter (`@figcp/linter`)** | `figcp` deterministic edge over `figwright` | Add `rtl-container-alignment` (`warning`) and `rtl-horizontal-order` (`info`) rules to `lintNodeTree`. | **Minimal** |

### 1.3 Explicitly Rejected from `figwright` (Protecting `figcp`'s Token Advantage)
- ❌ **118 Atomic MCP Tools** (`create_frame`, `set_fills`, `set_strokes`, `get_annotations`, `token_map`, etc.) — bloats every prompt's system schema and causes tool confusion.
- ❌ **Motion/Keyframes API, 3D Transforms, FigJam Connectors, PDF/Video Export** — high surface complexity, minimal value for core Design System & Frontend Codegen.
- ❌ **Standalone `design_diff` / `analyze_project` / `scan_components` MCP tools** — keep MCP tool count fixed at **8**.

### 1.4 Hard Engineering Invariants (Verified from Both Repos)
1. **Strict 8-Tool Ceiling**: Never call `server.tool(...)` for a 9th tool in `packages/server/src/mcp.ts`.
2. **QuickJS ES2017 & Bundle Budget**: `packages/plugin/dist/code.js` compiles with `target: "es2017"` (`packages/plugin/scripts/build.mjs`). Never import `zod` into `packages/plugin`, never use ES2018 `\p{...}` regexes in `packages/plugin/src/`, and keep `dist/code.js` under **55 KB**.
3. **No-Op Default Omission Rule** (from `figwright`): Every new field added to `get_design_context` MUST be omitted at its default (`opacity: 1`, `visible: true`, `cornerRadius: 0`, `rotation: 0`, `textCase: "ORIGINAL"`, `textDecoration: "NONE"`, `textAutoResize: "WIDTH_AND_HEIGHT"`, `lineHeight: AUTO`, `letterSpacing: 0`, `padding: {0,0,0,0}`) so simple nodes stay lean.
4. **Figma `GridTrackSize` 16-bit Callback-ID Overflow Guard** (from `figwright/AGENTS.md`): Never traverse `gridRowSizes`/`gridColumnSizes` in tight loops or auto-binders; wrap any Grid track read in a session-level overflow guard.
5. **Non-Design Editor Safety** (from `figwright/AGENTS.md`): Always guard `figma.commitUndo()` and `node.annotations` with `try/catch` / capability checks so FigJam/Dev Mode/mocks never throw unhandled errors.
6. **Backward Compatibility for `ui-level`**: Run `attachCodeConnect` and `toUiLevelNormalizedSpec` (`exportUiLevelDir`) **before** tree pruning/deduplication so offline `spec.json` always has exact raw coordinates.

---

## 2. Phased TDD Roadmap (Red → Green → Refactor)

Execute strictly in order. Every task starts with failing tests (`npm test`), implements the minimal clean code to pass, and ends with `npm run typecheck && npm test && npm run build`.

---

### Phase A — Bulletproof Authoring & Zero-Trash Canvas (`run_figma_js`)

#### Task 5.1 — Transactional Auto-Rollback & `figcp.*` Sandbox Alias
- **Files:**
  - `packages/plugin/src/executor.ts`
  - `packages/plugin/src/code.ts`
  - `packages/server/src/mcp.ts`
  - `packages/plugin/src/__tests__/executor.test.ts`
- **Design:**
  1. Add `rollbackOnError?: boolean` (default `true`) to `ExecutionOptions` and `run_figma_js` MCP params (forwarded in `code.ts`).
  2. Extend `ExecutionState` in `executor.ts` with `createdResources: Array<{ kind: "node" | "style" | "variable" | "collection"; target: { remove?: () => void; removed?: boolean } }>`.
  3. In `createGuardedFigmaProxy`, capture raw return targets of creation factories (`createFrame`, `createText`, `createRectangle`, `createEllipse`, `createComponent`, `createVector`, `createLine`, `createPolygon`, `createStar`, `createSection`, `createBooleanOperation`, `createPage`, `createNodeFromSvg`, `createInstance`, `clone`, `createPaintStyle`, `createTextStyle`, `createEffectStyle`, `createVariable`, `createVariableCollection`).
     - **Safety rule:** Never register `group()` / `combineAsVariants()` outputs or pre-existing nodes in `createdResources`, so rollback never deletes pre-existing canvas children.
  4. In `catch (err)` (exception or timeout):
     - If `rollbackOnError !== false` and `createdResources.length > 0`: iterate in **reverse order**, skip `target.removed === true`, safely invoke `target.remove()`, skip `figmaApi.commitUndo()`, and attach `rolledBack: { attempted, removed }` to `ExecutionFailure` + `logs`.
     - If `rollbackOnError === false`: preserve current debugging behavior (keep partial nodes, checkpoint undo safely in `try/catch`).
  5. Update indirect `eval` signature to `(async function(figma, helpers, console, signal, figcp) { ... })` passing `resolvedHelpers` as both `helpers` and `figcp` so scripts can use either `helpers.*` or `figcp.*`.
- **TDD Tests (`packages/plugin/src/__tests__/executor.test.ts`):**
  - `[Red]` Script creates Frame + Text + PaintStyle then throws → all 3 removed in reverse order, `commitUndo` NOT called, `rolledBack.removed === 3`.
  - `[Red]` Script creates Frame then times out → Frame rolled back cleanly.
  - `[Red]` Script creates Frame then throws with `rollbackOnError: false` → Frame preserved, `commitUndo` called.
  - `[Red]` Script queries existing node and throws → existing node's `.remove()` is NEVER called.
  - `[Red]` Script calls `figcp.hexToRgb("#fff")` → resolves identically to `helpers.hexToRgb("#fff")`.

#### Task 5.2 — Smart Font Resolver & Ergonomic Persian/RTL Builders
- **Files:**
  - `packages/plugin/src/helpers.ts`
  - `packages/plugin/src/__tests__/helpers.test.ts`
- **Design (ES2017-safe — no `\p{...}` regexes):**
  1. `loadFontSmart(familyOrFontName, style?, opts?: { fallbackFamily?: string })`:
     - Accepts either `({ family, style }, opts?)` or `(family, style, opts?)`.
     - Normalizes whitespace/hyphens (`"Semi Bold"` ↔ `"SemiBold"`, `"Extra Light"` ↔ `"ExtraLight"`, `"IRANSansX FaNum"` ↔ `"IRANSansXFaNum"`).
     - Maps weight names/numbers (`100` Thin … `400` Regular/Normal … `600` SemiBold/DemiBold … `900` Black/Heavy), preserves Italic when present, selects nearest installed weight in the same family, and falls back to `opts.fallbackFamily ?? "Inter"` if family is absent.
     - Loads via `figmaApi.loadFontAsync` and returns `{ family, style, fallbackUsed: boolean }`.
  2. `createText(parent, characters, opts?)`:
     - Calls `loadFontSmart`, handles `figma.mixed` safely, sets `fontSize`, `lineHeight`, `textAutoResize`, applies fill (hex string or `Variable` via `makeBoundPaint`), auto-detects Persian/Arabic (`[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]`) to default `textAlignHorizontal = "RIGHT"` unless overridden, appends to `parent`.
  3. `createFrame(parent, opts?)`:
     - Applies `resizeFrameSafe` **before** `setAutoLayout` (preventing Figma's classic `resize()` sizing reset bug), applies fills/strokes (hex or `Variable`), `cornerRadius`, `name`, and appends to `parent`.
  4. `createRtlRow(parent, opts?)` & `fixRtlOrder(frame)`:
     - `createRtlRow` creates a `HORIZONTAL` Auto Layout frame with `primaryAxisAlignItems = "MAX"` (unless `SPACE_BETWEEN`/`CENTER`).
     - `fixRtlOrder(frame)` reverses logical RTL child order (`[Title, Icon]`) into Figma's LTR horizontal layout order (`[Icon, Title]`) so Persian title sits on the right and icon sits on the left.
- **TDD Tests (`packages/plugin/src/__tests__/helpers.test.ts`):**
  - `[Red]` `loadFontSmart("IRANSansXFaNum", "Semi Bold")` resolves installed `SemiBold` (`fallbackUsed: false`).
  - `[Red]` `loadFontSmart("IRANSansXFaNum", "Heavy")` picks closest weight (`Bold`, `fallbackUsed: true`).
  - `[Red]` `createText(frame, "جستجو")` auto-sets `textAlignHorizontal = "RIGHT"`, while `createText(frame, "Search")` keeps default `"LEFT"`.
  - `[Red]` `createFrame` applies sizing modes AFTER `resize()`.
  - `[Red]` `createRtlRow` + `fixRtlOrder` reorders `[title, icon]` so `icon` is index `0` and `title` is index `1`.

#### Task 5.3 — Smart Variable Auto-Binder (`helpers.autoBindTokens`)
- **Files:**
  - `packages/plugin/src/helpers.ts`
  - `packages/plugin/src/__tests__/helpers.test.ts`
- **Design:**
  1. `autoBindTokens(rootNode, opts?: { bindFills?: boolean; bindStrokes?: boolean; bindSpacing?: boolean; bindRadius?: boolean; collectionHint?: string; strict?: boolean })`:
     - Calls `getLocalVariablesAsync()` (and `getLocalVariableCollectionsAsync()` if `collectionHint` is set) **once**.
     - Resolves `VARIABLE_ALIAS` chains (up to 10 hops) so semantic tokens match terminal hex (`#RRGGBB`/`#RRGGBBAA`) and `FLOAT` values.
     - Semantic tie-breaking when multiple variables share a value: prefers `bg`/`surface` for frame fills, `text`/`ink`/`fg` for text fills, `border`/`stroke` for strokes, `space`/`gap`/`pad` for Auto Layout spacing/padding, `radius`/`corner` for `cornerRadius`. When `strict: true` and still ambiguous, skips and reports in `skippedAmbiguous`.
     - Walks `rootNode` subtree and binds unbound `SOLID` fills/strokes (`setBoundVariableForPaint`) and unbound `itemSpacing`/`padding*`/`cornerRadius` (`node.setBoundVariable`).
     - Returns `{ boundFills, boundStrokes, boundSpacing, boundRadius, skippedAmbiguous }`.
- **TDD Tests (`packages/plugin/src/__tests__/helpers.test.ts`):**
  - `[Red]` Unbound frame fill `#17664C`, text fill `#111827`, and `itemSpacing: 16` bind to matching Local Variables; already-bound properties are untouched; alias variables resolve properly; ambiguous same-hex tokens respect `strict: true`.

---

### Phase B — Token Economy & High-Fidelity Codegen Grounding (Core `figwright` Parity + Beyond)

#### Task 5.4 — Ultra-Compact Design System Map & Fast Discovery (`inspect_design_system` + `figma_status`)
- **Files:**
  - `packages/shared/src/compact-export.ts` *(new pure module)*
  - `packages/shared/src/index.ts`
  - `packages/plugin/src/code.ts`
  - `packages/plugin/src/inspectors.ts`
  - `packages/server/src/mcp.ts`
  - `packages/shared/src/__tests__/export.test.ts`
  - `packages/plugin/src/__tests__/inspectors.test.ts`
  - `packages/server/src/__tests__/mcp-tools.test.ts`
- **Design:**
  1. **`toCompactDesignSystem(snapshot: DesignSystemSnapshot): string`** in `packages/shared/src/compact-export.ts`:
     - Concise Markdown/DSL (~300–600 tokens, 60–80% smaller than raw JSON):
       - Variables grouped by collection (`col: name=#HEX | {alias -> #HEX}`).
       - Paint/Text/Effect styles on single compact lines.
       - Component Sets (`Name (id) [16 variants] props: State, Size`) & standalone components.
       - Fonts grouped by family (`IRANSansXFaNum: Regular, Medium, SemiBold, Bold`).
  2. **`inspect_design_system` upgrades** (`inspectors.ts` + `mcp.ts`):
     - Extend `format` enum: `z.enum(["figma", "compact", "dtcg"]).optional().default("figma")`.
     - Add `includeComponents?: boolean` (default `true`): when `false`, skips `page.loadAsync()` + `page.findAll()` across 50 pages for near-instant token/font discovery in huge files.
  3. **`figma_status` Selection-First & Plugin Skew Detection** (`code.ts` + `mcp.ts`):
     - Include `selection: Array<{ id, name, type, width, height }>` (capped at 20 items) and `selectionCount: number` in `figma_status` response so agents immediately know what the designer selected without scanning the document.
     - Compare connected plugin's `pluginVersion` against `MIN_COMPATIBLE_PLUGIN_VERSION` (from `@figcp/shared`); if older, append a compact `pluginSkewWarning` field recommending `figcp --setup` + plugin reload (inspired by `figwright`'s skew notice — warns loudly without disconnecting).
- **TDD Tests:**
  - `[Red]` `export.test.ts`: `toCompactDesignSystem` groups fonts by family, preserves aliases & component IDs, and shrinks byte size by `>= 60%` vs `JSON.stringify(snapshot, null, 2)`.
  - `[Red]` `inspectors.test.ts`: `handleInspectDesignSystem(api, { includeComponents: false })` never calls `page.loadAsync` or `page.findAll`.
  - `[Red]` `mcp-tools.test.ts`: `inspect_design_system` with `format: "compact"` returns Markdown; `figma_status` returns `selection`, `selectionCount`, and `pluginSkewWarning` when `pluginVersion` is stale.

#### Task 5.5 — High-Fidelity CSS Grounding + Component Dedup + Annotations in `extractDesignContextNode`
- **Files:**
  - `packages/plugin/src/gradient-angle.ts` *(new pure ES2017 helper adapted from `figwright`'s pixel-space gradient math)*
  - `packages/plugin/src/inspectors.ts`
  - `packages/shared/src/protocol.ts`
  - `packages/plugin/src/__tests__/inspectors.test.ts`
- **Design (All fields omitted at no-op defaults to keep token cost zero on plain nodes):**
  1. **Paints & Gradients**:
     - Support `SOLID` (fold `opacity < 1` into `#RRGGBBAA`, omit default `opacity: 1`), `GRADIENT_LINEAR` / `GRADIENT_RADIAL` / `GRADIENT_ANGULAR` / `GRADIENT_DIAMOND` (stops with opacity multiplied into `#RRGGBBAA` + exact aspect-ratio-corrected `cssAngle` for linear gradients), and `IMAGE` (`scaleMode`: `FILL`/`FIT`/`CROP`/`TILE`).
  2. **Geometry, Borders & Responsive Layout**:
     - Fix `layoutMode` type to include `"GRID"`.
     - Per-corner `cornerRadii: { topLeft, topRight, bottomRight, bottomLeft }` when `cornerRadius === figma.mixed` (omit when all 0).
     - Per-side `strokeWeights: { top, right, bottom, left }` when `strokeWeight === figma.mixed`, plus non-default `strokeAlign` (`INSIDE`/`OUTSIDE`), `dashPattern`, `opacity < 1`, `blendMode !== "PASS_THROUGH" && !== "NORMAL"`, `clipsContent: true`, `overflowDirection !== "NONE"`.
     - Auto Layout child fields: `layoutSizingHorizontal`, `layoutSizingVertical`, `layoutGrow` (when `> 0`), `layoutPositioning: "ABSOLUTE"`, `minWidth`/`maxWidth`/`minHeight`/`maxHeight`.
     - Omit zero-all `padding` (`{0,0,0,0}`).
  3. **Mixed-Style Text & Typography**:
     - Add non-default `textCase`, `textDecoration`, `textTruncation`, `maxLines`, `textAutoResize` (when `!== "WIDTH_AND_HEIGHT"`), `paragraphSpacing` (when `> 0`).
     - When any text property is `figma.mixed` and `node.getStyledTextSegments` exists, emit `segments[]` (`characters`, `start`, `end`, `fontFamily`, `fontWeight`, `fontSize`, `fills`, `textDecoration`, `hyperlink`).
  4. **Component Deduplication (`dedupeComponents: true`) & `componentPropertyReferences`** *(mined from `figwright`)*:
     - Track `seenMainComponentIds: Set<string>` during traversal.
     - First `INSTANCE` of a `mainComponentId` expands normally (including `componentPropertyReferences` on sublayers so codegen knows which text/layer is prop-driven).
     - Subsequent `INSTANCE`s of the same `mainComponentId` do **not** recurse into children; instead emit:
       - `deduped: true`
       - `textOverrides`: visible descendant `TEXT` `{ name, characters }` in DFS order.
       - `propertyOverrides`: only descendant visual overrides reported by `instance.overrides` (`visible`, `fills`, `strokes`, `opacity`, `cornerRadius`, `effects`).
  5. **Dev Mode Annotations & Canvas `[SPEC]` Extractor**:
     - Safely read `node.annotations` (`label` / `labelMarkdown` / pinned `properties`).
     - Detect layers named `/^\[(SPEC|NOTE|RULE|DOC)\]/i` or `/^(SPEC|NOTE|RULE):/i`, collecting text from the node and its `TEXT` descendants.
     - Return top-level `specRules: Array<{ nodeId, nodeName, source: "annotation" | "canvas-spec", text }>`.
  6. **Large-Tree Budget (`maxNodes`, default `300`) & Multi-Breakpoint Hint**:
     - Cap visited nodes at `maxNodes` (`inspect_node_bounds` & `get_design_context`). When a large root exceeds `maxNodes`, attach `truncatedByNodeBudget: true` and a compact `sections[]` outline of direct children (`id`, `name`, `width`, `height`, `childCount`) so agents drill section-by-section cleanly.
     - If selection has multiple top-level frames across width buckets (`>=1280`, `600..1279`, `<600`), emit a compact `breakpointHint`.
- **TDD Tests (`packages/plugin/src/__tests__/inspectors.test.ts`):**
  - `[Red]` `cssAngleFromGradientTransform` computes `135` on 200×200 diagonal and `165.96` on 400×100 (pinning Figma aspect-ratio math).
  - `[Red]` Mixed `TEXT` node emits `segments[]` with bold/underline spans; uniform `TEXT` omits `segments`.
  - `[Red]` Mixed `cornerRadius` emits `cornerRadii`; mixed `strokeWeight` emits `strokeWeights`; zero-all padding is omitted.
  - `[Red]` Two instances of the same `mainComponent`: 1st expands children, 2nd emits `deduped: true` + `textOverrides` + `propertyOverrides` (zero child tree repetition).
  - `[Red]` Node with `annotations` and sibling `[SPEC] Checkout Rules` frame populate top-level `specRules[]`.
  - `[Red]` Tree exceeding `maxNodes` stops cleanly and populates `sections[]`.

#### Task 5.6 — Smart Tree Pruning, FNV-1a Style Deduplication, Project Token Matching & Bulk Asset Export (`get_design_context`)
- **Files:**
  - `packages/shared/src/design-context-prune.ts` *(new pure module)*
  - `packages/shared/src/index.ts`
  - `packages/server/src/project-tokens.ts` *(new lightweight CSS/Tailwind `@theme` token scanner)*
  - `packages/server/src/mcp.ts`
  - `packages/shared/src/__tests__/design-context-prune.test.ts` *(new)*
  - `packages/server/src/__tests__/project-tokens.test.ts` *(new)*
  - `packages/server/src/__tests__/mcp-tools.test.ts`
- **Design:**
  1. **`pruneDesignContext(root, options)`** (`packages/shared/src/design-context-prune.ts`):
     - **Spec layer stripping** (`stripSpecLayers: true`): removes `[SPEC]` / `NOTE:` layers from the UI tree once hoisted into `specRules`.
     - **Single-child wrapper flattening** (`flattenWrappers: true`): unwraps `FRAME`/`GROUP` with exactly 1 child and no visual/layout/component/spec properties (`fills`, `strokes`, `effects`, `cornerRadius`, `cornerRadii`, `padding`, `itemSpacing`, `component`, `codeConnect`, `overflowDirection`).
     - **Vector Icon Collapse** (`collapseIcons: true`): collapses small (`<= 48×48`) pure-vector subtrees (`VECTOR`, `BOOLEAN_OPERATION`, `LINE`, `POLYGON`, `STAR`, `ELLIPSE`) into a single leaf with `isVectorIcon: true`, dropping deep vector path children.
     - **FNV-1a Style Deduplication** (`dedupeStyles: true`, inspired by `figwright/design-context-dedupe.ts`): hashes repeated (`count >= 2`) `fills`, `strokes`, `effects`, and typography style bundles into top-level `globalVars.styles` (`fill_<hash>`, `stroke_<hash>`, `effect_<hash>`, `text_<hash>`), replacing inline blocks with refs and guaranteeing style refs appear **before** `children` in object key order.
     - Returns `{ root, globalVars, metrics: { inlineSizeKb, prunedSizeKb, savedPercent } }`.
  2. **Lightweight `projectTokens` Auto-Matching (`packages/server/src/project-tokens.ts`)**:
     - Scans common stylesheet/theme files in `workspaceDir` (`src/**/*.{css,scss}`, `app/**/*.css`, `styles/**/*.css`, `tailwind.config.*` — bounded file count & size, ignoring `node_modules`/`.git`/`dist`) for CSS custom properties (`--color-*: #HEX`) and Tailwind `@theme` hex definitions.
     - Filters matches strictly to **unbound raw hex colors actually present in the inspected Figma tree** and attaches a compact `projectTokens: Record<string, { ref: string; ambiguousWith?: string[] }>` map to `get_design_context` output (zero noise for unused project tokens!).
  3. **Optional Bulk Icon Export (`exportAssetsDir`) on `get_design_context`**:
     - When `exportAssetsDir` is passed to `get_design_context`, automatically exports all `isVectorIcon: true` nodes (capped at e.g. 25 icons per call) as SVG to `exportAssetsDir` using the existing path-traversal-safe disk writer, and attaches `exportedAssetPath` directly onto those icon nodes!
  4. **Critical Execution Order in `packages/server/src/mcp.ts`**:
     - Step 1: `attachCodeConnect(rootNode)`
     - Step 2: If `exportUiLevelDir` → run `toUiLevelNormalizedSpec(rootNode, ...)` on the **unpruned** tree.
     - Step 3: If `prune !== false` (default `true`) → run `pruneDesignContext(rootNode)`.
     - Step 4: If `exportAssetsDir` → bulk-export detected `isVectorIcon` nodes and annotate `exportedAssetPath`.
     - Step 5: If `workspaceDir` (or cwd CSS exists) → attach compact `projectTokens` for raw hexes in the tree.
- **TDD Tests:**
  - `[Red]` `design-context-prune.test.ts`: verifies wrapper flattening, `<= 48px` vector icon collapse, `[SPEC]` stripping, FNV-1a `globalVars.styles` dedupe, style-ref-before-children key ordering, and `savedPercent > 0`.
  - `[Red]` `project-tokens.test.ts`: parses CSS `:root` and Tailwind v4 `@theme` hex vars, returns only colors used in the Figma tree, and flags `ambiguousWith` when two tokens share the same hex.
  - `[Red]` `mcp-tools.test.ts`: `get_design_context` returns pruned tree + `globalVars` + `specRules` + `projectTokens`; `prune: false` returns raw tree; `exportUiLevelDir` still writes unpruned `spec.json`; `exportAssetsDir` saves SVGs safely (rejecting path traversal).

---

### Phase C — Deterministic RTL Linter Expansion (`@figcp/linter`)

#### Task 5.7 — RTL Container Alignment & Horizontal Order Linting
- **Files:**
  - `packages/shared/src/protocol.ts` (`NodeBoundsSummary` & `NodeBoundsSummarySchema`)
  - `packages/plugin/src/inspectors.ts` (`summarizeNode` + `maxNodes` cap)
  - `packages/linter/src/rules.ts`
  - `packages/linter/src/__tests__/linter.test.ts`
- **Design:**
  1. Add optional `primaryAxisAlignItems` and `counterAxisAlignItems` to `NodeBoundsSummary` and populate them in `summarizeNode`.
  2. Add `maxNodes` parameter (default `300`) to `handleInspectNodeBounds` & `inspect_node_bounds` MCP tool so dense frames cannot flood context.
  3. Add two deterministic RTL rules to `lintNodeTree`:
     - **`rtl-container-alignment`** (`severity: "warning"`):
       - On a `VERTICAL` Auto Layout frame with direct Persian/Arabic `TEXT` children and `counterAxisAlignItems === "MIN"` → warn to use `"MAX"`.
       - On a `HORIZONTAL` Auto Layout frame with direct Persian/Arabic `TEXT` children, `primaryAxisAlignItems === "MIN"`, and `primaryAxisSizingMode === "FIXED"` (extra horizontal space) → warn to verify `"MAX"` alignment.
     - **`rtl-horizontal-order`** (`severity: "info"`):
       - On a `HORIZONTAL` Auto Layout frame containing a Persian/Arabic `TEXT` node and a small icon/vector sibling (`<= 32×32`) placed strictly to the left (`icon.x + icon.width <= text.x`) without a matching icon on the right → emit `info` advising to verify leading-icon placement (in RTL, leading icons usually sit to the right of Persian text; `helpers.fixRtlOrder()` fixes it).
- **TDD Tests (`packages/linter/src/__tests__/linter.test.ts`):**
  - `[Red]` Vertical Persian container with `counterAxisAlignItems: "MIN"` emits `rtl-container-alignment` warning; `"MAX"` emits none.
  - `[Red]` Horizontal Persian row with icon to the left of Persian text emits `rtl-horizontal-order` info; icon to the right emits none.
  - `[Red]` `inspect_node_bounds` with `maxNodes: 5` truncates cleanly without crashing linter.

---

### Phase D — Playbook, E2E Proof & Release Hygiene

#### Task 5.8 — Agent Playbook (`SKILL.md`) & Full-Stack E2E Verification
- **Files:**
  - `packages/skills/figcp/SKILL.md`
  - `tests/e2e/closed-loop.test.ts`
  - `AGENTS.md` (sync updated capabilities & constraints if needed)
- **Design:**
  1. Update `packages/skills/figcp/SKILL.md`:
     - Pipeline 1: Check `figma_status` (`selection` + skew warning), call `inspect_design_system` with `format: "compact"` (and `includeComponents: false` on huge files), author using `figcp.loadFontSmart` / `figcp.createText` / `figcp.createFrame` / `figcp.createRtlRow` / `figcp.autoBindTokens`, rely on `rollbackOnError: true`.
     - Pipeline 2: Call `get_design_context` (read `specRules`, `projectTokens`, `globalVars.styles`, `deduped` instances' `textOverrides`/`propertyOverrides`, `segments[]`), use `exportAssetsDir` or `export_node_assets` for `isVectorIcon: true` nodes.
  2. Expand `tests/e2e/closed-loop.test.ts` (real stdio MCP server ↔ `FakeFigmaPlugin`):
     - `run_figma_js` auto-rollback on error + `figcp.*` alias.
     - `inspect_design_system` with `format: "compact"` + `includeComponents: false`.
     - `get_design_context` returning `globalVars`, `specRules`, `deduped` instance overrides, `projectTokens`, and `isVectorIcon`.
     - `inspect_node_bounds` emitting `rtl-container-alignment` & `rtl-horizontal-order`.

---

## 3. Global Definition of Done (Every Task & Final Gate)

Before marking any task or Phase 5 complete:
```bash
npm run typecheck
npm test
npm run build
```
Additional release gates:
1. Verify **exact MCP tool count = 8** (zero new tools added).
2. Verify `packages/plugin/dist/code.js` size remains **< 55 KB** (zero `zod` leak, valid ES2017 QuickJS syntax).
3. Live Figma Desktop smoke check on a real Persian/RTL screen (e.g., `Nikamooz Web Design`):
   - `figma_status` shows active `selection`.
   - `inspect_design_system({ format: "compact" })` fits in < 1,000 tokens.
   - `run_figma_js` throwing mid-script leaves zero orphan layers on canvas.
   - `get_design_context` on a repeated card grid compresses payload >= 65% via component dedup + style dedup + icon collapse while preserving per-card titles and `[SPEC]` rules.
