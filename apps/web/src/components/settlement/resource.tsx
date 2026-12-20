"use client";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PageSkeleton, ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { explain } from "@/lib/settlement/errors";
import { CheckoutIssue } from "@/lib/settlement/wallet";
import { useHub } from "./hub";

export function Resource<T>({
  title,
  load,
  children,
}: {
  title: string;
  load: () => Promise<T>;
  children: (data: T, reload: () => void) => ReactNode;
}) {
  const [attempt, retry] = useState(0);
  const refresh = () => {
    retry((n) => n + 1);
  };
  return (
    <Read key={attempt} title={title} load={load} refresh={refresh}>
      {children}
    </Read>
  );
}
function Read<T>({
  title,
  load,
  refresh,
  children,
}: {
  title: string;
  load: () => Promise<T>;
  refresh: () => void;
  children: (data: T, reload: () => void) => ReactNode;
}) {
  const [state, set] = useState<{ value: T } | { error: string; expired: boolean }>();
  const hub = useHub();
  const me = hub?.app?.mode === "meId";
  useEffect(() => {
    let current = true;
    void load().then(
      (value) => {
        if (current) set({ value });
      },
      (error: unknown) => {
        if (current)
          set({
            error: explain(error, me),
            expired: error instanceof CheckoutIssue && error.message === "SIGN_IN_REQUIRED",
          });
      },
    );
    return () => {
      current = false;
    };
  }, [load, me]);
  if (!state) return <PageSkeleton shape="rows" />;
  if ("error" in state)
    return (
      <ProductPage title={title}>
        <Card className="max-w-xl space-y-4">
          <p role="alert">{state.error}</p>
          <Button variant="secondary" onClick={state.expired ? hub?.signOut : refresh}>
            {state.expired ? "Return to sign in" : "Try again"}
          </Button>
        </Card>
      </ProductPage>
    );
  return children(state.value, refresh);
}
