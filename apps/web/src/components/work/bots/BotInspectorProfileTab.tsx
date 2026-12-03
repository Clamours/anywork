import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  BOT_SOUL_MAX_CHARS,
  type BotAvatar as BotAvatarModel,
  type BotDetail,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { SaveIcon } from "lucide-react";
import { useState } from "react";

import { botsEnvironment, refreshEnvironmentBots } from "../../../state/bots";
import { useProjects } from "../../../state/entities";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsGroup } from "../../settings/SettingsGroup";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";
import { BotAvatarPicker } from "../BotAvatar";
import { formatBotFailure, MANAGED_WORKSPACE_SENTINEL, sameAvatar } from "./botInspectorShared";

export function BotInspectorProfileTab(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: BotDetail;
  readonly canEdit: boolean;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allProjects = useProjects();
  const selectableProjects = allProjects.filter(
    (project) => project.environmentId === props.environmentId && project.archivedAt == null,
  );
  const upsertBot = useAtomCommand(botsEnvironment.upsert, {
    label: "update bot profile",
    reportFailure: false,
  });

  const isUsingManagedWorkspace =
    props.detail.bot.homeProjectId === null ||
    props.detail.bot.homeProjectId === props.detail.bot.managedWorkspaceProjectId;

  const [name, setName] = useState(props.detail.bot.name);
  const [description, setDescription] = useState(props.detail.bot.description);
  const [avatar, setAvatar] = useState<BotAvatarModel>(props.detail.bot.avatar);
  const [defaultProjectId, setDefaultProjectId] = useState<string>(
    isUsingManagedWorkspace
      ? MANAGED_WORKSPACE_SENTINEL
      : (props.detail.bot.homeProjectId ?? MANAGED_WORKSPACE_SENTINEL),
  );
  const [soul, setSoul] = useState(props.detail.soul);
  const [saving, setSaving] = useState(false);

  const initialProjectKey = isUsingManagedWorkspace
    ? MANAGED_WORKSPACE_SENTINEL
    : (props.detail.bot.homeProjectId ?? MANAGED_WORKSPACE_SENTINEL);

  const isDirty =
    name.trim() !== props.detail.bot.name ||
    description.trim() !== props.detail.bot.description ||
    !sameAvatar(avatar, props.detail.bot.avatar) ||
    defaultProjectId !== initialProjectKey ||
    soul !== props.detail.soul;

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!props.canEdit || saving || trimmedName.length === 0 || !isDirty) return;
    setSaving(true);
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        id: props.detail.bot.id,
        name: trimmedName,
        description: description.trim(),
        avatar,
        defaultProjectId:
          defaultProjectId === MANAGED_WORKSPACE_SENTINEL ? null : (defaultProjectId as ProjectId),
        soul,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not save bot profile"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Saved bot profile"),
    });
    refreshEnvironmentBots(props.environmentId);
    props.onSaved();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs font-medium text-foreground">
          <T>Identity & SOUL.md</T>
        </span>
        {props.canEdit ? (
          <Button
            size="xs"
            disabled={!isDirty || saving || name.trim().length === 0}
            onClick={() => void handleSave()}
          >
            <SaveIcon className="size-3" aria-hidden />
            {saving ? <T>Saving…</T> : <T>Save</T>}
          </Button>
        ) : null}
      </div>

      <SettingsGroup>
        <div className="space-y-3.5 px-3.5 py-3.5">
          <BotAvatarPicker value={avatar} onChange={setAvatar} />

          <div className="space-y-1.5">
            <Label htmlFor="inspector-bot-name">
              <T>Name</T>
            </Label>
            <Input
              id="inspector-bot-name"
              size="sm"
              disabled={!props.canEdit || saving}
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="inspector-bot-desc">
              <T>Description</T>
            </Label>
            <Input
              id="inspector-bot-desc"
              size="sm"
              disabled={!props.canEdit || saving}
              value={description}
              maxLength={320}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="inspector-bot-workspace">
              <T>Home workspace</T>
            </Label>
            <Select
              value={defaultProjectId}
              disabled={!props.canEdit || saving}
              onValueChange={(value) => setDefaultProjectId(value ?? MANAGED_WORKSPACE_SENTINEL)}
            >
              <SelectTrigger id="inspector-bot-workspace" size="sm">
                <SelectValue>
                  {defaultProjectId === MANAGED_WORKSPACE_SENTINEL
                    ? gt("Private isolated workspace (hidden)")
                    : (selectableProjects.find((project) => project.id === defaultProjectId)
                        ?.title ?? gt("Private isolated workspace (hidden)"))}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={MANAGED_WORKSPACE_SENTINEL}>
                  <T>Private isolated workspace (hidden)</T>
                </SelectItem>
                {selectableProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      </SettingsGroup>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5 text-xs">
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- literal filename */}
          <Label htmlFor="inspector-bot-soul">SOUL.md</Label>
          <span className="tabular-nums text-2xs text-muted-foreground">
            {soul.length} / {BOT_SOUL_MAX_CHARS}
          </span>
        </div>
        <Textarea
          id="inspector-bot-soul"
          disabled={!props.canEdit || saving}
          value={soul}
          maxLength={BOT_SOUL_MAX_CHARS}
          rows={11}
          onChange={(event) => setSoul(event.target.value)}
        />
        <p className="px-0.5 text-2xs leading-relaxed text-muted-foreground">
          <T>
            Frozen per session epoch for KV cache efficiency. The bot can also update its own
            SOUL.md during chat via bot_soul_update.
          </T>
        </p>
      </div>
    </div>
  );
}
