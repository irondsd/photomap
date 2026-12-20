package dev.photomap.transfer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

private const val DUE = "due"

private fun preferences(context: Context) = context.getSharedPreferences("daily-photo-sync", Context.MODE_PRIVATE)

internal data class DailySchedule(val enabled: Boolean, val minute: Int, val skipLowBattery: Boolean) {
  fun toMap() = mapOf("enabled" to enabled, "minute" to minute, "skipLowBattery" to skipLowBattery)

  companion object {
    /** Enough for a running job, an older one's pending retry, and tomorrow's. */
    private val JOBS = listOf(7400, 7401, 7402)

    /** Doubles after each retry, up to Android's cap of five hours. */
    private const val RETRY_DELAY_MS = 15 * 60_000L

    fun load(context: Context) = preferences(context).let {
      DailySchedule(it.getBoolean("enabled", false), it.getInt("minute", 120), it.getBoolean("skipLowBattery", true))
    }

    fun save(context: Context, schedule: DailySchedule) {
      replace(context, schedule)
      preferences(context).edit()
        .putBoolean("enabled", schedule.enabled)
        .putInt("minute", schedule.minute)
        .putBoolean("skipLowBattery", schedule.skipLowBattery)
        .apply()
      if (!schedule.enabled) DailyReport.clear(context)
    }

    fun ensureQueued(context: Context, schedule: DailySchedule) {
      val jobs = context.getSystemService(JobScheduler::class.java)
      if (schedule.enabled && JOBS.all { jobs.getPendingJob(it) == null }) enqueue(context, schedule, JOBS.first())
    }

    fun replace(context: Context, schedule: DailySchedule) {
      val jobs = context.getSystemService(JobScheduler::class.java)
      if (schedule.enabled) enqueue(context, schedule, JOBS.first()) else jobs.cancel(JOBS.first())
      JOBS.drop(1).forEach(jobs::cancel)
    }

    /** Queues the next day's job. Reusing the id of a `running` job would stop it, so those are left alone. */
    fun enqueueNext(context: Context, schedule: DailySchedule, running: Set<Int>) {
      val jobs = context.getSystemService(JobScheduler::class.java)
      val free = JOBS - running
      // An earlier day's pending retry would only repeat what this run does.
      free.drop(1).forEach(jobs::cancel)
      enqueue(context, schedule, free.first())
    }

    private fun enqueue(context: Context, schedule: DailySchedule, jobId: Int) {
      val now = System.currentTimeMillis()
      val due = nextRun(now, schedule.minute)
      val job = JobInfo.Builder(jobId, ComponentName(context, DailySyncJob::class.java))
        .setMinimumLatency(due - now)
        .setBackoffCriteria(RETRY_DELAY_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
        .setExtras(PersistableBundle().apply { putLong(DUE, due) })
        .setPersisted(true)
        .apply {
          // The computer is only reachable over the local network, so mobile data never helps.
          if (Build.VERSION.SDK_INT >= 28) {
            setRequiredNetwork(
              NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                // Wifi that a VPN runs over still counts.
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build()
            )
          } else {
            setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
          }
        }
        .build()
      check(context.getSystemService(JobScheduler::class.java).schedule(job) == JobScheduler.RESULT_SUCCESS) {
        "Android couldn't schedule the next sync."
      }
    }
  }
}

/** Keeps the last scheduled sync's outcome for the app to show, and speaks up when they keep failing. */
internal object DailyReport {
  private const val CHANNEL = "photomap_sync_problems"
  private const val NOTIFICATION = 2

  fun load(context: Context): DailyStatus? = preferences(context).run {
    val outcome = getString("status.outcome", null) ?: return null
    DailyStatus(
      due = getLong("status.due", 0),
      at = getLong("status.at", 0),
      outcome = outcome,
      uploaded = getInt("status.uploaded", 0),
      message = getString("status.message", null),
      failedRuns = getInt("status.failedRuns", 0),
    )
  }

  fun record(context: Context, due: Long, outcome: String, uploaded: Int, message: String?) {
    // Turned off, or unpaired, while the run was ending.
    if (!DailySchedule.load(context).enabled) return
    val previous = load(context)
    val status = DailyStatus.after(previous, due, System.currentTimeMillis(), outcome, uploaded, message)
    preferences(context).edit()
      .putLong("status.due", status.due)
      .putLong("status.at", status.at)
      .putString("status.outcome", status.outcome)
      .putInt("status.uploaded", status.uploaded)
      .putString("status.message", status.message)
      .putInt("status.failedRuns", status.failedRuns)
      .apply()
    val notifications = context.getSystemService(NotificationManager::class.java)
    if (status.outcome == DailyStatus.DONE) notifications.cancel(NOTIFICATION)
    else if (status.failedRuns == DailyStatus.WARN_AFTER && previous?.failedRuns != status.failedRuns) {
      notifications.notify(NOTIFICATION, warning(context, status))
    }
  }

  fun clear(context: Context) {
    preferences(context).edit().apply {
      listOf("due", "at", "outcome", "uploaded", "message", "failedRuns").forEach { remove("status.$it") }
    }.apply()
    context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
  }

  private fun warning(context: Context, status: DailyStatus): Notification {
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, "Sync problems", NotificationManager.IMPORTANCE_DEFAULT)
      )
      Notification.Builder(context, CHANNEL)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context)
    }
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE))
    }
    val text = status.message ?: "Open Photomap to sync now."
    return builder
      .setSmallIcon(android.R.drawable.stat_notify_error)
      .setContentTitle("The last ${status.failedRuns} daily syncs didn't finish")
      .setContentText(text)
      .setStyle(Notification.BigTextStyle().bigText(text))
      .setAutoCancel(true)
      .build()
  }
}

class SyncClockReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    runCatching { DailySchedule.replace(context, DailySchedule.load(context)) }
      .onFailure { Log.w("Photomap", "Could not update daily sync after a clock change", it) }
  }
}

class DailySyncJob : JobService(), ReactInstanceEventListener, HeadlessJsTaskEventListener {
  private val main = Handler(Looper.getMainLooper())
  private val host get() = (application as ReactApplication).reactHost
  private var job: JobParameters? = null
  private var taskId: Int? = null
  private var tasks: HeadlessJsTaskContext? = null
  private var run = 0
  private val startupTimeout = Runnable { failToStart() }

  companion object {
    // Job callbacks and the module's schedule methods run on the main thread.
    internal var activeRun: Int? = null
      private set
    internal var onStopped: ((run: Int, outOfTime: Boolean) -> Unit)? = null
    private var nextRun = 0

    /** Whether to try again today. Stays true for a JS task that ends without saying. */
    private var retry = true
    private var sentAny = false

    internal fun progressed(run: Int) {
      if (activeRun == run) sentAny = true
    }

    internal fun finishing(run: Int, retry: Boolean) {
      if (activeRun == run) this.retry = retry
    }
  }

  override fun onStartJob(params: JobParameters): Boolean {
    val schedule = DailySchedule.load(this)
    if (!schedule.enabled) return false
    // Queue tomorrow before doing any work. A stopped process won't break the schedule.
    runCatching { DailySchedule.enqueueNext(this, schedule, setOfNotNull(params.jobId, job?.jobId)) }
      .onFailure { Log.w("Photomap", "Could not queue the next daily sync", it) }
    if (job != null) return false
    if (schedule.skipLowBattery) {
      val level = getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
      if (level in 0..19) {
        DailyReport.record(this, params.extras.getLong(DUE), DailyStatus.SKIPPED, 0, "The battery was below 20%.")
        return false
      }
    }
    val reactHost = host ?: return false
    job = params
    run = ++nextRun
    activeRun = run
    retry = true
    sentAny = false
    main.postDelayed(startupTimeout, 60_000)
    reactHost.addReactInstanceEventListener(this)
    reactHost.currentReactContext?.takeIf { it.hasActiveReactInstance() }?.let(::onReactContextInitialized)
      ?: reactHost.start()
    return true
  }

  override fun onReactContextInitialized(context: ReactContext) {
    val params = job ?: return
    if (taskId != null) return
    host?.removeReactInstanceEventListener(this)
    try {
      val taskContext = HeadlessJsTaskContext.getInstance(context)
      tasks = taskContext
      taskContext.addTaskEventListener(this)
      val data = Arguments.createMap().apply {
        putInt("run", run)
        putDouble(DUE, params.extras.getLong(DUE).toDouble())
      }
      taskId = taskContext.startTask(HeadlessJsTaskConfig("PhotomapDailySync", data, 0L, true))
      main.removeCallbacks(startupTimeout)
    } catch (e: RuntimeException) {
      Log.w("Photomap", "Could not start the daily photo sync", e)
      main.post { failToStart() }
    }
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (this.taskId == taskId) complete()
  }

  override fun onStopJob(params: JobParameters): Boolean {
    if (job?.jobId != params.jobId) return false
    val outOfTime = Build.VERSION.SDK_INT >= 31 &&
      (params.stopReason == JobParameters.STOP_REASON_TIMEOUT || params.stopReason == JobParameters.STOP_REASON_QUOTA)
    val again = retryAfterStop(outOfTime, sentAny)
    clear(outOfTime)
    return again
  }

  override fun onDestroy() {
    clear()
    super.onDestroy()
  }

  private fun failToStart() {
    val params = job ?: return
    DailyReport.record(this, params.extras.getLong(DUE), DailyStatus.FAILED, 0, "Photomap couldn't start in the background.")
    complete()
  }

  private fun complete() {
    val params = job ?: return
    val again = retry
    clear()
    jobFinished(params, again)
  }

  private fun clear(outOfTime: Boolean = false) {
    if (job == null) return
    job = null
    if (activeRun == run) {
      activeRun = null
      onStopped?.invoke(run, outOfTime)
    }
    main.removeCallbacks(startupTimeout)
    host?.removeReactInstanceEventListener(this)
    tasks?.removeTaskEventListener(this)
    tasks = null
    taskId = null
  }
}
