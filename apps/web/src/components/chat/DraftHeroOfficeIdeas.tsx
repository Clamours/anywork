import { T, useGT } from "gt-react";
import { CalendarClockIcon, FileTextIcon, PresentationIcon } from "lucide-react";
import { memo } from "react";

import {
  composerDraftHasUserContent,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";

interface OfficeStarterIdea {
  readonly id: string;
  readonly icon: typeof FileTextIcon;
  readonly title: string;
  readonly action:
    | { readonly kind: "prompt"; readonly prompt: string }
    | { readonly kind: "scheduled" };
}

export const DraftHeroOfficeIdeas = memo(function DraftHeroOfficeIdeas(props: {
  readonly draftTarget: ComposerThreadTarget;
  readonly onSelectPrompt: (prompt: string) => void;
  readonly onOpenScheduled: () => void;
}) {
  const gt = useGT();
  // A boolean selector, so typing in the composer does not re-render this block per keystroke.
  const hasUserContent = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(props.draftTarget)),
  );
  if (hasUserContent) return null;

  const ideas: ReadonlyArray<OfficeStarterIdea> = [
    {
      id: "draft-document",
      icon: FileTextIcon,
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
      icon: PresentationIcon,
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
      icon: CalendarClockIcon,
      title: gt("Set up a daily briefing"),
      action: {
        kind: "scheduled",
      },
    },
  ];

  return (
    <section
      aria-label={gt("Ideas for you")}
      className="pointer-events-auto mt-6 px-1 [@media(max-height:42rem)]:hidden"
      data-testid="draft-hero-office-ideas"
    >
      <div className="mb-2 px-2.5 text-xs font-medium text-muted-foreground/70">
        <T>Ideas for you</T>
      </div>
      <div className="flex flex-col gap-0.5">
        {ideas.map((idea) => {
          const Icon = idea.icon;
          return (
            <button
              key={idea.id}
              type="button"
              onClick={() => {
                if (idea.action.kind === "scheduled") {
                  props.onOpenScheduled();
                  return;
                }
                props.onSelectPrompt(idea.action.prompt);
              }}
              className="group flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-accent/65 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/55 bg-card/85 text-muted-foreground shadow-2xs transition-colors group-hover:border-border group-hover:bg-card group-hover:text-foreground">
                <Icon className="size-3.5" aria-hidden />
              </span>
              <span className="truncate text-sm text-foreground/85 transition-colors group-hover:text-foreground">
                {idea.title}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
});
