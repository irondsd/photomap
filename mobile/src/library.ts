import { AssetField, getPermissionsAsync, MediaType, Query, requestPermissionsAsync } from "expo-media-library";
import { Platform } from "react-native";
import type { LibraryItem } from "./sync";

export type LibraryAccess = "all" | "limited" | "denied";

/** Asks for photos and videos (and, through the config plugin, their locations). */
export async function requestLibraryAccess(): Promise<LibraryAccess> {
  // Requesting again on Android can wait for the Activity to resume, even with access.
  const current = Platform.OS === "android" ? await getPermissionsAsync(false, ["photo", "video"]) : null;
  const res = current?.granted ? current : await requestPermissionsAsync(false, ["photo", "video"]);
  if (!res.granted) return "denied";
  return res.accessPrivileges === "limited" ? "limited" : "all";
}

export type LibraryPage = {
  items: LibraryItem[];
  /** Assets the query returned, including ones skipped for missing a name or a capture time. */
  count: number;
};

/** Photos and videos taken at or after `since` (ms), oldest first. */
export async function listSince(since: number, offset: number, limit: number): Promise<LibraryPage> {
  const assets = await new Query()
    .within(AssetField.MEDIA_TYPE, [MediaType.IMAGE, MediaType.VIDEO])
    .gte(AssetField.CREATION_TIME, since)
    .orderBy({ key: AssetField.CREATION_TIME, ascending: true })
    .offset(offset)
    .limit(limit)
    .exeForMetadata();
  const items: LibraryItem[] = [];
  for (const asset of assets) {
    if (!asset.filename || asset.creationTime == null) continue;
    items.push({
      id: asset.id,
      filename: asset.filename,
      takenAt: asset.creationTime,
      kind: asset.mediaType === MediaType.VIDEO ? "video" : "photo",
      duration: asset.duration,
    });
  }
  return { items, count: assets.length };
}
