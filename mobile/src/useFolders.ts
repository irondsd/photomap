import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import type { PhoneFolder } from "./folders";
import { listFolders } from "./library";
import { loadExcludedFolders, saveFoldersOn } from "./settings";

/** The phone's folders and which of them sync. Undefined until the app can read the library. */
export function useFolders() {
  const [folders, setFolders] = useState<PhoneFolder[]>();
  const [excluded, setExcluded] = useState<ReadonlySet<string>>();

  const refresh = useCallback(() => {
    Promise.all([listFolders().then(setFolders), loadExcludedFolders().then(setExcluded)]).catch((e) =>
      console.warn("Couldn't list the phone's folders:", e),
    );
  }, []);

  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  /** Shown only once saved, so the page never says a folder is off when it would still sync. */
  const setOn = useCallback(
    (ids: string[], on: boolean) => void saveFoldersOn(ids, on).then(setExcluded, refresh),
    [refresh],
  );

  const state = useMemo(
    () => excluded && folders?.map((folder) => ({ ...folder, on: !excluded.has(folder.id) })),
    [folders, excluded],
  );
  return { state, refresh, setOn };
}
