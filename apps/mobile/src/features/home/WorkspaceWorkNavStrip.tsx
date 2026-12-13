import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { isBotsFeatureEnabled } from "../../env";
import { cn } from "../../lib/cn";

interface WorkNavDestination {
  readonly id: string;
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly badgeTone?: "attention" | "running" | "unread" | null;
  readonly onPress: () => void;
}

const BADGE_DOT_CLASS: Record<"attention" | "running" | "unread", string> = {
  attention: "bg-warning-foreground",
  running: "bg-adaptive-sky-600-400",
  unread: "bg-adaptive-emerald-600-400",
};

export function WorkspaceWorkNavStrip(props: {
  readonly botBadgeTone?: "attention" | "running" | "unread" | null | undefined;
  readonly pane?: "screen" | "sidebar" | undefined;
  readonly gutter?: number | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const sidebarPane = props.pane === "sidebar";

  const destinations: ReadonlyArray<WorkNavDestination> = [
    {
      id: "projects",
      label: gt("Projects"),
      icon: "folder",
      onPress: () => navigation.navigate("Spaces"),
    },
    ...(isBotsFeatureEnabled
      ? [
          {
            id: "bots",
            label: gt("Bots"),
            icon: "robot" as const,
            badgeTone: props.botBadgeTone ?? null,
            onPress: () => navigation.navigate("Bots"),
          },
        ]
      : []),
    {
      id: "outputs",
      label: gt("Outputs"),
      icon: "doc.text",
      onPress: () => navigation.navigate("Outputs"),
    },
    {
      id: "scheduled",
      label: gt("Scheduled"),
      icon: "calendar.badge.clock",
      onPress: () => navigation.navigate("SettingsScheduledTasks"),
    },
    {
      id: "customize",
      label: gt("Customize"),
      icon: "slider.horizontal.3",
      onPress: () => navigation.navigate("Customize"),
    },
  ];

  const horizontalPadding = sidebarPane ? 8 : 16 + (props.gutter ?? 0);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{
        paddingHorizontal: horizontalPadding,
        paddingTop: sidebarPane ? 4 : 6,
        paddingBottom: 6,
        gap: 6,
      }}
    >
      {destinations.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          onPress={item.onPress}
          className={cn(
            "h-8 flex-row items-center gap-1.5 rounded-full border px-3 active:opacity-70",
            sidebarPane ? "border-drawer-border bg-card-alt/80" : "border-border bg-card",
          )}
        >
          <SymbolView
            name={item.icon}
            size={13}
            tintColorClassName={
              sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-secondary"
            }
          />
          <Text
            numberOfLines={1}
            className={cn(
              "font-t3-medium text-xs",
              sidebarPane ? "text-drawer-foreground" : "text-foreground",
            )}
          >
            {item.label}
          </Text>
          {item.badgeTone ? (
            <View className={cn("size-1.5 rounded-full", BADGE_DOT_CLASS[item.badgeTone])} />
          ) : null}
        </Pressable>
      ))}
    </ScrollView>
  );
}
