import type { DesignSystemSnapshot } from "./protocol.ts";

export function toCompactDesignSystem(snapshot: DesignSystemSnapshot): string {
  const lines = [`# ${snapshot.fileName} · ${snapshot.currentPage}`];
  for (const collection of snapshot.variableCollections) {
    const vars = collection.variables.map((v) => {
      const value = Object.values(v.valuesByMode)[0];
      return `${v.name}=${typeof value === "string" ? value : JSON.stringify(value)}`;
    });
    if (vars.length) lines.push(`col ${collection.name}: ${vars.join(" | ")}`);
  }
  if (snapshot.styles.paint.length) {
    lines.push(`paint: ${snapshot.styles.paint.map((s) => `${s.name}${s.hex ? `=${s.hex}` : ""}`).join(" | ")}`);
  }
  if (snapshot.styles.text.length) {
    lines.push(
      `text: ${snapshot.styles.text
        .map((s) => {
          const meta = [s.fontName ? `${s.fontName.family} ${s.fontName.style}` : "", s.fontSize ? `${s.fontSize}px` : ""]
            .filter(Boolean)
            .join(" ");
          return meta ? `${s.name}=${meta}` : s.name;
        })
        .join(" | ")}`,
    );
  }
  if (snapshot.styles.effect.length) {
    lines.push(
      `effect: ${snapshot.styles.effect
        .map((s) => {
          const meta = [s.type ?? "", s.radius !== undefined ? `r=${s.radius}` : "", s.colorHex ?? ""]
            .filter(Boolean)
            .join(" ");
          return meta ? `${s.name}=${meta}` : s.name;
        })
        .join(" | ")}`,
    );
  }
  for (const set of snapshot.componentSets) {
    const propNames = Object.keys(set.properties ?? {});
    lines.push(`set ${set.name} (${set.id}) [${set.variantCount}]${propNames.length ? ` props: ${propNames.join(", ")}` : ""}`);
  }
  for (const component of snapshot.components ?? []) lines.push(`component ${component.name} (${component.id})`);
  const fonts = new Map<string, string[]>();
  for (const font of snapshot.fonts ?? []) fonts.set(font.family, [...(fonts.get(font.family) ?? []), font.style]);
  for (const [family, styles] of fonts) lines.push(`font ${family}: ${[...new Set(styles)].join(", ")}`);
  return lines.join("\n");
}
