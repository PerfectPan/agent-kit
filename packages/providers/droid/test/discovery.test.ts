import { describe, expect, it } from "vite-plus/test";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { droidProbe } from "../src/discovery.js";
import { droid } from "../src/identity.js";

const providers = { discovery: { droid: droidProbe }, identity: { droid } };

describe("Droid discovery evidence", () => {
  it("does not mistake installed hooks or skills for an installed Droid", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      files: {
        "/u/me/.factory/settings.local.json": '{"hooks":{}}',
        "/u/me/.factory/skills/review/SKILL.md": "# Review"
      }
    });
    const [installation] = await detectAgents(platform, { providers });
    expect(installation?.status).toBe("missing");
    expect(installation?.auth.status).toBe("unknown");
  });

  it("reports configured API-key evidence without exposing or validating its value", async () => {
    const key = "fixture-api-key";
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { FACTORY_API_KEY: key },
      files: { "/u/me/.factory/settings.json": "{}" }
    });
    const [installation] = await detectAgents(platform, { providers });
    expect(installation?.status).toBe("found");
    expect(installation?.auth).toMatchObject({ status: "logged-in", method: "api-key" });
    expect(JSON.stringify(installation)).not.toContain(key);
    expect(installation?.warnings.join(" ")).toContain("validity");
  });
});
