import { useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useCloudAuth } from "../cloud/betterAuthClient";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { T3ConnectProfilePage } from "../cloud/T3ConnectProfilePage";

// Without cloud config the app has no entry point here and appLinking drops the deep link.
export function SettingsAuthRouteScreen() {
  return hasCloudPublicConfig() ? <ConfiguredSettingsAuthRouteScreen /> : null;
}

function ConfiguredSettingsAuthRouteScreen() {
  const gt = useGT();
  const {
    isLoaded,
    isSignedIn,
    user,
    providers,
    signInWithEmail,
    signUpWithEmail,
    signInWithGoogle,
    signOut,
  } = useCloudAuth();
  const navigation = useNavigation();
  // Once signed in, stay on the profile view so signing out pops back instead of flashing the form.
  const [hasBeenSignedIn, setHasBeenSignedIn] = useState(isSignedIn);
  if (isSignedIn && !hasBeenSignedIn) setHasBeenSignedIn(true);

  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState<"email" | "google" | "sign-out" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops the navigator once sign-out completes from the profile screen
  useEffect(() => {
    if (hasBeenSignedIn && isLoaded && !isSignedIn) {
      navigation.goBack();
    }
  }, [hasBeenSignedIn, isLoaded, isSignedIn, navigation]);

  const handleEmailSubmit = async () => {
    setError(null);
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

  const handleGoogleSignIn = async () => {
    setError(null);
    setPending("google");
    const result = await signInWithGoogle();
    setPending(null);
    if (!result.ok) {
      setError(result.error ?? gt("Google sign-in failed."));
    }
  };

  const handleSignOut = async () => {
    setPending("sign-out");
    try {
      await signOut();
    } finally {
      setPending(null);
    }
  };

  if (!isLoaded) {
    return (
      <View className="flex-1 items-center justify-center bg-sheet">
        <AppActivityIndicator colorClassName={"accent-clerk-foreground-muted"} size="small" />
      </View>
    );
  }

  if (hasBeenSignedIn) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <View className="flex-row items-center justify-between border-b border-border px-6 py-4">
          <View className="min-w-0 flex-1 pr-4">
            <Text className="text-base font-semibold text-foreground" numberOfLines={1}>
              {user?.name || user?.email || "AnyWork Connect"}
            </Text>
            {user?.email ? (
              <Text className="mt-0.5 text-sm text-clerk-foreground-muted" numberOfLines={1}>
                {user.email}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={pending !== null}
            onPress={() => void handleSignOut()}
            className="rounded-lg border border-border px-3 py-1.5 active:opacity-70 disabled:opacity-50"
          >
            <Text className="text-sm font-medium text-foreground">
              {pending === "sign-out" ? <T>Signing out…</T> : <T>Sign out</T>}
            </Text>
          </Pressable>
        </View>
        <View className="flex-1">
          <T3ConnectProfilePage />
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1 bg-sheet"
    >
      <ScrollView contentContainerClassName="px-6 py-6 gap-4" keyboardShouldPersistTaps="handled">
        <View className="gap-1">
          <Text className="text-xl font-semibold text-foreground">
            {mode === "sign-in" ? (
              <T>Sign in to AnyWork Connect</T>
            ) : (
              <T>Create an AnyWork account</T>
            )}
          </Text>
          <Text className="text-sm text-clerk-foreground-muted">
            {mode === "sign-in" ? (
              <T>Access your linked machines from any device.</T>
            ) : (
              <T>Sync and discover your machines automatically across devices.</T>
            )}
          </Text>
        </View>

        {providers.google ? (
          <>
            <Pressable
              accessibilityRole="button"
              disabled={pending !== null}
              onPress={() => void handleGoogleSignIn()}
              className="h-11 flex-row items-center justify-center gap-2 rounded-lg border border-border bg-card active:opacity-70 disabled:opacity-50"
            >
              {pending === "google" ? (
                <AppActivityIndicator
                  colorClassName={"accent-clerk-foreground-muted"}
                  size="small"
                />
              ) : null}
              <Text className="text-sm font-medium text-foreground">
                <T>Continue with Google</T>
              </Text>
            </Pressable>
            <View className="flex-row items-center gap-3">
              <View className="h-px flex-1 bg-border" />
              <Text className="text-xs text-clerk-foreground-muted">
                <T>or</T>
              </Text>
              <View className="h-px flex-1 bg-border" />
            </View>
          </>
        ) : null}

        {mode === "sign-up" ? (
          <View className="gap-1.5">
            <Text className="text-sm font-medium text-foreground">
              <T>Name</T>
            </Text>
            <TextInput
              autoCapitalize="words"
              autoComplete="name"
              editable={pending === null}
              onChangeText={setName}
              placeholder={gt("Your name")}
              value={name}
              className="h-11 rounded-lg border border-border bg-card px-3 text-base text-foreground"
            />
          </View>
        ) : null}

        <View className="gap-1.5">
          <Text className="text-sm font-medium text-foreground">
            <T>Email</T>
          </Text>
          <TextInput
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect={false}
            editable={pending === null}
            keyboardType="email-address"
            onChangeText={setEmail}
            placeholder={gt("you@example.com")}
            value={email}
            className="h-11 rounded-lg border border-border bg-card px-3 text-base text-foreground"
          />
        </View>

        <View className="gap-1.5">
          <Text className="text-sm font-medium text-foreground">
            <T>Password</T>
          </Text>
          <TextInput
            autoCapitalize="none"
            autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
            autoCorrect={false}
            editable={pending === null}
            onChangeText={setPassword}
            onSubmitEditing={() => void handleEmailSubmit()}
            placeholder={mode === "sign-up" ? gt("At least 8 characters") : gt("Password")}
            returnKeyType="done"
            secureTextEntry
            value={password}
            className="h-11 rounded-lg border border-border bg-card px-3 text-base text-foreground"
          />
        </View>

        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-destructive">
            {error}
          </Text>
        ) : null}

        <Pressable
          accessibilityRole="button"
          disabled={pending !== null}
          onPress={() => void handleEmailSubmit()}
          className="mt-1 h-11 flex-row items-center justify-center gap-2 rounded-lg bg-foreground active:opacity-80 disabled:opacity-50"
        >
          {pending === "email" ? (
            <AppActivityIndicator colorClassName={"accent-clerk-foreground-muted"} size="small" />
          ) : null}
          <Text className="text-sm font-semibold text-background">
            {mode === "sign-in" ? <T>Sign in</T> : <T>Create account</T>}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          disabled={pending !== null}
          onPress={() => {
            setError(null);
            setMode(mode === "sign-in" ? "sign-up" : "sign-in");
          }}
          className="items-center py-2 active:opacity-70"
        >
          <Text className="text-sm text-clerk-foreground-muted">
            {mode === "sign-in" ? (
              <T>New to AnyWork Connect? Create account</T>
            ) : (
              <T>Already have an account? Sign in</T>
            )}
          </Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
