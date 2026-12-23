import { packageViteConfig } from "../../infra/architecture/lint.ts";

// SQLite integration tests write real temp databases; Windows CI NTFS I/O jitter can exceed Vitest's 5 s default.
export default packageViteConfig(import.meta.url, { windowsTestTimeout: 20_000 });
