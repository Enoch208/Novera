"use client";
import { formatUnits } from "viem";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Verification } from "@/lib/settlement/reader";

export function LiveCheck() {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<Verification>();
  async function check() {
    setChecking(true);
    setResult(undefined);
    try {
      const response = await fetch("/judge/verify", {
        cache: "no-store",
        signal: AbortSignal.timeout(60000),
      });
      const next = (await response.json()) as Verification;
      if (!response.ok && next.status !== "mismatch") throw Error();
      setResult(next);
    } catch {
      setResult({ status: "unavailable" });
    } finally {
      setChecking(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-1.5 sm:max-w-[22rem] sm:items-end sm:text-right">
      <Button
        size="sm"
        variant="secondary"
        loading={checking}
        loadingLabel="Checking ME Hub"
        onClick={() => void check()}
      >
        {result ? "Check again" : "Check live on ME"}
      </Button>
      <div
        role="status"
        className="text-muted text-sm tabular-nums [overflow-wrap:anywhere] empty:hidden"
      >
        {checking
          ? "Checking all 14 transactions. You can keep watching."
          : result &&
            ("observed" in result ? (
              <>
                <span className={result.status === "verified" ? "text-lime-ink" : "text-amber-ink"}>
                  {result.status === "verified"
                    ? "14 transactions verified"
                    : "14 transactions matched by logs only"}
                </span>
                <p>
                  Current balance · {formatUnits(BigInt(result.observed.currentBalanceEvm), 10)}{" "}
                  umec
                </p>
                <p>
                  Block {result.observed.currentBlock} · {result.observed.checkedAt.slice(11, 19)}{" "}
                  UTC
                </p>
              </>
            ) : result.status === "mismatch" ? (
              "The live result differs from this recording. Check the receipts before relying on it."
            ) : (
              "ME Hub couldn’t be reached. The recorded sale is still available."
            ))}
      </div>
    </div>
  );
}
