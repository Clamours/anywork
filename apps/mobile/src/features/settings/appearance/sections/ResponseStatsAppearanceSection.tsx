import { msg, T, useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import type { TurnTelemetryDisplayMode } from "@t3tools/contracts/settings";
import { AsyncResult } from "effect/reactivity";
import { View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";

const TURN_TELEMETRY_OPTIONS: ReadonlyArray<{
  readonly value: TurnTelemetryDisplayMode;
  readonly label: string;
}> = [
  { value: "hover", label: msg("Compact") },
  { value: "always", label: msg("Always show") },
  { value: "off", label: msg("Off") },
];

export function ResponseStatsAppearanceSection() {
  const gt = useGT();
  const m = useMessages();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const selected = AsyncResult.isSuccess(preferences)
    ? (preferences.value.turnTelemetryDisplay ?? "hover")
    : null;

  return (
    <View className="gap-3">
      <SettingsSection title={gt("Response stats")}>
        {TURN_TELEMETRY_OPTIONS.map((option, index) => (
          <ListChoiceRow
            key={option.value}
            label={m(option.label)}
            selected={selected === option.value}
            separated={index > 0}
            disabled={selected === null}
            onPress={() => {
              void savePreferences({ turnTelemetryDisplay: option.value });
            }}
          />
        ))}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Show generation speed, latency, token usage, and estimated cost under assistant replies.
          Tap the stats row on any reply to inspect full timing and token breakdowns.
        </T>
      </Text>
    </View>
  );
}
