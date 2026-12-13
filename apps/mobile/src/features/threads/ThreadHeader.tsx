import { useGT, useMessages } from "gt-react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { threadTerminalMenu, type ThreadGitControlsProps } from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly deliverableCount?: number | undefined;
  readonly deliverablesOpen?: boolean | undefined;
  readonly onOpenDeliverables?: (() => void) | undefined;
  readonly onOpenBotInspector?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [
    ...(props.onOpenBotInspector
      ? [
          {
            accessibilityLabel: gt("Bot inspector"),
            icon: "slider.horizontal.3" as const,
            separateBackground: false,
            onPress: props.onOpenBotInspector,
          },
        ]
      : []),
    ...(props.onOpenDeliverables && (props.deliverableCount ?? 0) > 0
      ? [
          {
            accessibilityLabel: gt("Deliverables ({count})", {
              count: props.deliverableCount ?? 0,
            }),
            icon: "doc.richtext" as const,
            selected: props.deliverablesOpen === true,
            separateBackground: false,
            onPress: props.onOpenDeliverables,
          },
        ]
      : []),
    ...(props.hasThreadCwd
      ? [
          {
            accessibilityLabel: filesVisible ? gt("Close files") : gt("Open files"),
            icon: "folder" as const,
            selected: filesVisible,
            disabled: !props.gitControls.canOpenFiles,
            separateBackground: false,
            onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          },
        ]
      : []),
  ];
  // AnyWork omits the Git diff/branch menu from the mobile thread header.
  const menus: AppBarMenu[] = terminalMenu === null ? [] : [terminalMenu];

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt("Return to chat"),
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
