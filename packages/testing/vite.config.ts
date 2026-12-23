import { packageViteConfig } from "../../infra/architecture/lint.ts";

// The fixtures hold scrubbed real agent logs whose bytes the conformance cases read back; formatting them would
// change the data under test.
export default packageViteConfig(import.meta.url, { ignoreFixtures: true });
