import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useMemo, useState } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useCollapsedProjectFolders() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const collapsedList = loaded ? (preferencesResult.value.collapsedProjectGroups ?? []) : [];

  const collapsedKeys = useMemo(() => new Set<string>(collapsedList), [collapsedList]);
  const [expandedMoreKeys, setExpandedMoreKeys] = useState<ReadonlySet<string>>(() => new Set());

  const toggleCollapsedKey = useCallback(
    (key: string) => {
      if (!loaded) return;
      void savePreferences({
        transform: (current) => {
          const existing = new Set(current.collapsedProjectGroups ?? []);
          if (existing.has(key)) {
            existing.delete(key);
          } else {
            existing.add(key);
          }
          return { collapsedProjectGroups: [...existing] };
        },
      });
    },
    [loaded, savePreferences],
  );

  const toggleExpandedMoreKey = useCallback((key: string) => {
    setExpandedMoreKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  return {
    collapsedKeys,
    expandedMoreKeys,
    toggleCollapsedKey,
    toggleExpandedMoreKey,
  } as const;
}
