import { T, useGT } from "gt-react";
import { type FormEvent, useState } from "react";

import { useCloudAuth } from "../../cloud/betterAuthClient";
import { isElectron } from "../../env";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Separator } from "../ui/separator";
import { Spinner } from "../ui/spinner";

function GoogleMark() {
  return (
    <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 24 24">
      <path
        fill="currentColor"
        d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.24-.94 2.29-2 3v2.49h3.23c1.89-1.74 2.98-4.3 2.98-7.35 0-.7-.06-1.39-.3-1.12Z"
      />
      <path
        fill="currentColor"
        d="M12.17 22c2.7 0 4.97-.9 6.62-2.43l-3.23-2.49c-.9.6-2.05.96-3.39.96-2.6 0-4.8-1.76-5.59-4.12H3.24v2.57A10 10 0 0 0 12.17 22Z"
      />
      <path
        fill="currentColor"
        d="M6.58 13.92a5.98 5.98 0 0 1 0-3.84V7.51H3.24a10 10 0 0 0 0 8.98l3.34-2.57Z"
      />
      <path
        fill="currentColor"
        d="M12.17 5.96c1.47 0 2.79.51 3.83 1.5l2.87-2.87C17.13 2.97 14.87 2 12.17 2a10 10 0 0 0-8.93 5.51l3.34 2.57c.79-2.36 2.99-4.12 5.59-4.12Z"
      />
    </svg>
  );
}

export function CloudSignInDialog() {
  const gt = useGT();
  const { signInOpen, closeSignIn, providers, signInWithEmail, signUpWithEmail, signInWithGoogle } =
    useCloudAuth();
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState<"email" | "google" | null>(null);
  const [waitingExternalGoogle, setWaitingExternalGoogle] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resetFeedback = () => {
    setError(null);
    setWaitingExternalGoogle(false);
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      resetFeedback();
      setPending(null);
      closeSignIn();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetFeedback();
    if (!email.trim() || !password) {
      setError(gt("Enter your email and password."));
      return;
    }
    setPending("email");
    const result =
      mode === "sign-in"
        ? await signInWithEmail({ email, password })
        : await signUpWithEmail({ name, email, password });
    setPending(null);
    if (!result.ok) {
      setError(result.error ?? gt("Authentication failed."));
      return;
    }
    setPassword("");
  };

  const handleGoogle = async () => {
    resetFeedback();
    setPending("google");
    const result = await signInWithGoogle();
    setPending(null);
    if (!result.ok) {
      setError(result.error ?? gt("Google sign-in failed."));
      return;
    }
    if (isElectron) {
      setWaitingExternalGoogle(true);
    }
  };

  return (
    <Dialog open={signInOpen} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {mode === "sign-in" ? (
              <T>Sign in to AnyWork Connect</T>
            ) : (
              <T>Create an AnyWork account</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {mode === "sign-in" ? (
              <T>Access your linked machines from any device.</T>
            ) : (
              <T>Sync and discover your machines automatically across devices.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {providers.google ? (
              <>
                <div className="grid">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending !== null}
                    onClick={() => void handleGoogle()}
                  >
                    {pending === "google" ? <Spinner /> : <GoogleMark />}
                    <T>Continue with Google</T>
                  </Button>
                </div>
                {waitingExternalGoogle ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Complete Google sign-in in your browser to return to AnyWork.</T>
                  </p>
                ) : null}
                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <Separator />
                  </div>
                  <span className="text-xs text-muted-foreground">
                    <T>or</T>
                  </span>
                  <div className="flex-1">
                    <Separator />
                  </div>
                </div>
              </>
            ) : null}

            <form className="space-y-3" onSubmit={(event) => void handleSubmit(event)}>
              {mode === "sign-up" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="anywork-auth-name">
                    <T>Name</T>
                  </Label>
                  <Input
                    id="anywork-auth-name"
                    type="text"
                    autoComplete="name"
                    placeholder={gt("Your name")}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={pending !== null}
                  />
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="anywork-auth-email">
                  <T>Email</T>
                </Label>
                <Input
                  id="anywork-auth-email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder={gt("you@example.com")}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={pending !== null}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="anywork-auth-password">
                  <T>Password</T>
                </Label>
                <Input
                  id="anywork-auth-password"
                  type="password"
                  autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
                  required
                  minLength={mode === "sign-up" ? 8 : undefined}
                  placeholder={mode === "sign-up" ? gt("At least 8 characters") : gt("Password")}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={pending !== null}
                />
              </div>

              {error ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}

              <div className="grid pt-1">
                <Button type="submit" disabled={pending !== null}>
                  {pending === "email" ? <Spinner /> : null}
                  {mode === "sign-in" ? <T>Sign in</T> : <T>Create account</T>}
                </Button>
              </div>
            </form>

            <div className="flex items-center justify-center gap-1 pt-1 text-xs text-muted-foreground">
              <span>
                {mode === "sign-in" ? (
                  <T>New to AnyWork Connect?</T>
                ) : (
                  <T>Already have an account?</T>
                )}
              </span>
              <Button
                type="button"
                variant="link"
                size="sm"
                disabled={pending !== null}
                onClick={() => {
                  resetFeedback();
                  setMode(mode === "sign-in" ? "sign-up" : "sign-in");
                }}
              >
                {mode === "sign-in" ? <T>Create account</T> : <T>Sign in</T>}
              </Button>
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
