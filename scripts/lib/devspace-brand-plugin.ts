import { parseSync } from "vite-plus";

import { hasUpstreamBrand } from "../../packages/shared/src/devspaceBrand.ts";

interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const brandModule = new URL("../../packages/shared/src/devspaceBrand.ts", import.meta.url);
const helper = "__devspaceBrandText";

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function templateText(node: AstNode): string {
  const quasis = node.quasis as AstNode[];
  return quasis
    .map((quasi) => {
      const value = quasi.value as { cooked: string | null; raw: string };
      return value.cooked ?? value.raw;
    })
    .join(" ");
}

/** Rewrites application-owned copy after translation hashes have been generated. */
export function transformDevspaceBrand(code: string, id: string) {
  const file = id.split("?")[0]!;
  if (!code.includes("T3")) return null;
  const translation = /\/i18n\/translations\/[^/]+\.json$/.test(file);
  if (
    (!translation && !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)) ||
    file.includes("/node_modules/") ||
    !/\/(?:apps\/(?:web|server|desktop)|packages)\//.test(file) ||
    /\/(?:devspace|devspaceBrand)(?:\/|\.ts$)/.test(file) ||
    /\.(?:test|spec|stories)\.[^.]+$/.test(file) ||
    file.endsWith("/apps/web/src/branding.ts") ||
    file.endsWith("/apps/desktop/src/app/DesktopEnvironment.ts")
  ) {
    return null;
  }
  if (id.includes("?commonjs") || id.includes("?raw") || id.includes("?url")) return null;
  if (translation && code.trimStart().startsWith("{")) {
    code = "export default " + code + ";";
  }

  const lang = file.endsWith(".tsx")
    ? "tsx"
    : file.endsWith(".ts") || file.endsWith(".mts") || file.endsWith(".cts")
      ? "ts"
      : file.endsWith(".jsx")
        ? "jsx"
        : "js";
  const parsed = parseSync(file, code, { lang });
  if (parsed.errors.length > 0) return null;
  const program = parsed.program as unknown as AstNode;
  const edits: Edit[] = [];

  const wrap = (node: AstNode) => {
    edits.push({ start: node.start, end: node.start, text: helper + "(" });
    edits.push({ start: node.end, end: node.end, text: ")" });
  };

  function visit(node: AstNode, parent: AstNode | null, key: string): void {
    if (
      node.type.startsWith("TS") &&
      node.type !== "TSAsExpression" &&
      node.type !== "TSSatisfiesExpression" &&
      node.type !== "TSNonNullExpression" &&
      node.type !== "TSParenthesizedExpression"
    ) {
      // Type-only positions cannot contain runtime calls.
      if (
        node.type === "TSLiteralType" ||
        node.type === "TSEnumMember" ||
        node.type === "TSModuleDeclaration" ||
        node.type === "TSExternalModuleReference" ||
        node.type.endsWith("Type")
      ) {
        return;
      }
    }
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      (node.type === "ExportNamedDeclaration" && node.source) ||
      (node.type === "ImportExpression" && key === "source")
    ) {
      return;
    }

    if (node.type === "Literal" && typeof node.value === "string") {
      if (!hasUpstreamBrand(node.value)) return;
      if (parent !== null) {
        if (
          ((parent.type === "Property" ||
            parent.type === "PropertyDefinition" ||
            parent.type === "MethodDefinition" ||
            parent.type === "TSPropertySignature") &&
            key === "key" &&
            parent.computed !== true) ||
          parent.type === "ExpressionStatement" ||
          parent.type === "ImportExpression" ||
          parent.type === "ExportSpecifier" ||
          parent.type === "ImportSpecifier"
        ) {
          return;
        }
        if (parent.type === "JSXAttribute") {
          edits.push({
            start: node.start,
            end: node.end,
            text: "{" + helper + "(" + JSON.stringify(node.value) + ")}",
          });
          return;
        }
      }
      wrap(node);
      return;
    }

    if (node.type === "JSXText") {
      const raw = code.slice(node.start, node.end);
      if (!hasUpstreamBrand(raw)) return;
      // Keep the original whitespace handling of JSX by replacing only the brand occurrences.
      const pattern = /T3(?:[ -](?:Code|Connect|Chat))?(?![A-Za-z0-9_])/g;
      for (const match of raw.matchAll(pattern)) {
        const offset = match.index;
        if (offset > 0 && /[A-Za-z0-9_]/.test(raw.charAt(offset - 1))) continue;
        if (!hasUpstreamBrand(match[0])) continue;
        edits.push({
          start: node.start + offset,
          end: node.start + offset + match[0].length,
          text: "{" + helper + "(" + JSON.stringify(match[0]) + ")}",
        });
      }
      return;
    }

    if (node.type === "TaggedTemplateExpression") {
      const quasi = node.quasi as AstNode;
      const tag = node.tag as AstNode;
      visit(tag, node, "tag");
      for (const expression of quasi.expressions as AstNode[])
        visit(expression, quasi, "expressions");
      if (hasUpstreamBrand(templateText(quasi))) wrap(node);
      return;
    }

    if (node.type === "TemplateLiteral") {
      for (const expression of node.expressions as AstNode[])
        visit(expression, node, "expressions");
      if (hasUpstreamBrand(templateText(node))) wrap(node);
      return;
    }

    for (const [childKey, child] of Object.entries(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) visit(item, node, childKey);
      } else if (isNode(child)) {
        visit(child, node, childKey);
      }
    }
  }

  visit(program, null, "");
  if (edits.length === 0) return null;

  // Insert the import after any hashbang and directive prologue.
  const body = program.body as AstNode[];
  let insertAt = 0;
  if (code.startsWith("#!")) {
    const newline = code.indexOf("\n");
    insertAt = newline === -1 ? code.length : newline + 1;
  }
  for (const statement of body) {
    if (statement.type === "ExpressionStatement" && typeof statement.directive === "string") {
      insertAt = statement.end;
    } else {
      break;
    }
  }
  const specifier = decodeURIComponent(brandModule.pathname);
  edits.push({
    start: insertAt,
    end: insertAt,
    text: "\nimport { brandText as " + helper + " } from " + JSON.stringify(specifier) + ";\n",
  });

  // Apply from the end. For insertions at the same position, preserve nesting.
  const ordered = edits
    .map((edit, index) => ({ ...edit, index }))
    .sort((a, b) => b.start - a.start || b.end - a.end || b.index - a.index);
  let output = code;
  for (const edit of ordered) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }
  return { code: output, map: null };
}

export function devspaceBrandPlugin() {
  return {
    name: "devspace:brand",
    enforce: "post" as const,
    transform: {
      order: "post" as const,
      handler(code: string, id: string) {
        return transformDevspaceBrand(code, id);
      },
    },
  };
}
