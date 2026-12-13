import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useComposerDraft } from "../../state/use-composer-drafts";

interface MobileOfficeStarterIdea {
  readonly id: string;
  readonly icon: AppSymbolName;
  readonly title: string;
  readonly action:
    | { readonly kind: "prompt"; readonly prompt: string }
    | { readonly kind: "scheduled" };
}

export const MobileDraftHeroOfficeIdeas = memo(function MobileDraftHeroOfficeIdeas(props: {
  readonly draftKey: string | null;
  readonly disabled?: boolean | undefined;
  readonly onSelectPrompt: (prompt: string) => void;
  readonly onOpenScheduled: () => void;
}) {
  const gt = useGT();
  const draft = useComposerDraft(props.draftKey);
  const hasContent = draft.text.trim().length > 0 || draft.attachments.length > 0;
  if (hasContent) return null;

  const ideas: ReadonlyArray<MobileOfficeStarterIdea> = [
    {
      id: "draft-document",
      icon: "doc.richtext",
      title: gt("Draft or polish a document"),
      action: {
        kind: "prompt",
        prompt: gt(
          "Help me draft a clear, well-structured document. Start by asking for the topic, audience, key points, and desired length.",
        ),
      },
    },
    {
      id: "build-deck",
      icon: "play.rectangle",
      title: gt("Create a presentation deck"),
      action: {
        kind: "prompt",
        prompt: gt(
          "Help me outline and build a presentation deck (.pptx). Ask for the goal, target audience, and any source files I should include.",
        ),
      },
    },
    {
      id: "daily-briefing",
      icon: "calendar.badge.clock",
      title: gt("Set up a daily briefing"),
      action: { kind: "scheduled" },
    },
  ];

  return (
    <View className="mt-4 w-full max-w-[340px] gap-1.5">
      <Text className="px-2 font-t3-medium text-xs text-foreground-muted">
        <T>Ideas for you</T>
      </Text>
      <View className="gap-1">
        {ideas.map((idea) => (
          <Pressable
            key={idea.id}
            accessibilityRole="button"
            accessibilityLabel={idea.title}
            disabled={props.disabled}
            onPress={() => {
              void Haptics.selectionAsync();
              if (idea.action.kind === "scheduled") {
                props.onOpenScheduled();
                return;
              }
              props.onSelectPrompt(idea.action.prompt);
            }}
            className="flex-row items-center gap-3 rounded-xl border border-border/70 bg-card px-3 py-2.5 active:opacity-75"
          >
            <View className="size-7 shrink-0 items-center justify-center rounded-lg bg-subtle">
              <SymbolView
                name={idea.icon}
                size={14}
                tintColorClassName="accent-foreground-secondary"
              />
            </View>
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 font-t3-medium text-sm text-foreground"
            >
              {idea.title}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
});
