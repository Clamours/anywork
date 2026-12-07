import { T, useGT, useMessages } from "gt-react";
import { LogOutIcon } from "lucide-react";
import { useState } from "react";

import { type CloudAccountModalPage, useCloudAuth } from "../../cloud/betterAuthClient";
import { T3_CONNECT_ACCOUNT_PAGES } from "../clerk/T3ConnectAccountPages";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Separator } from "../ui/separator";

function userInitials(name: string | null, email: string): string {
  const source = (name?.trim() || email.trim() || "A").toUpperCase();
  const parts = source.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`;
  }
  return source.slice(0, 2);
}

export function CloudAccountDialog() {
  const gt = useGT();
  const m = useMessages();
  const { user, accountDialogPage, openAccountProfile, closeAccountProfile, signOut } =
    useCloudAuth();
  const [signingOut, setSigningOut] = useState(false);

  const activePageUrl: CloudAccountModalPage = accountDialogPage ?? "t3-connect";
  const activePage =
    T3_CONNECT_ACCOUNT_PAGES.find((page) => page.url === activePageUrl) ??
    T3_CONNECT_ACCOUNT_PAGES[0];

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <Dialog
      open={accountDialogPage !== null && user !== null}
      onOpenChange={(open) => {
        if (!open) closeAccountProfile();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <div className="flex items-center justify-between gap-4 pr-8">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-medium text-foreground">
                {user ? userInitials(user.name, user.email) : ""}
              </div>
              <div className="min-w-0">
                <DialogTitle>{user?.name || user?.email || "AnyWork Connect"}</DialogTitle>
                {user?.email ? <DialogDescription>{user.email}</DialogDescription> : null}
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
            >
              <LogOutIcon />
              <T>Sign out</T>
            </Button>
          </div>
        </DialogHeader>
        <Separator />
        <DialogPanel>
          <div className="flex flex-col gap-4 sm:flex-row">
            <nav
              aria-label={gt("Account sections")}
              className="flex shrink-0 gap-1 sm:w-44 sm:flex-col"
            >
              {T3_CONNECT_ACCOUNT_PAGES.map((page) => {
                const selected = page.url === activePage.url;
                return (
                  <Button
                    key={page.url}
                    type="button"
                    size="sm"
                    variant={selected ? "secondary" : "ghost"}
                    onClick={() => openAccountProfile(page.url)}
                  >
                    {page.icon}
                    <span>{m(page.label)}</span>
                  </Button>
                );
              })}
            </nav>
            <div className="min-w-0 flex-1">{activePage.content}</div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
