"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { type Deployment, short } from "@/lib/settlement/offer";
import {
  browserWallet,
  request,
  signIn,
  switchNetwork,
  CheckoutIssue,
  type Session,
} from "@/lib/settlement/wallet";
import { explain } from "@/lib/settlement/errors";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import { ProductPage } from "@/components/product/page";
import { routes } from "@/lib/routes";
import { useWorkspaceStore } from "@/lib/stores/workspace";

type Hub = {
  app: Deployment | null;
  session: Session | null;
  remember: (value: Session) => void;
  signOut: () => void;
};
const Context = createContext<Hub | null>(null);
export const useHub = () => useContext(Context);

type Section = { path: string; parent: string };
const Navigation = createContext<{
  area: "sell" | "earn";
  activePath: string;
  showSection: (section: Section | null) => void;
} | null>(null);
export const useHubNavigation = () => useContext(Navigation);

// A single private order URL serves all three roles. Select its parent only
// after reading the order with the current wallet.
function HubNavigation({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [section, showSection] = useState<Section | null>(null);
  const activePath = section?.path === path ? section.parent : path;
  const area = activePath.startsWith(routes.merchant) ? "sell" : "earn";
  return (
    <Navigation.Provider value={{ area, activePath, showSection }}>{children}</Navigation.Provider>
  );
}

export function HubProvider({ app, children }: { app: Deployment | null; children: ReactNode }) {
  const [session, remember] = useState<Session | null>(null);
  const [epoch, reset] = useState(0);
  const drop = () => {
    remember(null);
    reset((v) => v + 1);
  };
  useEffect(() => {
    void useWorkspaceStore.persist.rehydrate();
  }, []);
  useEffect(() => {
    if (!session) return;
    const provider = browserWallet();
    const hide = () => {
      drop();
    };
    provider.on?.("accountsChanged", hide);
    provider.on?.("chainChanged", hide);
    provider.on?.("disconnect", hide);
    window.addEventListener("pagehide", hide);
    return () => {
      provider.removeListener?.("accountsChanged", hide);
      provider.removeListener?.("chainChanged", hide);
      provider.removeListener?.("disconnect", hide);
      window.removeEventListener("pagehide", hide);
    };
  }, [session]);
  function signOut() {
    drop();
    if (session)
      void request("auth/sign-out", { body: {}, csrf: session.csrfToken }).catch(() => undefined);
  }
  return (
    <Context.Provider key={epoch} value={{ app, session, remember, signOut }}>
      <HubNavigation>{children}</HubNavigation>
    </Context.Provider>
  );
}

export function HubAccount() {
  const hub = useHub();
  if (!hub?.session) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={hub.signOut}
      aria-label={"Sign out " + short(hub.session.address)}
    >
      Sign out
    </Button>
  );
}

export function PrivatePage({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: (app: Deployment, session: Session) => ReactNode;
}) {
  const hub = useHub();
  const [message, report] = useState("");
  const [issue, setIssue] = useState("");
  const [busy, loading] = useState(false);
  const active = useRef(false);
  const app = hub?.app;
  const session = hub?.session;
  if (app && session) return children(app, session);
  async function connect() {
    if (!hub || !app || active.current) return;
    active.current = true;
    loading(true);
    report("");
    setIssue("");
    try {
      if (issue === "WRONG_CHAIN") await switchNetwork();
      hub.remember(await signIn(app, browserWallet()));
    } catch (error) {
      report(explain(error, app.mode === "meId"));
      setIssue(error instanceof CheckoutIssue ? error.message : "");
    } finally {
      active.current = false;
      loading(false);
    }
  }
  return (
    <ProductPage title={title}>
      <Card className="max-w-xl space-y-4">
        <h2 className="font-display text-2xl font-medium">
          {app ? "Connect your wallet" : "ME Hub is unavailable"}
        </h2>
        <p className="text-body">
          {app
            ? description
            : "We couldn’t verify the settlement contract. Retry when the connection is back."}
        </p>
        {message && (
          <p role="alert" className="text-sm">
            {message}
          </p>
        )}
        {issue === "NO_WALLET" && (
          <CopyField
            label="Copy page link"
            value={location.href}
            copiedMessage="Link copied"
            mono={false}
          />
        )}
        {app ? (
          <Button
            loading={busy}
            loadingLabel="Connecting"
            onClick={() => {
              void connect();
            }}
          >
            {issue === "WRONG_CHAIN" ? "Switch to ME Hub" : "Connect wallet"}
          </Button>
        ) : (
          <Button
            onClick={() => {
              location.reload();
            }}
          >
            Retry
          </Button>
        )}
      </Card>
    </ProductPage>
  );
}
