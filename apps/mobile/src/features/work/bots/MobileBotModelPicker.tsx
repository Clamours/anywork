import type { MenuAction } from "@react-native-menu/menu";
import type { ModelSelection, ProjectId, ServerConfig } from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { buildModelOptions, groupByProvider, type ModelOption } from "../../../lib/modelOptions";

const FOLLOW_DEFAULT_ACTION_ID = "__default__";

function selectionMatchesOption(selection: ModelSelection | null, option: ModelOption): boolean {
  return (
    selection !== null &&
    option.selection.instanceId === selection.instanceId &&
    option.selection.model === selection.model
  );
}

export function MobileBotModelPicker(props: {
  readonly serverConfig: ServerConfig | null;
  readonly projectId: ProjectId | null;
  readonly value: ModelSelection | null;
  readonly defaultModel: ModelSelection | null;
  readonly disabled?: boolean;
  readonly onChange: (next: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const modelOptions = buildModelOptions(
    props.serverConfig,
    props.value ?? props.defaultModel,
    undefined,
    props.projectId,
  );
  const providerGroups = groupByProvider(modelOptions);
  const optionByKey = new Map<string, ModelOption>();
  for (const option of modelOptions) {
    optionByKey.set(option.key, option);
  }

  const matchedPinned =
    props.value !== null
      ? (modelOptions.find((option) => selectionMatchesOption(props.value, option)) ?? null)
      : null;
  const matchedDefault =
    props.defaultModel !== null
      ? (modelOptions.find((option) => selectionMatchesOption(props.defaultModel, option)) ?? null)
      : null;
  const defaultLabel =
    matchedDefault !== null
      ? `${matchedDefault.providerLabel} · ${matchedDefault.label}`
      : props.defaultModel !== null
        ? formatModelSlugName(props.defaultModel.model)
        : null;

  const valueLabel =
    props.value !== null
      ? matchedPinned !== null
        ? `${matchedPinned.providerLabel} · ${matchedPinned.label}`
        : formatModelSlugName(props.value.model)
      : defaultLabel !== null
        ? gt("Default ({model})", { model: defaultLabel })
        : providerGroups.length > 0
          ? gt("Follow default")
          : gt("No models available");

  const actions: MenuAction[] =
    props.disabled || providerGroups.length === 0
      ? []
      : [
          {
            id: FOLLOW_DEFAULT_ACTION_ID,
            title: gt("Follow default"),
            ...(defaultLabel !== null ? { subtitle: defaultLabel } : {}),
            state: props.value === null ? "on" : undefined,
          },
          ...providerGroups.map((group): MenuAction => ({
            id: `provider:${group.providerKey}`,
            title: group.providerLabel,
            subactions: group.models.map((option): MenuAction => ({
              id: option.key,
              title: option.label,
              state: selectionMatchesOption(props.value, option) ? "on" : undefined,
            })),
          })),
        ];

  const handleSelect = (actionId: string) => {
    if (actionId === FOLLOW_DEFAULT_ACTION_ID) {
      props.onChange(null);
      return;
    }
    const chosen = optionByKey.get(actionId);
    if (chosen) {
      props.onChange({
        instanceId: chosen.selection.instanceId,
        model: chosen.selection.model,
        ...(chosen.selection.options !== undefined ? { options: chosen.selection.options } : {}),
      });
    }
  };

  const footerText =
    props.value !== null
      ? gt("Pinned for this bot's chat and routines.")
      : gt("Uses your default provider & model unless pinned.");

  const rowContent = (
    <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
      <Text textRole="body" className="text-foreground">
        {gt("Provider & model")}
      </Text>
      <View className="min-w-0 flex-1 flex-row items-center justify-end gap-1.5">
        <Text
          textRole="footnote"
          className="shrink text-right text-foreground-muted"
          numberOfLines={1}
        >
          {valueLabel}
        </Text>
        {actions.length > 0 ? (
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        ) : null}
      </View>
    </View>
  );

  return (
    <ListSection footer={footerText}>
      {actions.length > 0 ? (
        <Menu
          actions={actions}
          onPressAction={({ nativeEvent }) => handleSelect(nativeEvent.event)}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("{label}, {value}", {
              label: gt("Provider & model"),
              value: valueLabel,
            })}
            className="active:opacity-70"
          >
            {rowContent}
          </Pressable>
        </Menu>
      ) : (
        rowContent
      )}
    </ListSection>
  );
}
