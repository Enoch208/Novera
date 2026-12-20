import type { ReactNode } from "react";
import { Toaster } from "@/components/app/toaster";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";

export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <Toaster />
      {children}
      <SiteFooter />
    </>
  );
}
