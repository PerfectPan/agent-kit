import ts from "typescript";

export interface ParameterRef {
  readonly fn: string;
  readonly index: number;
}

function propertyName(property: ts.PropertySignature): string {
  const name = property.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  throw new Error("Options property has a computed name");
}

function formatProperty(property: ts.PropertySignature, file: ts.SourceFile): string {
  const docs = ts
    .getJSDocCommentsAndTags(property)
    .filter((tag) => ts.isJSDoc(tag))
    .map((tag) => tag.getText(file));
  let signature = property.getText(file).trim();
  if (!signature.endsWith(";")) {
    signature += ";";
  }
  const text = docs.length > 0 ? `${docs.join("\n")}\n${signature}` : signature;
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function referencedName(type: ts.TypeNode): string | undefined {
  if (ts.isIdentifier(type)) {
    return type.text;
  }
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    return type.typeName.text;
  }
  return undefined;
}

function literalNames(type: ts.TypeNode, file: ts.SourceFile): string[] {
  if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) {
    return [type.literal.text];
  }
  if (ts.isUnionTypeNode(type)) {
    return type.types.flatMap((part) => literalNames(part, file));
  }
  throw new Error(`Cannot read an Omit key from ${type.getText(file)}`);
}

function dedupe(properties: readonly ts.PropertySignature[]): ts.PropertySignature[] {
  const index = new Map<string, number>();
  const result: ts.PropertySignature[] = [];
  for (const property of properties) {
    const name = propertyName(property);
    const existing = index.get(name);
    if (existing === undefined) {
      index.set(name, result.length);
      result.push(property);
    } else {
      result[existing] = property;
    }
  }
  return result;
}

function propertiesOf(
  name: string,
  interfaces: ReadonlyMap<string, ts.InterfaceDeclaration>,
  seen: Set<string> = new Set()
): ts.PropertySignature[] {
  if (seen.has(name)) {
    return [];
  }
  seen.add(name);
  const declaration = interfaces.get(name);
  if (!declaration) {
    throw new Error(`No interface ${name} in this entry declaration`);
  }
  const collected: ts.PropertySignature[] = [];
  for (const clause of declaration.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) {
      continue;
    }
    for (const parent of clause.types) {
      if (!ts.isIdentifier(parent.expression)) {
        throw new Error(`${name} extends ${parent.getText()}, which is not a name in this file`);
      }
      collected.push(...propertiesOf(parent.expression.text, interfaces, seen));
    }
  }
  for (const member of declaration.members) {
    if (!ts.isPropertySignature(member)) {
      throw new Error(`${name} has a member that is not a property`);
    }
    collected.push(member);
  }
  return dedupe(collected);
}

function propertiesLiteral(properties: readonly ts.PropertySignature[], file: ts.SourceFile): string {
  const lines = properties.map((property) => formatProperty(property, file));
  return `{\n${lines.join("\n")}\n}`;
}

export function typeLiteralBody(type: ts.TypeLiteralNode, file: ts.SourceFile): string {
  const lines = type.members.map((member) => {
    if (!ts.isPropertySignature(member)) {
      throw new Error(`Options type has a member that is not a property: ${member.getText(file)}`);
    }
    return formatProperty(member, file);
  });
  return `{\n${lines.join("\n")}\n}`;
}

function containsUnion(
  type: ts.TypeNode,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>,
  seen = new Set<string>()
): boolean {
  if (ts.isParenthesizedTypeNode(type)) {
    return containsUnion(type.type, aliases, seen);
  }
  if (ts.isUnionTypeNode(type)) {
    return true;
  }
  if (ts.isIntersectionTypeNode(type)) {
    return type.types.some((part) => containsUnion(part, aliases, seen));
  }
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === "Omit") {
    const target = type.typeArguments?.[0];
    return target !== undefined && containsUnion(target, aliases, seen);
  }
  const name = referencedName(type);
  if (name === undefined || seen.has(name)) {
    return false;
  }
  seen.add(name);
  const alias = aliases.get(name);
  return alias !== undefined && containsUnion(alias.type, aliases, seen);
}

function unwrapTypeAlias(
  type: ts.TypeNode,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>
): { readonly type: ts.TypeNode; readonly resolvedName?: string } {
  let current = type;
  for (;;) {
    if (ts.isParenthesizedTypeNode(current)) {
      current = current.type;
      continue;
    }
    const name = referencedName(current);
    if (name !== undefined && !(ts.isTypeReferenceNode(current) && current.typeArguments !== undefined)) {
      const alias = aliases.get(name);
      if (alias) {
        current = alias.type;
        continue;
      }
      return { type: current, resolvedName: name };
    }
    return { type: current };
  }
}

function renderPart(
  type: ts.TypeNode,
  interfaces: ReadonlyMap<string, ts.InterfaceDeclaration>,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>,
  file: ts.SourceFile
): string {
  const unwrapped = unwrapTypeAlias(type, aliases);
  if (unwrapped.resolvedName !== undefined) {
    return propertiesLiteral(
      propertiesOf(unwrapped.resolvedName, interfaces).filter((property) => propertyName(property) !== "providers"),
      file
    );
  }
  const node = unwrapped.type;
  if (ts.isIntersectionTypeNode(node)) {
    return node.types.map((part) => renderPart(part, interfaces, aliases, file)).join(" & ");
  }
  if (ts.isUnionTypeNode(node)) {
    return `(${node.types.map((part) => renderPart(part, interfaces, aliases, file)).join(" | ")})`;
  }
  if (ts.isTypeLiteralNode(node)) {
    return propertiesLiteral(
      node.members.flatMap((member) => {
        if (!ts.isPropertySignature(member)) {
          throw new Error(`Options type has a member that is not a property: ${member.getText(file)}`);
        }
        return propertyName(member) === "providers" ? [] : [member];
      }),
      file
    );
  }
  throw new Error(`Cannot render options type ${node.getText(file)}`);
}

function expandType(
  type: ts.TypeNode,
  interfaces: ReadonlyMap<string, ts.InterfaceDeclaration>,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>,
  file: ts.SourceFile
): ts.PropertySignature[] {
  const unwrapped = unwrapTypeAlias(type, aliases);
  if (unwrapped.resolvedName !== undefined) {
    return propertiesOf(unwrapped.resolvedName, interfaces);
  }
  type = unwrapped.type;
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === "Omit") {
    const target = type.typeArguments?.[0];
    const keys = type.typeArguments?.[1];
    if (!target || !keys) {
      throw new Error(`Omit type is missing arguments: ${type.getText(file)}`);
    }
    const omitted = new Set(literalNames(keys, file));
    return expandType(target, interfaces, aliases, file).filter((property) => !omitted.has(propertyName(property)));
  }
  if (ts.isIntersectionTypeNode(type)) {
    return dedupe(type.types.flatMap((part) => expandType(part, interfaces, aliases, file)));
  }
  if (ts.isTypeLiteralNode(type)) {
    return type.members.map((member) => {
      if (!ts.isPropertySignature(member)) {
        throw new Error(`Options type has a member that is not a property: ${member.getText(file)}`);
      }
      return member;
    });
  }
  throw new Error(`Cannot expand options type ${type.getText(file)}`);
}

function referencedParameterType(
  ref: ParameterRef,
  functions: ReadonlyMap<string, ts.FunctionDeclaration>
): ts.TypeNode {
  const declaration = functions.get(ref.fn);
  const parameter = declaration?.parameters[ref.index];
  if (!declaration || !parameter?.type) {
    throw new Error(`${ref.fn} has no parameter ${ref.index}`);
  }
  return parameter.type;
}

export function optionsExport(
  name: string,
  ref: ParameterRef,
  functions: ReadonlyMap<string, ts.FunctionDeclaration>,
  interfaces: ReadonlyMap<string, ts.InterfaceDeclaration>,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>,
  file: ts.SourceFile
): string {
  const type = referencedParameterType(ref, functions);
  if (containsUnion(type, aliases)) {
    return `export type ${name} = ${renderPart(type, interfaces, aliases, file)} & {\n  readonly providers?: readonly Provider[];\n}`;
  }
  const properties = expandType(type, interfaces, aliases, file).filter(
    (property) => propertyName(property) !== "providers"
  );
  const lines = properties.map((property) => formatProperty(property, file));
  lines.push("  readonly providers?: readonly Provider[];");
  return `export interface ${name} {\n${lines.join("\n")}\n}`;
}
