import type { ReactNode } from "react";
import { AppShell } from "@/components/app/shell/app-shell";
import { Toaster } from "@/components/app/toaster";
import { HubProvider } from "@/components/settlement/hub";
import { getDeployment } from "@/lib/settlement/offers-server";

export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <HubProvider app={await getDeployment()}>
      <AppShell>{children}</AppShell>
      <Toaster />
    </HubProvider>
  );
}
