/** A path from a drive root, `C:\` or `C:/`: absolute on Windows only. `C:foo` is relative to the drive's directory. */
const DRIVE_ROOT = /^[A-Za-z]:[\\/]/;

export function fromDriveRoot(path: string): boolean {
  return DRIVE_ROOT.test(path);
}

/**
 * The path with every separator forward, the spelling the kit compares paths by. Only a path from a drive root is
 * rewritten: elsewhere a backslash is an ordinary character of a POSIX file name. A Windows file name cannot contain
 * one, so nothing is lost there.
 */
export function forwardSeparators(path: string): string {
  return fromDriveRoot(path) ? path.replaceAll("\\", "/") : path;
}
