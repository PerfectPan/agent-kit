import { packageViteConfig } from "../../infra/architecture/lint.ts";

// The tests start real agent processes; a loaded CI machine can take seconds to start Node.
export default packageViteConfig(import.meta.url, { testTimeout: 30_000 });
