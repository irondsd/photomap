package dev.photomap.transfer

import android.content.Context
import android.database.Cursor
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.MediaStore.Files.FileColumns
import android.provider.MediaStore.MediaColumns
import java.io.File

/** The folders holding the phone's photos and videos, which MediaStore calls buckets. */
internal object PhoneFolders {
  private const val PHOTOS_AND_VIDEOS =
    "${FileColumns.MEDIA_TYPE} IN (${FileColumns.MEDIA_TYPE_IMAGE}, ${FileColumns.MEDIA_TYPE_VIDEO})"

  /** Every folder with a photo or video in it, fullest first. */
  fun list(context: Context): List<Map<String, Any>> {
    val modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
    val columns = arrayOf(MediaColumns.BUCKET_ID, MediaColumns.BUCKET_DISPLAY_NAME) +
      if (modern) arrayOf(MediaColumns.RELATIVE_PATH, MediaColumns.VOLUME_NAME) else arrayOf(MediaColumns.DATA)

    class Folder(val name: String, val path: String, var count: Int = 0)
    val folders = HashMap<String, Folder>()
    query(context, columns, PHOTOS_AND_VIDEOS) { row ->
      val id = row.getString(0) ?: return@query
      folders.getOrPut(id) {
        val path = if (modern) folderPath(row.getString(2), row.getString(3)) else legacyFolderPath(row.getString(2))
        val name = if (path.isEmpty()) "Phone storage" else row.getString(1) ?: path.substringAfterLast('/')
        Folder(name, path)
      }.count++
    }
    return folders.entries
      .sortedWith(compareByDescending<Map.Entry<String, Folder>> { it.value.count }.thenBy { it.value.path })
      .map { (id, folder) -> mapOf("id" to id, "name" to folder.name, "path" to folder.path, "count" to folder.count) }
  }

  /** The folder of each photo and video taken in this time (ms, inclusive), by its MediaStore id. */
  fun between(context: Context, from: Long, to: Long): Map<String, String> {
    val folders = HashMap<String, String>()
    query(
      context,
      arrayOf(FileColumns._ID, MediaColumns.BUCKET_ID),
      "$PHOTOS_AND_VIDEOS AND ${MediaColumns.DATE_TAKEN} BETWEEN ? AND ?",
      arrayOf(from.toString(), to.toString()),
    ) { row -> folders[row.getLong(0).toString()] = row.getString(1).orEmpty() }
    return folders
  }

  private fun query(
    context: Context,
    columns: Array<String>,
    selection: String,
    args: Array<String>? = null,
    each: (Cursor) -> Unit,
  ) {
    val cursor = context.contentResolver.query(MediaStore.Files.getContentUri("external"), columns, selection, args, null)
    // An empty answer here would let photos from folders that are off through.
    checkNotNull(cursor) { "Android didn't list the phone's folders." }.use { while (it.moveToNext()) each(it) }
  }

  private fun folderPath(relative: String?, volume: String?): String {
    val path = relative.orEmpty().trim('/')
    val onCard = volume != null && volume != MediaStore.VOLUME_EXTERNAL_PRIMARY
    return if (onCard) "SD card/$path".trimEnd('/') else path
  }

  @Suppress("DEPRECATION")
  private fun legacyFolderPath(file: String?): String =
    File(file.orEmpty()).parent.orEmpty().removePrefix(Environment.getExternalStorageDirectory().path).trim('/')
}
