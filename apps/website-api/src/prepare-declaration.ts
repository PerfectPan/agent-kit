import { resolve } from "node:path";

import ts from "typescript";

import { optionsExport, type ParameterRef, typeLiteralBody } from "./declaration-types.ts";

// This package's `typescript` dependency is the compiler API (catalog `typescript6`).
// Catalog TypeScript 7 only exports a version from its package root.

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function leadingDoc(node: ts.Node, file: ts.SourceFile): string | undefined {
  const docs = ts
    .getJSDocCommentsAndTags(node)
    .filter((tag) => ts.isJSDoc(tag))
    .map((tag) => tag.getText(file));
  return docs.length > 0 ? docs.join("\n") : undefined;
}

function isExported(node: ts.Declaration): boolean {
  return (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;
}

function applyEdits(source: string, edits: readonly Edit[]): string {
  const ordered = [...edits].sort((left, right) => right.start - left.start);
  let next = source;
  let floor = source.length;
  for (const edit of ordered) {
    if (edit.end > floor) {
      throw new Error("Overlapping edits while preparing a declaration entry");
    }
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
    floor = edit.start;
  }
  return next;
}

function ensureProviderName(source: string): string {
  if (!/\bProvider\b/.test(source)) {
    return source;
  }
  if (/\b(?:interface|type|class)\s+Provider\b/.test(source) || /\bas Provider\b/.test(source)) {
    return source;
  }
  const match = /import\s*\{([^}]+)\}\s*from\s*"([^"]*types-[^"]+\.js)"/.exec(source);
  if (!match) {
    throw new Error("Prepared declaration names Provider, but this entry does not import it or declare it");
  }
  const specifiers = match[1] ?? "";
  const from = match[2] ?? "";
  const replaced = `import { t as Provider,${specifiers}} from "${from}"`;
  return source.slice(0, match.index) + replaced + source.slice(match.index + match[0].length);
}

function optionsInterfaceName(functionName: string): string {
  return `${functionName.slice(0, 1).toUpperCase()}${functionName.slice(1)}Options`;
}

function parametersRef(type: ts.TypeNode): ParameterRef | undefined {
  if (!ts.isIndexedAccessTypeNode(type) || !ts.isTypeReferenceNode(type.objectType)) {
    return undefined;
  }
  if (!ts.isIdentifier(type.objectType.typeName) || type.objectType.typeName.text !== "Parameters") {
    return undefined;
  }
  const query = type.objectType.typeArguments?.[0];
  if (!query || !ts.isTypeQueryNode(query) || !ts.isIdentifier(query.exprName)) {
    return undefined;
  }
  if (!ts.isLiteralTypeNode(type.indexType) || !ts.isNumericLiteral(type.indexType.literal)) {
    return undefined;
  }
  return { fn: query.exprName.text, index: Number(type.indexType.literal.text) };
}

function providerOptionsRef(type: ts.TypeNode): ParameterRef | undefined {
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeName.text !== "ProviderOptions") {
    return undefined;
  }
  const argument = type.typeArguments?.[0];
  if (!argument) {
    return undefined;
  }
  return parametersRef(argument);
}

function isInlineOptions(parameter: ts.ParameterDeclaration): boolean {
  if (!parameter.type || !ts.isIdentifier(parameter.name) || parameter.name.text !== "options") {
    return false;
  }
  return providerOptionsRef(parameter.type) !== undefined || ts.isTypeLiteralNode(parameter.type);
}

function functionPrefix(
  statement: ts.FunctionDeclaration,
  name: string,
  functions: ReadonlyMap<string, ts.FunctionDeclaration>,
  interfaces: ReadonlyMap<string, ts.InterfaceDeclaration>,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>,
  names: ReadonlySet<string>,
  file: ts.SourceFile
): string | undefined {
  const parts: string[] = [];
  for (const parameter of statement.parameters) {
    if (!parameter.type || !isInlineOptions(parameter) || names.has(optionsInterfaceName(name))) {
      continue;
    }
    const interfaceName = optionsInterfaceName(name);
    const ref = providerOptionsRef(parameter.type);
    if (ref) {
      parts.push(`${optionsExport(interfaceName, ref, functions, interfaces, aliases, file)}\n`);
    } else if (ts.isTypeLiteralNode(parameter.type)) {
      parts.push(`export interface ${interfaceName} ${typeLiteralBody(parameter.type, file)}\n`);
    }
  }
  const inner = functions.get(`${name}$1`);
  if (inner && leadingDoc(statement, file) === undefined) {
    const doc = leadingDoc(inner, file);
    if (doc !== undefined) {
      parts.push(`${doc}\n`);
    }
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

/** Point relative declaration imports at the original `dist` file so a copied entry still resolves. */
export function absolutizeRelativeImports(source: string, fromDirectory: string): string {
  return source.replaceAll(/from "(\.[^"]+)"/g, (_full, specifier: string) => {
    return `from ${JSON.stringify(resolve(fromDirectory, specifier))}`;
  });
}

/**
 * The declaration bundler keeps doc comments on internal `name$1` functions and writes public options as
 * `ProviderOptions<Parameters<typeof name$1>[n]>`, or as an inline object. Both print as `options?: object`
 * and name the internal types. Copy the comment onto the export and turn that shape into an interface of the
 * public fields (required `providers` becomes optional `readonly Provider[]`, which is what `ProviderOptions`
 * means) so TypeDoc documents the published surface.
 */
export function prepareEntrySource(source: string): string {
  const file = ts.createSourceFile("entry.d.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const functions = new Map<string, ts.FunctionDeclaration>();
  const interfaces = new Map<string, ts.InterfaceDeclaration>();
  const aliases = new Map<string, ts.TypeAliasDeclaration>();
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      functions.set(statement.name.text, statement);
      names.add(statement.name.text);
    } else if (ts.isInterfaceDeclaration(statement)) {
      interfaces.set(statement.name.text, statement);
      names.add(statement.name.text);
    } else if (ts.isTypeAliasDeclaration(statement)) {
      aliases.set(statement.name.text, statement);
      names.add(statement.name.text);
    }
  }

  const edits: Edit[] = [];
  for (const statement of file.statements) {
    if (ts.isTypeAliasDeclaration(statement)) {
      const ref = providerOptionsRef(statement.type);
      if (!ref) {
        continue;
      }
      edits.push({
        start: statement.getStart(file),
        end: statement.getEnd(),
        text: optionsExport(statement.name.text, ref, functions, interfaces, aliases, file)
      });
      continue;
    }
    if (!ts.isFunctionDeclaration(statement) || !statement.name || !isExported(statement)) {
      continue;
    }
    const name = statement.name.text;
    if (name.endsWith("$1")) {
      continue;
    }
    const prefix = functionPrefix(statement, name, functions, interfaces, aliases, names, file);
    if (prefix !== undefined) {
      edits.push({ start: statement.getStart(file), end: statement.getStart(file), text: prefix });
    }
    for (const parameter of statement.parameters) {
      if (!parameter.type || !isInlineOptions(parameter)) {
        continue;
      }
      const interfaceName = optionsInterfaceName(name);
      if (names.has(interfaceName)) {
        throw new Error(`${interfaceName} already exists; cannot name the options of ${name}`);
      }
      names.add(interfaceName);
      edits.push({
        start: parameter.type.getStart(file),
        end: parameter.type.getEnd(),
        text: interfaceName
      });
    }
  }

  return ensureProviderName(applyEdits(source, edits));
}
