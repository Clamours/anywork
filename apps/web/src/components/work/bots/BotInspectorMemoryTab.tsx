import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  BOT_MEMORY_FACT_MAX_CHARS,
  type BotMemoryFact,
  type BotMemoryScope,
  type BotMemoryTier,
  type BotRecord,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { botsEnvironment } from "../../../state/bots";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsGroup } from "../../settings/SettingsGroup";
import { Alert, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { toastManager } from "../../ui/toast";
import { formatBotFailure, isBotError } from "./botInspectorShared";

export function BotInspectorMemoryTab(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRecord;
  readonly canWriteMemory: boolean;
  readonly onMemoryMutated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [searchQuery, setSearchQuery] = useState("");
  const [newScope, setNewScope] = useState<BotMemoryScope>("agent");
  const [newTier, setNewTier] = useState<BotMemoryTier>("profile");
  const [newContent, setNewContent] = useState("");
  const [secretWarning, setSecretWarning] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const memoryQuery = useEnvironmentQuery(
    botsEnvironment.listMemory({
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        ...(searchQuery.trim().length > 0 ? { query: searchQuery.trim() } : {}),
        limit: 120,
      },
    }),
    messages,
  );
  const refreshMemory = memoryQuery.refresh;
  const lastMemoryUpdateRef = useRef<string>(`${props.bot.id}:${props.bot.updatedAt}`);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-fetches Bot memory shards when bots.subscribe pushes a newer revision
  useEffect(() => {
    const key = `${props.bot.id}:${props.bot.updatedAt}`;
    if (lastMemoryUpdateRef.current === key) return;
    lastMemoryUpdateRef.current = key;
    refreshMemory();
  }, [props.bot.id, props.bot.updatedAt, refreshMemory]);

  const writeMemory = useAtomCommand(botsEnvironment.writeMemory, {
    label: "write bot memory",
    reportFailure: false,
  });
  const deleteMemory = useAtomCommand(botsEnvironment.deleteMemory, {
    label: "delete bot memory",
    reportFailure: false,
  });

  const handleAddFact = async () => {
    const trimmed = newContent.trim();
    if (!props.canWriteMemory || adding || trimmed.length === 0) return;
    setAdding(true);
    setSecretWarning(null);
    const result = await writeMemory({
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        scope: newScope,
        tier: newTier,
        content: trimmed,
      },
    });
    setAdding(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        if (isBotError(failure) && failure.code === "secret_detected") {
          setSecretWarning(failure.message);
        } else {
          toastManager.add({
            type: "error",
            title: gt("Could not save memory fact"),
            description: formatBotFailure(failure, gt("Please try again."), messages),
          });
        }
      }
      return;
    }
    setNewContent("");
    memoryQuery.refresh();
    props.onMemoryMutated();
    toastManager.add({
      type: "success",
      title: result.value.duplicate ? gt("Memory fact already exists") : gt("Saved memory fact"),
    });
  };

  const handleDeleteFact = async (fact: BotMemoryFact) => {
    if (!props.canWriteMemory || deletingId !== null) return;
    setDeletingId(fact.id);
    const result = await deleteMemory({
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        scope: fact.scope,
        tier: fact.tier,
        factId: fact.id,
      },
    });
    setDeletingId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not remove memory fact"),
          description: formatBotFailure(
            squashAtomCommandFailure(result),
            gt("Please try again."),
            messages,
          ),
        });
      }
      return;
    }
    memoryQuery.refresh();
    props.onMemoryMutated();
  };

  const data = memoryQuery.data;
  const botProfileFacts = data?.profile ?? [];
  const userOwnFacts = data?.userOwn ?? [];
  const userOtherFacts = data?.userOtherBots ?? [];
  const recentLogFacts = data?.log ?? [];

  const renderFacts = (
    facts: ReadonlyArray<BotMemoryFact>,
    options: { readonly readOnly?: boolean; readonly emptyLabel: string },
  ) => {
    if (facts.length === 0) {
      return <div className="px-3.5 py-3 text-xs text-muted-foreground">{options.emptyLabel}</div>;
    }
    return facts.map((fact) => (
      <div
        key={`${fact.ownerBotId}:${fact.scope}:${fact.tier}:${fact.id}`}
        className="flex items-start justify-between gap-2 px-3.5 py-2.5"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs leading-relaxed text-foreground">{fact.content}</p>
          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="tabular-nums">{fact.date}</span>
            {fact.ownerBotName && fact.ownerBotId !== props.bot.id ? (
              <Badge variant="outline" size="sm">
                {fact.ownerBotName}
              </Badge>
            ) : null}
          </div>
        </div>
        {props.canWriteMemory && !options.readOnly ? (
          <Button
            size="icon-xs"
            variant="ghost-destructive"
            aria-label={gt("Remove memory fact")}
            disabled={deletingId === fact.id}
            onClick={() => void handleDeleteFact(fact)}
          >
            <Trash2Icon className="size-3.5" aria-hidden />
          </Button>
        ) : null}
      </div>
    ));
  };

  return (
    <div className="space-y-4">
      <Input
        size="sm"
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        placeholder={gt("Filter memory…")}
        aria-label={gt("Filter memory")}
      />

      {props.canWriteMemory ? (
        <SettingsGroup>
          <div className="space-y-2.5 px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  value={newScope}
                  onValueChange={(value) => {
                    if (value === "agent" || value === "user") setNewScope(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Memory scope")}>
                    <SelectValue>
                      {newScope === "agent" ? gt("This bot") : gt("Shared user")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="agent">
                      <T>This bot</T>
                    </SelectItem>
                    <SelectItem value="user">
                      <T>Shared user</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
              <div className="min-w-0 flex-1">
                <Select
                  value={newTier}
                  onValueChange={(value) => {
                    if (value === "profile" || value === "log") setNewTier(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Memory tier")}>
                    <SelectValue>{newTier === "profile" ? gt("Profile") : gt("Log")}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="profile">
                      <T>Profile</T>
                    </SelectItem>
                    <SelectItem value="log">
                      <T>Log</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  value={newContent}
                  maxLength={BOT_MEMORY_FACT_MAX_CHARS}
                  placeholder={gt("Add a fact to remember…")}
                  onChange={(event) => {
                    setNewContent(event.target.value);
                    if (secretWarning) setSecretWarning(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleAddFact();
                    }
                  }}
                />
              </div>
              <Button
                size="sm"
                disabled={adding || newContent.trim().length === 0}
                onClick={() => void handleAddFact()}
              >
                <PlusIcon className="size-3.5" aria-hidden />
                <T>Add</T>
              </Button>
            </div>
            {secretWarning ? (
              <Alert variant="error">
                <ShieldAlertIcon aria-hidden />
                <AlertDescription>{secretWarning}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        </SettingsGroup>
      ) : null}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5 text-xs font-medium text-foreground">
          <span>
            <T>Bot profile</T>
          </span>
          <Badge variant="outline" size="sm">
            {botProfileFacts.length}
          </Badge>
        </div>
        <SettingsGroup>
          {renderFacts(botProfileFacts, {
            emptyLabel: gt("No bot-specific facts saved yet."),
          })}
        </SettingsGroup>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5 text-xs font-medium text-foreground">
          <span>
            <T>Shared user profile</T>
          </span>
          <Badge variant="outline" size="sm">
            {userOwnFacts.length + userOtherFacts.length}
          </Badge>
        </div>
        <SettingsGroup>
          {userOwnFacts.length === 0 && userOtherFacts.length === 0 ? (
            <div className="px-3.5 py-3 text-xs text-muted-foreground">
              <T>No shared user facts saved yet.</T>
            </div>
          ) : (
            <>
              {renderFacts(userOwnFacts, { emptyLabel: "" })}
              {renderFacts(userOtherFacts, { readOnly: true, emptyLabel: "" })}
            </>
          )}
        </SettingsGroup>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5 text-xs font-medium text-foreground">
          <span>
            <T>Recent logs</T>
          </span>
          <Badge variant="outline" size="sm">
            {recentLogFacts.length}
          </Badge>
        </div>
        <SettingsGroup>
          {renderFacts(recentLogFacts, {
            emptyLabel: gt("No recent log entries."),
          })}
        </SettingsGroup>
      </div>
    </div>
  );
}
