import { expect, it, vi } from "vitest";
import { probeIdentity } from "../scripts/me/identity.ts";

it("limits the live diagnostic to a fresh signer and a sanitized result", async () => {
  const lookup = vi.fn(() => Promise.resolve("missing" as const));
  const result = await probeIdentity(lookup);
  expect(lookup).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    status: "missing",
    controlVerified: true,
    network: "testnet",
    layer: "hub",
    sdk: "1.0.1",
  });
  expect(JSON.stringify(result)).not.toMatch(/0x[0-9a-f]{40}/i);
});
it("keeps provider failure distinct from a missing identity", async () => {
  const result = await probeIdentity(() => Promise.reject(Error("private provider payload")));
  expect(result.status).toBe("unavailable");
  expect(JSON.stringify(result)).not.toContain("private provider payload");
});
