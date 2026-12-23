import { packageViteConfig } from "../../../infra/architecture/lint.ts";

// Temporary ceiling for pre-existing functions > 20 (`summarize`, `dispatchDshEvent`, `discoverDsh`, etc.).
export default packageViteConfig(import.meta.url, { ignoreFixtures: true, maxComplexity: 41 });
