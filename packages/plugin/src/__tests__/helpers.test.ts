import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPluginHelpers, hexToRgb, hexToRgba } from "../helpers.ts";

describe("plugin helpers", () => {
  it("converts hex and hex+alpha colors accurately", () => {
    const rgb = hexToRgb("#3B82F6");
    assert.ok(Math.abs(rgb.r - 59 / 255) < 1e-6);
    assert.ok(Math.abs(rgb.g - 130 / 255) < 1e-6);
    assert.ok(Math.abs(rgb.b - 246 / 255) < 1e-6);

    const rgba = hexToRgba("#3B82F680");
    assert.ok(Math.abs(rgba.a - 128 / 255) < 1e-6);

    assert.throws(() => hexToRgb("#12345678"), /Invalid hex color/);
    assert.throws(() => hexToRgba("#12345"), /Invalid hex color/);
  });

  it("resolves smart fonts and creates RTL helpers", async () => {
    const loaded: string[]=[];
    const parent:any={children:[],appendChild(n:any){this.children.push(n);n.parent=this;}};
    const api:any={createText:()=>({}),createFrame:()=>({width:0,height:0,resize(w:number,h:number){this.width=w;this.height=h;},children:[] as any[],appendChild(n:any){this.children.push(n);},insertChild(i:number,n:any){const old=this.children.indexOf(n);if(old>=0)this.children.splice(old,1);this.children.splice(i,0,n);}}),loadFontAsync:async(f:any)=>{loaded.push(f.style);},listAvailableFontsAsync:async()=>[{fontName:{family:"IRANSansXFaNum",style:"SemiBold"}},{fontName:{family:"IRANSansXFaNum",style:"Bold"}}],variables:{getLocalVariableCollectionsAsync:async()=>[],getLocalVariablesAsync:async()=>[],setBoundVariableForPaint:(p:any)=>p},currentPage:{selection:[]},viewport:{scrollAndZoomIntoView(){}}};
    const h=createPluginHelpers(api);
    const font=await h.loadFontSmart("IRANSansXFaNum","Semi Bold");
    assert.equal(font.style,"SemiBold"); assert.equal(font.fallbackUsed,false);
    const text=await h.createText(parent,"جستجو",{fontFamily:"IRANSansXFaNum"});
    assert.equal(text.textAlignHorizontal,"RIGHT");
    const row:any=h.createRtlRow(parent); row.appendChild({name:"title"});row.appendChild({name:"icon"});
    h.fixRtlOrder(row);assert.equal(row.children[0]?.name,"icon");
  });

  it("auto-binds fill and spacing values from local variables", async () => {
    const variable:any={id:"v1",name:"surface/card",valuesByMode:{m:{r:23/255,g:102/255,b:76/255,a:1}}};
    const strokeVar:any={id:"v_stroke",name:"border/default",valuesByMode:{m:{r:1,g:0,b:0,a:1}}};
    const aliasVar:any={id:"v_alias",name:"space/card-gap",variableCollectionId:"c_sem",valuesByMode:{m:{type:"VARIABLE_ALIAS",id:"v2"}}};
    const spacing:any={id:"v2",name:"space/md",variableCollectionId:"c_prim",valuesByMode:{m:16}};
    const zeroVar:any={id:"v_zero",name:"space/zero",variableCollectionId:"c_sem",valuesByMode:{m:0}};
    let bound=0;
    const root:any={
      type:"FRAME",
      name:"card",
      layoutMode:"HORIZONTAL",
      fills:[{type:"SOLID",color:{r:23/255,g:102/255,b:76/255}}],
      strokes:[{type:"SOLID",color:{r:1,g:0,b:0}}],
      itemSpacing:16,
      paddingTop:0,
      cornerRadius:0,
      boundVariables:{fills:[],strokes:[]},
      setBoundVariable:(field:string,variable:any)=>{if(field==="itemSpacing"){bound++;root.boundVariables.itemSpacing=variable;} else assert.fail(`Unexpected bind on ${field}`);},
      children:[],
    };
    const api:any={
      loadFontAsync:async()=>{},
      listAvailableFontsAsync:async()=>[],
      variables:{
        getLocalVariableCollectionsAsync:async()=>[{id:"c_sem",name:"Semantic"},{id:"c_prim",name:"Primitives"}],
        getLocalVariablesAsync:async()=>[variable,strokeVar,aliasVar,spacing,zeroVar],
        setBoundVariableForPaint:(p:any)=>{bound++;return {...p,bound:true};},
      },
      currentPage:{selection:[]},
      viewport:{scrollAndZoomIntoView(){}},
    };
    const result=await createPluginHelpers(api).autoBindTokens(root,{collectionHint:"Semantic"});
    assert.equal(result.boundSpacing,1);
    assert.equal(bound,1);

    const fullResult=await createPluginHelpers(api).autoBindTokens(root);
    assert.equal(fullResult.boundFills,1);
    assert.equal(fullResult.boundStrokes,1);
    assert.equal(bound,3);
  });

  it("loads font BEFORE setting text characters in setTextSafe", async () => {
    const order: string[] = [];
    const helpers = createPluginHelpers({
      loadFontAsync: async () => {
        order.push("loadFontAsync");
      },
      listAvailableFontsAsync: async () => [],
      variables: {
        getLocalVariableCollectionsAsync: async () => [],
        getLocalVariablesAsync: async () => [],
        setBoundVariableForPaint: (p) => p,
      },
      currentPage: { selection: [] },
      viewport: { scrollAndZoomIntoView: () => {} },
    });

    const textNode = {
      fontName: { family: "Inter", style: "Regular" },
      _chars: "",
      get characters() {
        return this._chars;
      },
      set characters(v: string) {
        order.push("setCharacters");
        this._chars = v;
      },
    };

    await helpers.setTextSafe(textNode, "سلام", { family: "IRANSansXFaNum", style: "Regular" });
    assert.deepEqual(order, ["loadFontAsync", "setCharacters"]);
    assert.equal(textNode.characters, "سلام");
  });

  it("calls resize BEFORE applying Auto Layout sizing modes", () => {
    const order: string[] = [];
    const helpers = createPluginHelpers({
      loadFontAsync: async () => {},
      listAvailableFontsAsync: async () => [],
      variables: {
        getLocalVariableCollectionsAsync: async () => [],
        getLocalVariablesAsync: async () => [],
        setBoundVariableForPaint: (p) => p,
      },
      currentPage: { selection: [] },
      viewport: { scrollAndZoomIntoView: () => {} },
    });

    const frame = {
      _p: "FIXED" as "FIXED" | "AUTO",
      _c: "FIXED" as "FIXED" | "AUTO",
      resize: () => {
        order.push("resize");
        frame._p = "FIXED";
        frame._c = "FIXED";
      },
      get primaryAxisSizingMode() {
        return this._p;
      },
      set primaryAxisSizingMode(v: "FIXED" | "AUTO") {
        order.push(`primary:${v}`);
        this._p = v;
      },
      get counterAxisSizingMode() {
        return this._c;
      },
      set counterAxisSizingMode(v: "FIXED" | "AUTO") {
        order.push(`counter:${v}`);
        this._c = v;
      },
    };

    helpers.resizeFrameSafe(frame, 340, 44, { primary: "AUTO", counter: "FIXED" });
    assert.deepEqual(order, ["resize", "primary:AUTO", "counter:FIXED"]);
    assert.equal(frame.primaryAxisSizingMode, "AUTO");
  });

  it("returns font suggestions when loadFontSafe fails", async () => {
    const helpers = createPluginHelpers({
      loadFontAsync: async () => {
        throw new Error("Font not found");
      },
      listAvailableFontsAsync: async () => [
        { fontName: { family: "IRANSansXFaNum", style: "Medium" } },
        { fontName: { family: "Inter", style: "Regular" } },
      ],
      variables: {
        getLocalVariableCollectionsAsync: async () => [],
        getLocalVariablesAsync: async () => [],
        setBoundVariableForPaint: (p) => p,
      },
      currentPage: { selection: [] },
      viewport: { scrollAndZoomIntoView: () => {} },
    });

    const res = await helpers.loadFontSafe({ family: "IRANSansXFaNum", style: "Regular" });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.suggestions.length, 1);
      assert.equal(res.suggestions[0]?.family, "IRANSansXFaNum");
    }
  });

  it("guards resizeFrameSafe on layoutMode NONE without setting sizing modes", () => {
    const order: string[] = [];
    const helpers = createPluginHelpers({
      loadFontAsync: async () => {},
      listAvailableFontsAsync: async () => [],
      variables: {
        getLocalVariableCollectionsAsync: async () => [],
        getLocalVariablesAsync: async () => [],
        setBoundVariableForPaint: (p) => p,
      },
      currentPage: { selection: [] },
      viewport: { scrollAndZoomIntoView: () => {} },
    });

    const frame = {
      layoutMode: "NONE" as const,
      resize: (w: number, h: number) => {
        order.push(`resize:${w}x${h}`);
      },
      set primaryAxisSizingMode(_: any) {
        order.push("trap:primary");
      },
      set counterAxisSizingMode(_: any) {
        order.push("trap:counter");
      },
    };

    helpers.resizeFrameSafe(frame, 200, 100, { primary: "AUTO", counter: "FIXED" });
    assert.deepEqual(order, ["resize:200x100"]);
  });

  it("enforces strict requireFont preflight", async () => {
    const helpers = createPluginHelpers({
      loadFontAsync: async () => {},
      listAvailableFontsAsync: async () => [
        { fontName: { family: "IRANSansXFaNum", style: "Regular" } },
        { fontName: { family: "IRANSansXFaNum", style: "Bold" } },
      ],
      variables: {
        getLocalVariableCollectionsAsync: async () => [],
        getLocalVariablesAsync: async () => [],
        setBoundVariableForPaint: (p) => p,
      },
      currentPage: { selection: [] },
      viewport: { scrollAndZoomIntoView: () => {} },
    });

    // Exact match succeeds
    await helpers.requireFont({ family: "IRANSansXFaNum", style: "Bold" });

    // Missing family throws
    await assert.rejects(
      helpers.requireFont({ family: "NonExistentFont", style: "Regular" }),
      /Font family "NonExistentFont" is not installed/,
    );

    // Missing style throws with list of available styles
    await assert.rejects(
      helpers.requireFont({ family: "IRANSansXFaNum", style: "Black" }),
      /Font style "Black" not found.*Available installed styles: "Regular", "Bold"/,
    );
  });

  it("binds Variable objects (not string IDs), creates variables, and applies text styles", async () => {
    const varObj = { id: "v_1", name: "gap/sm", variableCollectionId: "c_1", setValueForMode: () => {} };
    const boundCalls: Array<{ field: string; variable: unknown }> = [];
    let appliedStyleId = "";

    const helpers = createPluginHelpers({
      loadFontAsync: async () => {},
      listAvailableFontsAsync: async () => [],
      getLocalTextStylesAsync: async () => [{ id: "ts_1", name: "Body/Regular" }],
      variables: {
        getLocalVariableCollectionsAsync: async () => [{ id: "c_1", name: "Tokens" }],
        getLocalVariablesAsync: async () => [varObj],
        getVariableByIdAsync: async (id: string) => (id === "v_1" ? (varObj as unknown as Variable) : null),
        createVariableCollection: (name: string) => ({ id: "c_new", name, modes: [{ modeId: "m1", name: "Mode 1" }] }),
        createVariable: (name: string) => ({ id: "v_new", name, setValueForMode: () => {} }) as unknown as Variable,
        setBoundVariableForPaint: (p) => p,
      },
      currentPage: { selection: [] },
      viewport: { scrollAndZoomIntoView: () => {} },
    });

    const node = {
      setBoundVariable: (field: string, variable: Variable | null) => {
        boundCalls.push({ field, variable });
      },
    };

    await helpers.bindVariable(node, "itemSpacing", varObj as unknown as Variable);
    await helpers.bindVariable(node, "paddingTop", "v_1");
    assert.equal(boundCalls[0]?.variable, varObj);
    assert.equal(boundCalls[1]?.variable, varObj);

    const existingVar = await helpers.getOrCreateVariable("Tokens", "gap/sm", "FLOAT", 8);
    assert.equal((existingVar as unknown as { id: string }).id, "v_1");

    const newVar = await helpers.getOrCreateVariable("NewCol", "brand/accent", "COLOR", "#ff0000");
    assert.equal((newVar as unknown as { id: string }).id, "v_new");

    const textNode = {
      setTextStyleIdAsync: async (id: string) => {
        appliedStyleId = id;
      },
    };
    const ok = await helpers.setTextStyleSafe(textNode, "Regular");
    assert.equal(ok, true);
    assert.equal(appliedStyleId, "ts_1");
  });
});
