package dev.photomap.transfer

import java.util.Calendar
import java.util.TimeZone

// The daily sync's decisions, free of Android so they can be unit tested.

/** How the last scheduled sync went. `due` is the time it was scheduled for; retries of it keep the same one. */
internal data class DailyStatus(
  val due: Long,
  val at: Long,
  /** "done", "skipped", "failed", or "settings": failed, and the app's system settings can fix it. */
  val outcome: String,
  val uploaded: Int,
  val message: String?,
  /** Scheduled syncs in a row that never finished, not counting their retries. */
  val failedRuns: Int,
) {
  val failed get() = outcome != DONE && outcome != SKIPPED

  fun toMap() = mapOf("at" to at, "outcome" to outcome, "uploaded" to uploaded, "message" to message)

  companion object {
    const val DONE = "done"
    const val SKIPPED = "skipped"
    const val FAILED = "failed"

    /** Failed days in a row before the user gets a notification. */
    const val WARN_AFTER = 3

    /** `previous` followed by another attempt. A retry adds to what its earlier attempts sent. */
    fun after(previous: DailyStatus?, due: Long, at: Long, outcome: String, uploaded: Int, message: String?): DailyStatus {
      val retry = previous?.takeIf { it.due == due }
      val next = DailyStatus(due, at, outcome, uploaded + (retry?.uploaded ?: 0), message, previous?.failedRuns ?: 0)
      return when {
        outcome == DONE -> next.copy(failedRuns = 0)
        next.failed && retry?.failed != true -> next.copy(failedRuns = next.failedRuns + 1)
        else -> next
      }
    }
  }
}

/** The next time, in ms, that the local clock in `zone` reads `minute` minutes past midnight. */
internal fun nextRun(now: Long, minute: Int, zone: TimeZone = TimeZone.getDefault()): Long {
  val next = Calendar.getInstance(zone).apply {
    timeInMillis = now
    set(Calendar.HOUR_OF_DAY, minute / 60)
    set(Calendar.MINUTE, minute % 60)
    set(Calendar.SECOND, 0)
    set(Calendar.MILLISECOND, 0)
  }
  if (next.timeInMillis <= now) {
    next.add(Calendar.DAY_OF_MONTH, 1)
    // A nonexistent local time can have been normalized on a daylight saving transition.
    next.set(Calendar.HOUR_OF_DAY, minute / 60)
    next.set(Calendar.MINUTE, minute % 60)
  }
  return next.timeInMillis
}

/**
 * Whether a run Android stopped is worth repeating today. One that used up its whole time without
 * finishing a single file would only start the same file over.
 */
internal fun retryAfterStop(outOfTime: Boolean, sentAny: Boolean) = !outOfTime || sentAny
