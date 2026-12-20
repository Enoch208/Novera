import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { cx } from "@/components/ui/cx";
import type { ReplayFrame } from "@/lib/settlement/replay";
import styles from "./reward-flow.module.css";

function Path({ step, index, paused }: { step: number; index: 0 | 1; paused: boolean }) {
  const first = index === 0;
  const pending = first && step <= 1;
  const earned = !first && step >= 3;
  const returning = (first && step === 2) || (!first && step === 3);
  const forward = (first && step === 0) || (!first && step === 3);
  const label = first
    ? pending
      ? "Ada’s recommendation has a pending reward."
      : "Ada’s reward returned to offer A."
    : earned
      ? "Tobi’s recommendation earned the reward."
      : "Offer B is available.";
  return (
    <div
      className={cx(
        "relative flex h-5 w-full items-center justify-center md:h-10",
        first ? "" : "rotate-180",
      )}
    >
      <svg
        viewBox="0 0 100 10"
        preserveAspectRatio="none"
        className={cx(
          "h-2 w-5 rotate-90 overflow-visible md:w-full md:rotate-0",
          earned
            ? "text-lime-ink"
            : pending
              ? "text-amber-ink"
              : returning
                ? "text-pink-ink"
                : "text-faint",
        )}
        role="img"
        aria-label={label}
      >
        <path
          d="M0 5H100"
          stroke="currentColor"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
          strokeDasharray={pending ? "3 4" : undefined}
          opacity={pending || earned || returning ? 1 : 0.45}
        />
        {(forward || returning) && (
          <g key={step} style={{ animationPlayState: paused ? "paused" : "running" }}>
            {forward && (
              <path
                d="M0 5H100"
                pathLength={100}
                stroke="currentColor"
                strokeWidth={6}
                strokeLinecap="round"
                className={styles.trace}
                style={{ animationPlayState: "inherit" }}
              />
            )}
            {returning && (
              <path
                d="M100 5H0"
                pathLength={100}
                stroke="currentColor"
                strokeWidth={6}
                strokeLinecap="round"
                className={cx(styles.trace, forward && styles.return)}
                style={{ animationPlayState: "inherit" }}
              />
            )}
          </g>
        )}
      </svg>
    </div>
  );
}

export function RewardFlow({
  step,
  frame,
  buyer,
  paused,
}: {
  step: number;
  frame: ReplayFrame;
  buyer: string;
  paused: boolean;
}) {
  function offer(index: 0 | 1) {
    const first = index === 0;
    const name = first ? "Ada" : "Tobi";
    const state = first
      ? step <= 1
        ? "Reserved"
        : "Returned"
      : step < 3
        ? "Available"
        : step === 5
          ? "Withdrawn"
          : "Earned";
    const tone = first ? (step <= 1 ? "amber" : "pink") : step >= 3 ? "lime" : "faint";
    return (
      <div className="bg-soft min-w-0 rounded-xl p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Avatar seed={name} name={name} size="sm" />
            <h3 className="text-sm font-medium">
              {name} · Offer {first ? "A" : "B"}
            </h3>
          </div>
          <Badge tone={tone}>{state}</Badge>
        </div>
        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm tabular-nums">
          {(
            [
              ["available", frame.available[index]],
              ["reserved", frame.reserved[index]],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex flex-row-reverse items-baseline gap-1.5">
              <dt className="text-muted">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  return (
    <figure
      aria-label="Reward balances in umec"
      className="grid items-center md:grid-cols-[1fr_minmax(24px,0.24fr)_auto_minmax(24px,0.24fr)_1fr]"
    >
      {offer(0)}
      <Path step={step} index={0} paused={paused} />
      <div className="flex items-center justify-center gap-2 px-2 md:flex-col md:gap-1">
        <Avatar seed={buyer} size="sm" />
        <span className="text-sm font-medium">Buyer</span>
        <span className="text-muted font-mono text-xs">{buyer}</span>
      </div>
      <Path step={step} index={1} paused={paused} />
      {offer(1)}
    </figure>
  );
}
