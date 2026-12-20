import { hubLedger } from "../../src/ledger/hub.ts";
import { safeError } from "./network.ts";
try {
  process.umask(0o077);
  const mode = process.argv[2];
  if (mode !== "sync" && mode !== "rebuild" && mode !== "compare")
    throw Error("Invalid ledger command");
  const { campaigns, receipts, credits, ...state } = await hubLedger(mode);
  process.stdout.write(
    JSON.stringify(
      {
        ...state,
        mode,
        campaigns: campaigns.length,
        orders: receipts.length,
        credits: credits.length,
        withdrawn: credits.filter((c) => c.withdrawn).length,
      },
      (_, v: unknown) => (typeof v === "bigint" ? String(v) : v),
      2,
    ) + "\n",
  );
} catch (error) {
  safeError(error);
}
