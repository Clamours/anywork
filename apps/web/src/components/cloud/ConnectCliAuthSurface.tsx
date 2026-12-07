import { T, useGT } from "gt-react";
import { type FormEvent, useState } from "react";

import { useCloudAuth } from "../../cloud/betterAuthClient";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

function initialUserCodeFromLocation(): string {
  try {
    const params = new URL(window.location.href).searchParams;
    return (params.get("user_code") ?? params.get("code") ?? "").trim().toUpperCase();
  } catch {
    return "";
  }
}

export function ConnectCliAuthorizeSurface() {
  const gt = useGT();
  const {
    status,
    isLoaded,
    isSignedIn,
    user,
    openSignIn,
    retry,
    approveDeviceCode,
    denyDeviceCode,
  } = useCloudAuth();
  const [userCode, setUserCode] = useState(initialUserCodeFromLocation);
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);
  const [decision, setDecision] = useState<"approved" | "denied" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = async (action: "approve" | "deny") => {
    const trimmed = userCode.trim().toUpperCase();
    if (!trimmed) {
      setError(gt("Enter the verification code shown in your terminal."));
      return;
    }
    setError(null);
    setPending(action);
    const result =
      action === "approve" ? await approveDeviceCode(trimmed) : await denyDeviceCode(trimmed);
    setPending(null);
    if (!result.ok) {
      setError(
        result.error ??
          (action === "approve"
            ? gt("Could not approve this terminal session.")
            : gt("Could not deny this terminal session.")),
      );
      return;
    }
    setDecision(action === "approve" ? "approved" : "denied");
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleDecision("approve");
  };

  if (decision === "approved") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          context={gt("Terminal authorization")}
          title={gt("Terminal authorized")}
          description={gt("You can close this tab and return to your terminal.")}
        />
      </StandalonePage>
    );
  }

  if (decision === "denied") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          context={gt("Terminal authorization")}
          title={gt("Authorization denied")}
          description={gt("The sign-in request was rejected. You can close this tab.")}
        />
      </StandalonePage>
    );
  }

  return (
    <StandalonePage>
      <StandalonePageHeader
        context={gt("Terminal authorization")}
        title={gt("Authorize AnyWork CLI")}
        description={
          isSignedIn
            ? gt("Confirm the code shown in your terminal to link it with your account.")
            : gt("Sign in to AnyWork Connect to approve your terminal session.")
        }
      />
      {status === "error" ? (
        <div className="mt-6">
          <Button type="button" onClick={retry}>
            <T>Retry sign-in</T>
          </Button>
        </div>
      ) : !isLoaded ? (
        <div className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          <T>Checking session…</T>
        </div>
      ) : !isSignedIn ? (
        <div className="mt-6">
          <Button type="button" onClick={() => openSignIn({ returnUrl: window.location.href })}>
            <T>Sign in</T>
          </Button>
        </div>
      ) : (
        <form className="mt-6 max-w-sm space-y-4" onSubmit={handleSubmit}>
          {user?.email ? (
            <p className="text-xs text-muted-foreground">
              {gt("Signed in as {email}", { email: user.email })}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="anywork-device-code">
              <T>Device code</T>
            </Label>
            <Input
              id="anywork-device-code"
              type="text"
              font="mono"
              autoComplete="one-time-code"
              placeholder={gt("XXXX-XXXX")}
              value={userCode}
              onChange={(event) => setUserCode(event.target.value.toUpperCase())}
              disabled={pending !== null}
            />
          </div>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={pending !== null}>
              {pending === "approve" ? <Spinner /> : null}
              <T>Approve device</T>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void handleDecision("deny")}
            >
              {pending === "deny" ? <Spinner /> : null}
              <T>Deny</T>
            </Button>
          </div>
        </form>
      )}
    </StandalonePage>
  );
}
