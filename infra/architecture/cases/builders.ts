import { allowed as baseAllowed, fresh, rejects as baseRejects, type Case } from "@perfectpan/lint-config/boundaries";

export { fresh, type Case };

const pkgFolder = (pkg: string): string => (pkg.startsWith("packages/") ? pkg : `packages/${pkg}`);

export const allowed = (name: string, pkg: string, path: string, source: string): Case =>
  baseAllowed(name, pkgFolder(pkg), path, source);

export const rejects = (
  name: string,
  pkg: string,
  path: string,
  source: string,
  rule: string | readonly string[],
  ...more: string[]
): Case => baseRejects(name, pkgFolder(pkg), path, source, rule, ...more);
