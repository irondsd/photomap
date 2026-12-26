import { requireOptionalNativeModule } from "expo";
import { AssetField, getPermissionsAsync, MediaType, Query, requestPermissionsAsync } from "expo-media-library";
import { Platform } from "react-native";
import { withoutExcluded, type PhoneFolder } from "./folders";
import type { LibraryItem } from "./sync";

type FolderReader = {
  listFolders(): Promise<PhoneFolder[]>;
  foldersBetween(from: number, to: number): Promise<Record<string, string>>;
};

const native =
  Platform.OS === "android" ? requireOptionalNativeModule<Partial<FolderReader>>("PhotomapSyncService") : null;
// Also allow this bundle to run on Android builds from before folders could be chosen.
const folderReader = native?.listFolders ? (native as FolderReader) : null;

export type LibraryAccess = "all" | "limited" | "denied";

/** Asks for photos and videos (and, through the config plugin, their locations). */
export async function requestLibraryAccess(): Promise<LibraryAccess> {
  // Requesting again on Android can wait for the Activity to resume, even with access.
  const current = Platform.OS === "android" ? await getPermissionsAsync(false, ["photo", "video"]) : null;
  const res = current?.granted ? current : await requestPermissionsAsync(false, ["photo", "video"]);
  if (!res.granted) return "denied";
  return res.accessPrivileges === "limited" ? "limited" : "all";
}

/** The folders a sync can leave out, or undefined when the app can't read them (yet). */
export async function listFolders(): Promise<PhoneFolder[] | undefined> {
  if (!folderReader || !(await getPermissionsAsync(false, ["photo", "video"])).granted) return undefined;
  return folderReader.listFolders();
}

export type LibraryPage = {
  items: LibraryItem[];
  /** Assets the query returned, including ones skipped for their folder or for missing a name or a capture time. */
  count: number;
};

/** Photos and videos taken at or after `since` (ms) outside the `excluded` folders, oldest first. */
export async function listSince(
  since: number,
  excluded: ReadonlySet<string>,
  offset: number,
  limit: number,
): Promise<LibraryPage> {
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
  if (!folderReader) return { items, count: assets.length };
  return { items: await withoutExcluded(items, excluded, folderReader.foldersBetween), count: assets.length };
}
