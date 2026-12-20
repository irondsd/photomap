package dev.photomap.transfer

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.Calendar

internal data class DailySchedule(val enabled: Boolean, val minute: Int, val skipLowBattery: Boolean) {
  fun toMap() = mapOf("enabled" to enabled, "minute" to minute, "skipLowBattery" to skipLowBattery)

  companion object {
    private const val FIRST_JOB = 7400
    private const val SECOND_JOB = 7401

    private fun preferences(context: Context) =
      context.getSharedPreferences("daily-photo-sync", Context.MODE_PRIVATE)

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
    }

    fun ensureQueued(context: Context, schedule: DailySchedule) {
      val jobs = context.getSystemService(JobScheduler::class.java)
      if (schedule.enabled && jobs.getPendingJob(FIRST_JOB) == null && jobs.getPendingJob(SECOND_JOB) == null) {
        enqueue(context, schedule, FIRST_JOB)
      }
    }

    fun replace(context: Context, schedule: DailySchedule) {
      val jobs = context.getSystemService(JobScheduler::class.java)
      if (schedule.enabled) enqueue(context, schedule, FIRST_JOB)
      else jobs.cancel(FIRST_JOB)
      jobs.cancel(SECOND_JOB)
    }

    fun enqueueNext(context: Context, schedule: DailySchedule, currentId: Int) {
      enqueue(context, schedule, if (currentId == FIRST_JOB) SECOND_JOB else FIRST_JOB)
    }

    private fun enqueue(context: Context, schedule: DailySchedule, jobId: Int) {
      val now = Calendar.getInstance()
      val next = (now.clone() as Calendar).apply {
        set(Calendar.HOUR_OF_DAY, schedule.minute / 60)
        set(Calendar.MINUTE, schedule.minute % 60)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
        if (!after(now)) {
          add(Calendar.DAY_OF_MONTH, 1)
          // A nonexistent local time can have been normalized on a daylight saving transition.
          set(Calendar.HOUR_OF_DAY, schedule.minute / 60)
          set(Calendar.MINUTE, schedule.minute % 60)
        }
      }
      val job = JobInfo.Builder(jobId, ComponentName(context, DailySyncJob::class.java))
        .setMinimumLatency(next.timeInMillis - now.timeInMillis)
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setPersisted(true)
        .build()
      check(context.getSystemService(JobScheduler::class.java).schedule(job) == JobScheduler.RESULT_SUCCESS) {
        "Android couldn't schedule the next sync."
      }
    }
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
  private val startupTimeout = Runnable { complete() }

  companion object {
    // Job callbacks and the module's schedule methods run on the main thread.
    internal var activeRun: Int? = null
      private set
    internal var onStopped: ((Int) -> Unit)? = null
    private var nextRun = 0
  }

  override fun onStartJob(params: JobParameters): Boolean {
    val schedule = DailySchedule.load(this)
    if (!schedule.enabled) return false
    // Queue tomorrow before doing any work. A stopped process won't break the schedule.
    runCatching { DailySchedule.enqueueNext(this, schedule, params.jobId) }
      .onFailure { Log.w("Photomap", "Could not queue the next daily sync", it) }
    if (schedule.skipLowBattery) {
      val level = getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
      if (level in 0..19) return false
    }
    if (job != null) return false
    val reactHost = host ?: return false
    job = params
    run = ++nextRun
    activeRun = run
    main.postDelayed(startupTimeout, 60_000)
    reactHost.addReactInstanceEventListener(this)
    reactHost.currentReactContext?.takeIf { it.hasActiveReactInstance() }?.let(::onReactContextInitialized)
      ?: reactHost.start()
    return true
  }

  override fun onReactContextInitialized(context: ReactContext) {
    if (job == null || taskId != null) return
    host?.removeReactInstanceEventListener(this)
    try {
      val taskContext = HeadlessJsTaskContext.getInstance(context)
      tasks = taskContext
      taskContext.addTaskEventListener(this)
      val data = Arguments.createMap().apply { putInt("run", run) }
      taskId = taskContext.startTask(HeadlessJsTaskConfig("PhotomapDailySync", data, 0L, true))
      main.removeCallbacks(startupTimeout)
    } catch (e: RuntimeException) {
      Log.w("Photomap", "Could not start the daily photo sync", e)
      main.post { complete() }
    }
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (this.taskId == taskId) complete()
  }

  override fun onStopJob(params: JobParameters): Boolean {
    if (job?.jobId == params.jobId) clear()
    return false
  }

  override fun onDestroy() {
    clear()
    super.onDestroy()
  }

  private fun complete() {
    val params = job ?: return
    clear()
    jobFinished(params, false)
  }

  private fun clear() {
    if (job == null) return
    job = null
    if (activeRun == run) {
      activeRun = null
      onStopped?.invoke(run)
    }
    main.removeCallbacks(startupTimeout)
    host?.removeReactInstanceEventListener(this)
    tasks?.removeTaskEventListener(this)
    tasks = null
    taskId = null
  }
}
