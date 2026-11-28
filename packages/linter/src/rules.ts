import type { BoundingBox, LintIssue, NodeBoundsSummary } from "@figcp/shared";

const PERSIAN_ARABIC_LETTER_RE = /\p{Script=Arabic}/u;
const LETTER_RE = /\p{Letter}/u;
const LATIN_RE = /[A-Za-z]/;
const CONTAINER_OVERFLOW_TOLERANCE_PX = 1;
const OVERLAP_TOLERANCE_PX = 1;

function boxesOverlap(a: BoundingBox, b: BoundingBox): boolean {
  const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const yOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return xOverlap > OVERLAP_TOLERANCE_PX && yOverlap > OVERLAP_TOLERANCE_PX;
}

function childOverflowsParent(child: BoundingBox, parent: BoundingBox): boolean {
  return (
    child.x < parent.x - CONTAINER_OVERFLOW_TOLERANCE_PX ||
    child.y < parent.y - CONTAINER_OVERFLOW_TOLERANCE_PX ||
    child.x + child.width > parent.x + parent.width + CONTAINER_OVERFLOW_TOLERANCE_PX ||
    child.y + child.height > parent.y + parent.height + CONTAINER_OVERFLOW_TOLERANCE_PX
  );
}

function isVectorLike(type: string): boolean {
  return type === "VECTOR" || type === "BOOLEAN_OPERATION" || type === "LINE" || type === "STAR" || type === "POLYGON";
}

function hasBoundKey(bound: Record<string, unknown> | undefined, key: string): boolean {
  if (!bound) return false;
  const val = bound[key];
  if (Array.isArray(val)) return val.length > 0;
  return Boolean(val);
}

const PADDING_KEYS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;

export function lintNodeTree(root: NodeBoundsSummary): LintIssue[] {
  const issues: LintIssue[] = [];

  function walk(node: NodeBoundsSummary): void {
    if (node.visible === false || node.opacity === 0) return;

    // 1. Unbound solid fills / strokes on non-vector, non-mask nodes
    if (!isVectorLike(node.type) && node.isMask !== true) {
      const hasUnboundFill =
        node.unboundSolidFillCount !== undefined
          ? node.unboundSolidFillCount > 0
          : Boolean(node.hasVisibleSolidFill && !hasBoundKey(node.boundVariables, "fills"));

      if (hasUnboundFill && !node.fillStyleId) {
        issues.push({
          rule: "unbound-fill",
          severity: "warning",
          nodeId: node.id,
          nodeName: node.name,
          message: "Visible solid fill is not bound to a Color Variable or Paint Style.",
        });
      }

      const strokeVisible = node.strokeWeight === undefined || node.strokeWeight > 0;
      const hasUnboundStroke =
        node.unboundSolidStrokeCount !== undefined
          ? node.unboundSolidStrokeCount > 0
          : Boolean(node.hasVisibleSolidStroke && !hasBoundKey(node.boundVariables, "strokes"));

      if (strokeVisible && hasUnboundStroke && !node.strokeStyleId) {
        issues.push({
          rule: "unbound-stroke",
          severity: "warning",
          nodeId: node.id,
          nodeName: node.name,
          message: "Visible solid stroke is not bound to a Color Variable or Paint Style.",
        });
      }
    }

    // 2. Unbound Auto Layout spacing & padding
    if (node.layoutMode && node.layoutMode !== "NONE") {
      const flowVisibleChildren = (node.children ?? []).filter(
        (c) => c.visible !== false && c.opacity !== 0 && c.isMask !== true && c.layoutPositioning !== "ABSOLUTE",
      );
      const persianChildren = flowVisibleChildren.filter(
        (c) =>
          c.type === "TEXT" &&
          typeof c.characters === "string" &&
          Array.from(c.characters).some((char) => PERSIAN_ARABIC_LETTER_RE.test(char) && LETTER_RE.test(char)),
      );
      if (
        persianChildren.length > 0 &&
        ((node.layoutMode === "VERTICAL" && node.counterAxisAlignItems === "MIN") ||
          (node.layoutMode === "HORIZONTAL" &&
            node.primaryAxisAlignItems === "MIN" &&
            node.primaryAxisSizingMode === "FIXED"))
      ) {
        issues.push({
          rule: "rtl-container-alignment",
          severity: "warning",
          nodeId: node.id,
          nodeName: node.name,
          message: "Persian text may align to the wrong edge; verify Auto Layout alignment uses MAX for this RTL container.",
        });
      }
      if (node.layoutMode === "HORIZONTAL") {
        for (const text of persianChildren) {
          const isSmallIconNode = (c: NodeBoundsSummary): boolean =>
            (isVectorLike(c.type) || c.type === "FRAME" || c.type === "INSTANCE" || c.type === "GROUP") &&
            Boolean(c.absoluteBoundingBox) &&
            c.absoluteBoundingBox!.width <= 32 &&
            c.absoluteBoundingBox!.height <= 32;
          const icon = flowVisibleChildren.find(
            (c) =>
              c.id !== text.id &&
              isSmallIconNode(c) &&
              text.absoluteBoundingBox &&
              c.absoluteBoundingBox!.x + c.absoluteBoundingBox!.width <= text.absoluteBoundingBox.x,
          );
          const rightIcon = flowVisibleChildren.some(
            (c) =>
              c.id !== text.id &&
              isSmallIconNode(c) &&
              text.absoluteBoundingBox &&
              c.absoluteBoundingBox!.x >= text.absoluteBoundingBox.x + text.absoluteBoundingBox.width,
          );
          if (icon && !rightIcon) {
            issues.push({
              rule: "rtl-horizontal-order",
              severity: "info",
              nodeId: node.id,
              nodeName: node.name,
              message: "Small icon is left of Persian text; verify leading-icon placement for RTL (helpers.fixRtlOrder can reorder children).",
            });
            break;
          }
        }
      }
      if (typeof node.itemSpacing === "number" && node.itemSpacing > 0 && !hasBoundKey(node.boundVariables, "itemSpacing")) {
        issues.push({
          rule: "unbound-spacing",
          severity: "info",
          nodeId: node.id,
          nodeName: node.name,
          message: `Auto Layout itemSpacing (${node.itemSpacing}px) is not bound to a spacing Variable.`,
        });
      }

      const unboundPads: string[] = [];
      for (const key of PADDING_KEYS) {
        const val = node[key];
        if (typeof val === "number" && val > 0 && !hasBoundKey(node.boundVariables, key)) {
          unboundPads.push(`${key}=${val}px`);
        }
      }
      if (unboundPads.length > 0) {
        issues.push({
          rule: "unbound-spacing",
          severity: "info",
          nodeId: node.id,
          nodeName: node.name,
          message: `Auto Layout padding (${unboundPads.join(", ")}) is not bound to spacing Variables.`,
        });
      }
    }

    // 3. Persian / RTL typography checks
    if (node.type === "TEXT" && typeof node.characters === "string") {
      const hasPersian = Array.from(node.characters).some((char) =>
        PERSIAN_ARABIC_LETTER_RE.test(char) && LETTER_RE.test(char),
      );
      if (hasPersian && node.textAlignHorizontal === "LEFT") {
        issues.push({
          rule: "rtl-alignment-mismatch",
          severity: "warning",
          nodeId: node.id,
          nodeName: node.name,
          message: 'Persian/Arabic text uses textAlignHorizontal="LEFT". Set it to "RIGHT" for RTL.',
        });
      }
      if (hasPersian && LATIN_RE.test(node.characters)) {
        issues.push({
          rule: "bilingual-rtl-check",
          severity: "info",
          nodeId: node.id,
          nodeName: node.name,
          message: "Text mixes Persian and Latin characters; verify visual bidi order via screenshot.",
        });
      }
      if (hasPersian && node.fontName && typeof node.fontName === "object" && "family" in node.fontName) {
        const LATIN_ONLY_FONTS = ["inter", "roboto", "sf pro", "helvetica", "arial"];
        const fam = String((node.fontName as { family: string }).family).toLowerCase();
        if (LATIN_ONLY_FONTS.some((f) => fam.includes(f))) {
          issues.push({
            rule: "rtl-font-mismatch",
            severity: "info",
            nodeId: node.id,
            nodeName: node.name,
            message: `Font family "${(node.fontName as { family: string }).family}" may not cover Persian/Arabic glyphs; verify installed font coverage.`,
          });
        }
      }
    }

    const visibleChildren = (node.children ?? []).filter(
      (c) => c.visible !== false && c.opacity !== 0 && c.isMask !== true,
    );

    // 4. Child overflow check
    if (node.absoluteBoundingBox && !node.clipsContent) {
      for (const child of visibleChildren) {
        if (child.absoluteBoundingBox && childOverflowsParent(child.absoluteBoundingBox, node.absoluteBoundingBox)) {
          const isAbsolute = child.layoutPositioning === "ABSOLUTE";
          issues.push({
            rule: "child-overflow",
            severity: isAbsolute ? "info" : "error",
            nodeId: child.id,
            nodeName: child.name,
            message: isAbsolute
              ? `Absolute child "${child.name}" extends beyond parent "${node.name}" bounding box.`
              : `Child "${child.name}" overflows parent "${node.name}" bounding box.`,
          });
        }
      }
    }

    // 5. Sibling overlap check (for non-absolute siblings inside Auto Layout)
    if (node.layoutMode && node.layoutMode !== "NONE") {
      const flowChildren = visibleChildren.filter(
        (c) => c.layoutPositioning !== "ABSOLUTE" && c.absoluteBoundingBox,
      );
      const MAX_SIBLING_CHECK = 50;
      if (flowChildren.length > MAX_SIBLING_CHECK) {
        issues.push({
          rule: "overlap-check-truncated",
          severity: "info",
          nodeId: node.id,
          nodeName: node.name,
          message: `Sibling overlap checks were limited to the first ${MAX_SIBLING_CHECK} of ${flowChildren.length} flow children.`,
        });
      }
      const checkedChildren = flowChildren.slice(0, MAX_SIBLING_CHECK);
      const deliberateNegativeGap = typeof node.itemSpacing === "number" && node.itemSpacing < 0;
      for (let i = 0; !deliberateNegativeGap && i < checkedChildren.length; i++) {
        for (let j = i + 1; j < checkedChildren.length; j++) {
          const a = checkedChildren[i]!;
          const b = checkedChildren[j]!;
          if (boxesOverlap(a.absoluteBoundingBox!, b.absoluteBoundingBox!)) {
            issues.push({
              rule: "sibling-overlap",
              severity: "warning",
              nodeId: b.id,
              nodeName: b.name,
              message: `Sibling "${b.name}" overlaps "${a.name}" inside Auto Layout "${node.name}".`,
            });
          }
        }
      }
    }

    if (typeof node.truncatedChildrenCount === "number" && node.truncatedChildrenCount > 0) {
      issues.push({
        rule: "truncated-subtree",
        severity: "info",
        nodeId: node.id,
        nodeName: node.name,
        message: `Subtree truncated at maxDepth (${node.truncatedChildrenCount} child node(s) not inspected).`,
      });
    }

    for (const child of node.children ?? []) {
      if (child.visible !== false && child.opacity !== 0) {
        walk(child);
      }
    }
  }

  walk(root);
  return issues;
}
