import { packageViteConfig } from "../../../infra/architecture/lint.ts";

// Temporary ceiling for pre-existing functions > 20 (`stepCodexRecord`, `stepCodexEventMsg`, `stepForkReplay`, `summarize`).
export default packageViteConfig(import.meta.url, { ignoreFixtures: true, maxComplexity: 33 });
