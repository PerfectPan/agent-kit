import { packageViteConfig } from "../../infra/architecture/lint.ts";

// The tests run real agent commands, locks and file writes. The Windows CI runner takes several times as long as
// macOS for this suite, and some of its cases run past vitest's 5 s default there.
export default packageViteConfig(import.meta.url, { windowsTestTimeout: 20_000 });
