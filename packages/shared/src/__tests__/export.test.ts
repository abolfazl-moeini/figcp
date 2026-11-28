import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toDtcgTokens } from "../dtcg-export.ts";
import { toCompactDesignSystem } from "../compact-export.ts";
import type { DesignSystemSnapshot } from "../protocol.ts";
import { DesignContextNodeSchema } from "../protocol.ts";
import {
  buildNormalizedSpecFromNodes,
  buildSelectorMap,
  extractSelectorMapFromTree,
  toUiLevelNormalizedSpec,
  type DesignContextNode,
} from "../ui-level-export.ts";

describe("DTCG & ui-level Cross-Contract Exporters", () => {
  it("prints a compact design-system map with grouped font families", () => {
    const snapshot:DesignSystemSnapshot={fileName:"File",currentPage:"Page",variableCollections:[{id:"c",name:"Colors",modes:[],variables:[{id:"v",name:"surface/card",resolvedType:"COLOR",valuesByMode:{m:"#ffffff"}}]}],styles:{paint:[],text:[],effect:[]},componentSets:[{id:"set",name:"Button",pageName:"Components",variantCount:4,properties:{}}],components:[],fonts:[{family:"IRANSansXFaNum",style:"Regular"},{family:"IRANSansXFaNum",style:"Bold"}]};
    const compact=toCompactDesignSystem(snapshot);
    assert.match(compact,/col Colors: surface\/card=#ffffff/);assert.match(compact,/set Button \(set\) \[4\]/);assert.match(compact,/font IRANSansXFaNum: Regular, Bold/);
    assert.ok(Buffer.byteLength(compact,"utf8")<=Buffer.byteLength(JSON.stringify(snapshot,null,2),"utf8")*0.4);
  });
  it("converts DesignSystemSnapshot to standard W3C DTCG tokens", () => {
    const mockSnapshot: DesignSystemSnapshot = {
      fileName: "Test DS",
      currentPage: "Tokens",
      variableCollections: [
        {
          id: "col1",
          name: "Colors",
          modes: [{ modeId: "m1", name: "Default" }],
          variables: [
            {
              id: "v1",
              name: "brand/primary",
              resolvedType: "COLOR",
              valuesByMode: { m1: "#3b82f6" },
            },
            {
              id: "v2",
              name: "spacing/md",
              resolvedType: "FLOAT",
              valuesByMode: { m1: 16 },
            },
            {
              id: "v3",
              name: "border/focus",
              resolvedType: "COLOR",
              valuesByMode: { m1: '{brand/primary} = "#3b82f6"' },
            },
          ],
        },
      ],
      styles: {
        paint: [{ id: "p1", name: "surface/card", hex: "#ffffff" }],
        text: [
          {
            id: "t1",
            name: "heading/h1",
            fontName: { family: "IRANSansXFaNum", style: "Bold" },
            fontSize: 24,
          },
        ],
        effect: [{ id: "e1", name: "shadow/sm", type: "DROP_SHADOW", colorHex: "#000000", radius: 4, offset: { x: 0, y: 2 } }],
      },
      componentSets: [],
    };

    const tokens = toDtcgTokens(mockSnapshot);
    const colors = tokens["Colors"] as Record<string, any>;
    assert.ok(colors);
    assert.deepEqual(colors["brand"]?.["primary"], { $type: "color", $value: "#3b82f6" });
    assert.deepEqual(colors["spacing"]?.["md"], { $type: "dimension", $value: "16px" });
    assert.deepEqual(colors["border"]?.["focus"], { $type: "color", $value: "{Colors.brand.primary}" });

    const paintGroup = tokens["colorStyles"] as Record<string, any>;
    assert.deepEqual(paintGroup?.["surface.card"], { $type: "color", $value: "#ffffff" });

    const textGroup = tokens["textStyles"] as Record<string, any>;
    assert.deepEqual(textGroup?.["heading.h1"], {
      $type: "typography",
      $value: {
        fontFamily: "IRANSansXFaNum",
        fontWeight: "Bold",
        fontSize: "24px",
      },
    });

    const effectGroup = tokens["effectStyles"] as Record<string, any>;
    assert.equal(effectGroup?.["shadow.sm"]?.["$type"], "shadow");
  });

  it("converts DesignContextNode into flat ui-level NormalizedSpec matching ui-level schema", () => {
    const root: DesignContextNode = {
      id: "10:1",
      name: "Search Card",
      type: "FRAME",
      rect: { x: 50, y: 100, width: 360, height: 120 },
      layoutMode: "HORIZONTAL",
      itemSpacing: 12,
      padding: { top: 16, right: 20, bottom: 16, left: 20 },
      cornerRadius: 12,
      fills: [{ hex: "#ffffff" }],
      strokes: [{ hex: "#e2e8f0", width: 1 }],
      children: [
        {
          id: "10:2",
          name: "Search Input",
          type: "TEXT",
          rect: { x: 70, y: 116, width: 280, height: 32 },
          typography: {
            characters: "جستجو در سامانه...",
            fontFamily: "IRANSansXFaNum",
            fontWeight: "Regular",
            fontSize: 14,
            lineHeight: 20,
            textAlign: "RIGHT",
          },
          fills: [{ hex: "#1e293b" }],
        },
      ],
    };

    const spec = toUiLevelNormalizedSpec(root, 1440, 900, {
      deviceScaleFactor: 2,
      imagePath: "reference.png",
    });
    assert.equal(spec.adapter, "figma");
    assert.deepEqual(spec.viewport, { width: 1440, height: 900, deviceScaleFactor: 2 });
    assert.equal(spec.imagePath, "reference.png");
    assert.equal(spec.nodes.length, 2);

    const elem = spec.nodes[0]!;
    assert.equal(elem.id, "10:1");
    assert.equal(elem.figmaId, "10:1");
    assert.equal(elem.selector, '[data-figma-id="10:1"]');
    assert.equal(elem.styles.display, "flex");
    assert.equal(elem.styles.flexDirection, "row");
    assert.equal(elem.styles.columnGap, 12);
    assert.equal(elem.styles.paddingTop, 16);
    assert.equal(elem.styles.paddingLeft, 20);
    assert.equal(elem.styles.backgroundColor, "#ffffff");
    assert.equal(elem.styles.borderTopLeftRadius, 12);
    assert.equal(elem.styles.borderTopWidth, 1);

    const child = spec.nodes[1]!;
    assert.equal(child.id, "10:2");
    assert.equal(child.figmaId, "10:2");
    assert.equal(child.direction, "rtl");
    assert.equal(child.text, "جستجو در سامانه...");
    assert.equal(child.styles.fontFamily, "IRANSansXFaNum");
    assert.equal(child.styles.fontSize, 14);
    assert.equal(child.styles.fontWeight, 400);
    assert.equal(child.styles.lineHeight, 20);
    assert.equal(child.styles.color, "#1e293b");
    assert.deepEqual(child.rect, { x: 20, y: 16, width: 280, height: 32 });
  });

  it("accepts Grid context without exporting it as column flex", () => {
    const grid: DesignContextNode = {
      id: "grid", name: "Grid", type: "FRAME",
      rect: { x: 0, y: 0, width: 100, height: 100 }, layoutMode: "GRID",
    };
    assert.equal(DesignContextNodeSchema.safeParse(grid).success, true);
    const spec = toUiLevelNormalizedSpec(grid);
    assert.equal(spec.nodes[0]?.styles.display, undefined);
  });

  it("infers text direction from script and maps spaced weights and percent tracking", () => {
    const root: DesignContextNode = {
      id: "root", name: "Root", type: "FRAME", rect: { x: 0, y: 0, width: 300, height: 100 },
      children: [
        { id: "en", name: "English", type: "TEXT", rect: { x: 0, y: 0, width: 100, height: 20 }, typography: { characters: "Hello", textAlign: "RIGHT", fontWeight: "Extra Light", fontSize: 20, letterSpacing: "10%" } },
        { id: "fa", name: "Persian", type: "TEXT", rect: { x: 0, y: 30, width: 100, height: 20 }, typography: { characters: "سلام", textAlign: "CENTER", fontWeight: "Semi Bold", fontSize: 20, letterSpacing: "-5%" } },
        { id: "mixed", name: "Mixed", type: "TEXT", rect: { x: 0, y: 60, width: 100, height: 20 }, typography: { characters: "سلام hello", textAlign: "RIGHT", fontFamily: "'__Vazirmatn_a1b2c3', sans-serif" } },
      ],
    };
    const spec = toUiLevelNormalizedSpec(root);
    assert.equal(spec.nodes[1]?.direction, "ltr");
    assert.equal(spec.nodes[1]?.styles.fontWeight, 200);
    assert.equal(spec.nodes[1]?.styles.letterSpacing, 2);
    assert.equal(spec.nodes[2]?.direction, "rtl");
    assert.equal(spec.nodes[2]?.styles.fontWeight, 600);
    assert.equal(spec.nodes[2]?.styles.letterSpacing, -1);
    assert.equal(spec.nodes[3]?.direction, undefined);
    assert.equal(spec.nodes[3]?.styles.fontFamily, "Vazirmatn");
  });

  it("builds NormalizedSpec from raw nodes and builds/extracts selectorMaps", () => {
    const spec = buildNormalizedSpecFromNodes([
      { id: "1927:3770", selector: ".nik-syllabus-list", rect: { x: "bad" as any, y: 10, width: 720, height: 580 } },
    ]);
    assert.equal(spec.adapter, "figma");
    assert.deepEqual(spec.nodes[0]?.rect, { x: 0, y: 10, width: 720, height: 580 });

    const selMap = buildSelectorMap(
      { Hero: { file: "index.html", selector: ".nik-hero" }, Card: { file: "index.html" } },
      { Card: ".custom-card", Extra: ".extra" },
    );
    assert.deepEqual(selMap, { Hero: ".nik-hero", Card: ".custom-card", Extra: ".extra" });

    // Top-level component literally named "components" must not be mistaken for a wrapper
    const literalComponents = buildSelectorMap({
      components: { file: "src/components.tsx", selector: ".cmp" },
      Button: { file: "src/btn.tsx", selector: ".btn" },
    });
    assert.deepEqual(literalComponents, { components: ".cmp", Button: ".btn" });

    const tree: DesignContextNode = {
      id: "1:1",
      name: "Hero",
      type: "FRAME",
      rect: { x: 0, y: 0, width: 100, height: 100 },
      codeConnect: { file: "index.html", selector: ".nik-hero" },
    };
    assert.deepEqual(extractSelectorMapFromTree(tree), { ".nik-hero": "1:1" });
  });
});
