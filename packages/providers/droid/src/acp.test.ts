import { expect, it } from "vite-plus/test";
import { droidAcpProfile } from "./acp.js";

it("launches native ACP with the verified home and authentication environment", () => {
  expect(droidAcpProfile.command).toBe("droid");
  expect(droidAcpProfile.args).toEqual(["exec", "--output-format", "acp"]);
  expect(droidAcpProfile.env).toContain("FACTORY_HOME_OVERRIDE");
  expect(droidAcpProfile.env).toContain("FACTORY_API_KEY");
  expect(droidAcpProfile.systemPrompt).toEqual({ in: "first-block" });
});
