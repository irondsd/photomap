package dev.photomap.transfer

import java.text.SimpleDateFormat
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NextRunTest {
  private fun next(zone: String, now: String, minute: Int): String {
    val tz = TimeZone.getTimeZone(zone)
    val format = SimpleDateFormat("yyyy-MM-dd HH:mm:ss").apply { timeZone = tz }
    return format.format(nextRun(requireNotNull(format.parse(now)).time, minute, tz))
  }

  private val home = "America/Argentina/Buenos_Aires"

  @Test fun laterToday() = assertEquals("2026-12-20 23:30:00", next(home, "2026-12-20 16:00:05", 23 * 60 + 30))

  @Test fun alreadyPassedMovesToTomorrow() = assertEquals("2027-01-01 02:00:00", next(home, "2026-12-31 16:00:05", 120))

  @Test fun exactlyNowMovesToTomorrow() = assertEquals("2026-12-21 02:00:00", next(home, "2026-12-20 02:00:00", 120))

  @Test fun midnight() = assertEquals("2026-12-21 00:00:00", next(home, "2026-12-20 23:59:59", 0))

  @Test fun aTimeTheClockSkipsRunsAnHourLaterAndThenGoesBack() {
    assertEquals("2026-03-08 03:30:00", next("America/New_York", "2026-03-07 02:30:05", 150))
    assertEquals("2026-03-09 02:30:00", next("America/New_York", "2026-03-08 03:30:05", 150))
  }

  @Test fun aTimeTheClockRepeatsStaysOnTheHour() {
    assertEquals("2026-11-01 01:30:00", next("America/New_York", "2026-10-31 01:30:05", 90))
    assertEquals("2026-11-02 01:30:00", next("America/New_York", "2026-11-01 01:30:05", 90))
  }
}

class DailyStatusTest {
  private fun DailyStatus?.then(due: Long, outcome: String, uploaded: Int = 0, message: String? = null) =
    DailyStatus.after(this, due, due + 1, outcome, uploaded, message)

  private val none: DailyStatus? = null

  @Test fun retriesOfOneDayCountAsOneFailureAndAddUpWhatTheySent() {
    val status = none.then(1, "failed", 5, "Lost it").then(1, "settings", 2)
    assertEquals(1, status.failedRuns)
    assertEquals(7, status.uploaded)
    val done = status.then(1, "done", 3)
    assertEquals(0, done.failedRuns)
    assertEquals(10, done.uploaded)
    assertEquals(null, done.message)
  }

  @Test fun failedDaysAddUpUntilOneFinishes() {
    val third = none.then(1, "failed", 4).then(2, "failed").then(3, "settings")
    assertEquals(DailyStatus.WARN_AFTER, third.failedRuns)
    assertEquals(0, third.uploaded)
    assertEquals(0, third.then(4, "done").failedRuns)
  }

  @Test fun aSkippedDayIsNotAFailureAndDoesNotHideOthers() {
    val status = none.then(1, "failed").then(2, "skipped")
    assertFalse(status.failed)
    assertEquals(1, status.failedRuns)
    assertEquals(2, status.then(3, "failed").failedRuns)
  }

  @Test fun onlyARunThatRanOutOfTimeWithNothingSentIsLeftForTomorrow() {
    assertFalse(retryAfterStop(outOfTime = true, sentAny = false))
    assertTrue(retryAfterStop(outOfTime = true, sentAny = true))
    assertTrue(retryAfterStop(outOfTime = false, sentAny = false))
  }
}
