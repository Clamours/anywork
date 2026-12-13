import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { MenuAction } from "@react-native-menu/menu";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import type { MobileActiveBotItem } from "../../state/bots";
import { MobileBotAvatar } from "../work/BotAvatar";
import type { ProjectFolderStatusTone } from "./groupedThreadList";

const FOLDER_STATUS_DOT_CLASS: Record<Exclude<ProjectFolderStatusTone, null>, string> = {
  attention: "bg-warning-foreground",
  working: "bg-adaptive-sky-600-400",
  unread: "bg-adaptive-emerald-600-400",
};

export const WorkSectionHeaderRow = memo(function WorkSectionHeaderRow(props: {
  readonly section: "bots" | "projects" | "recents";
  readonly count: number;
  readonly collapsed: boolean;
  readonly collapsible: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle?: () => void;
  readonly onAction?: (() => void) | undefined;
}) {
  const gt = useGT();
  const sidebarPane = props.pane === "sidebar";
  const label =
    props.section === "bots"
      ? gt("Bots")
      : props.section === "projects"
        ? gt("Projects")
        : gt("Recents");
  const actionLabel =
    props.section === "bots"
      ? gt("Open Bots")
      : props.section === "projects"
        ? gt("Add project")
        : gt("New chat");

  const leadingContent = (
    <View className="flex-1 flex-row items-center gap-1.5">
      {props.collapsible ? (
        <SymbolView
          name={props.collapsed ? "chevron.right" : "chevron.down"}
          size={10}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
          }
        />
      ) : null}
      <Text
        className={cn(
          "font-t3-semibold text-2xs uppercase tracking-wider",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
      {props.collapsed && props.count > 0 ? (
        <Text
          className={cn(
            "font-t3-medium text-2xs tabular-nums",
            sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary",
          )}
        >
          {props.count}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      className={cn(
        "mt-3.5 mb-1 flex-row items-center justify-between gap-2",
        sidebarPane ? "px-3" : "px-5",
      )}
    >
      {props.collapsible && props.onToggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !props.collapsed }}
          accessibilityLabel={label}
          onPress={props.onToggle}
          className="min-h-7 flex-1 flex-row items-center active:opacity-65"
        >
          {leadingContent}
        </Pressable>
      ) : (
        <View className="min-h-7 flex-1 flex-row items-center">{leadingContent}</View>
      )}

      {props.onAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          hitSlop={8}
          onPress={props.onAction}
          className="size-7 items-center justify-center rounded-lg active:opacity-65"
        >
          <SymbolView
            name={props.section === "bots" ? "chevron.right" : "plus"}
            size={props.section === "bots" ? 11 : 13}
            tintColorClassName={
              sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
            }
          />
        </Pressable>
      ) : null}
    </View>
  );
});

export const WorkBotRow = memo(function WorkBotRow(props: {
  readonly entry: MobileActiveBotItem;
  readonly selected: boolean;
  readonly showTrailingDivider: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onPress: (entry: MobileActiveBotItem) => void;
}) {
  const gt = useGT();
  const sidebarPane = props.pane === "sidebar";
  const { entry } = props;
  const statusLabel = entry.triage.needsAttention
    ? gt("Needs attention")
    : entry.triage.isRunning
      ? gt("Working")
      : entry.triage.isUnread
        ? gt("New reply")
        : entry.bot.status === "paused"
          ? gt("Paused")
          : entry.bot.description?.trim() || null;

  return (
    <View className={cn(sidebarPane ? "px-2" : "px-3")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={entry.bot.name}
        onPress={() => props.onPress(entry)}
        className={cn(
          "flex-row items-center gap-2.5 rounded-xl px-2.5 py-2 active:opacity-75",
          props.selected && "bg-thread-selected",
        )}
      >
        <MobileBotAvatar avatar={entry.bot.avatar} size="xs" statusDot={entry.statusDot} />
        <View className="min-w-0 flex-1">
          <Text
            numberOfLines={1}
            className={cn(
              "font-t3-medium text-sm",
              props.selected
                ? "text-thread-selected-foreground"
                : sidebarPane
                  ? "text-drawer-foreground"
                  : "text-foreground",
            )}
          >
            {entry.bot.name}
          </Text>
          {statusLabel ? (
            <Text
              numberOfLines={1}
              className={cn(
                "font-t3-regular text-xs",
                entry.triage.needsAttention
                  ? "text-warning-foreground"
                  : entry.triage.isRunning
                    ? "text-adaptive-sky-600-400"
                    : entry.triage.isUnread
                      ? "text-adaptive-emerald-700-300"
                      : sidebarPane
                        ? "text-drawer-foreground-muted"
                        : "text-foreground-muted",
              )}
            >
              {statusLabel}
            </Text>
          ) : null}
        </View>
        <SymbolView
          name="chevron.right"
          size={11}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-tertiary"
          }
        />
      </Pressable>
      {props.showTrailingDivider ? (
        <View
          className={cn(
            "ml-11 mr-2 h-px",
            sidebarPane ? "bg-drawer-border/70" : "bg-border-subtle",
          )}
        />
      ) : null}
    </View>
  );
});

export const WorkProjectFolderRow = memo(function WorkProjectFolderRow(props: {
  readonly project: EnvironmentProject;
  readonly threadCount: number;
  readonly collapsed: boolean;
  readonly pinned: boolean;
  readonly statusTone: ProjectFolderStatusTone;
  readonly environmentLabel?: string | null;
  readonly pane?: "screen" | "sidebar";
  readonly onToggleCollapse: () => void;
  readonly onOpenProjectHome: (project: EnvironmentProject) => void;
  readonly onNewChatInProject: (project: EnvironmentProject) => void;
  readonly onBrowseFiles: (project: EnvironmentProject) => void;
  readonly onOpenProjectSettings: (project: EnvironmentProject) => void;
}) {
  const gt = useGT();
  const sidebarPane = props.pane === "sidebar";

  const menuActions: MenuAction[] = [
    { id: "open-project", title: gt("Project overview"), image: "folder" },
    { id: "new-chat", title: gt("New chat"), image: "square.and.pencil" },
    { id: "browse-files", title: gt("Browse files"), image: "doc.text" },
    { id: "settings", title: gt("Project settings"), image: "gearshape" },
  ];

  const rowContent = (
    <View
      className={cn(
        "mt-1 flex-row items-center gap-1 rounded-xl",
        sidebarPane ? "mx-1.5 px-1.5 py-1.5" : "mx-3 px-2 py-2",
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !props.collapsed }}
        accessibilityLabel={gt("Toggle {project}", { project: props.project.title })}
        hitSlop={6}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onToggleCollapse();
        }}
        className="size-7 items-center justify-center rounded-lg active:opacity-65"
      >
        <SymbolView
          name={props.collapsed ? "chevron.right" : "chevron.down"}
          size={11}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
          }
        />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Open {project}", { project: props.project.title })}
        onPress={() => props.onOpenProjectHome(props.project)}
        className="min-h-8 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
      >
        <ProjectFavicon
          environmentId={props.project.environmentId}
          faviconPath={props.project.faviconPath}
          projectIcon={props.project.projectIcon}
          projectTitle={props.project.title}
          workspaceRoot={props.project.workspaceRoot}
          size={18}
        />
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-1.5">
            <Text
              numberOfLines={1}
              className={cn(
                "shrink font-t3-semibold text-sm",
                sidebarPane ? "text-drawer-foreground" : "text-foreground",
              )}
            >
              {props.project.title}
            </Text>
            {props.pinned ? (
              <SymbolView
                name="pin"
                size={10}
                tintColorClassName={
                  sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-tertiary"
                }
              />
            ) : null}
            {props.collapsed && props.statusTone ? (
              <View
                className={cn("size-1.5 rounded-full", FOLDER_STATUS_DOT_CLASS[props.statusTone])}
              />
            ) : null}
          </View>
          {props.environmentLabel ? (
            <Text
              numberOfLines={1}
              className={cn(
                "font-t3-regular text-2xs",
                sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary",
              )}
            >
              {props.environmentLabel}
            </Text>
          ) : null}
        </View>
      </Pressable>

      {props.threadCount > 0 && props.collapsed ? (
        <View className="rounded-md bg-subtle px-1.5 py-0.5">
          <Text className="font-t3-medium text-2xs tabular-nums text-foreground-muted">
            {props.threadCount}
          </Text>
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("New chat in {project}", { project: props.project.title })}
        hitSlop={6}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onNewChatInProject(props.project);
        }}
        className="size-7 items-center justify-center rounded-lg active:opacity-65"
      >
        <SymbolView
          name="square.and.pencil"
          size={13}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
          }
        />
      </Pressable>
    </View>
  );

  return (
    <Menu
      actions={menuActions}
      shouldOpenOnLongPress
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "open-project") props.onOpenProjectHome(props.project);
        else if (nativeEvent.event === "new-chat") props.onNewChatInProject(props.project);
        else if (nativeEvent.event === "browse-files") props.onBrowseFiles(props.project);
        else if (nativeEvent.event === "settings") props.onOpenProjectSettings(props.project);
      }}
    >
      {rowContent}
    </Menu>
  );
});

export const WorkShowMoreRow = memo(function WorkShowMoreRow(props: {
  readonly expanded: boolean;
  readonly hiddenCount: number;
  readonly indentedInFolder: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const sidebarPane = props.pane === "sidebar";

  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onToggle}
      className={cn(
        "py-2 active:opacity-65",
        props.indentedInFolder
          ? sidebarPane
            ? "pl-9 pr-3"
            : "pl-12 pr-5"
          : sidebarPane
            ? "px-4"
            : "px-5",
      )}
    >
      <Text
        className={cn(
          "font-t3-medium text-xs",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
      >
        {props.expanded ? <T>Show fewer</T> : gt("Show {count} more", { count: props.hiddenCount })}
      </Text>
    </Pressable>
  );
});
