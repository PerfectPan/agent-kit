import { packageViteConfig } from "../../../infra/architecture/lint.ts";

// Temporary ceiling for pre-existing functions > 20 (`classifyClaudeCodeRecord`, `summarize`).
export default packageViteConfig(import.meta.url, { ignoreFixtures: true, maxComplexity: 31 });
