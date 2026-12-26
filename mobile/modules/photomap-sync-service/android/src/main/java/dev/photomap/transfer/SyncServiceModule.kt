package dev.photomap.transfer

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyncServiceModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var owner: Context? = null
  private var runId: Int? = null

  override fun definition() = ModuleDefinition {
    Name("PhotomapSyncService")
    Events("onServiceStopped", "onDailySyncStopped")

    AsyncFunction("getDailySchedule") {
      val context = requireNotNull(runtime.reactContext).applicationContext
      DailySchedule.load(context).also { DailySchedule.ensureQueued(context, it) }.toMap()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setDailySchedule") { enabled: Boolean, minute: Int, skipLowBattery: Boolean ->
      require(minute in 0..1439)
      val context = requireNotNull(runtime.reactContext).applicationContext
      DailySchedule.save(context, DailySchedule(enabled, minute, skipLowBattery))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("isDailySyncActive") { run: Int ->
      DailySyncJob.activeRun == run
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getDailyStatus") {
      DailyReport.load(requireNotNull(runtime.reactContext).applicationContext)?.toMap()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("saveDailyStatus") { due: Double, outcome: String, uploaded: Int, message: String? ->
      val context = requireNotNull(runtime.reactContext).applicationContext
      DailyReport.record(context, due.toLong(), outcome, uploaded, message)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("dailySyncProgressed") { run: Int ->
      DailySyncJob.progressed(run)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("finishDailySync") { run: Int, retry: Boolean ->
      DailySyncJob.finishing(run, retry)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("listFolders") {
      PhoneFolders.list(requireNotNull(runtime.reactContext))
    }

    AsyncFunction("foldersBetween") { from: Double, to: Double ->
      PhoneFolders.between(requireNotNull(runtime.reactContext), from.toLong(), to.toLong())
    }

    OnStartObserving("onDailySyncStopped") {
      DailySyncJob.onStopped = { run, outOfTime ->
        sendEvent("onDailySyncStopped", mapOf("run" to run, "outOfTime" to outOfTime))
      }
    }
    OnStopObserving("onDailySyncStopped") { DailySyncJob.onStopped = null }

    AsyncFunction("start") { id: Int ->
      val react = requireNotNull(runtime.reactContext)
      val context = react.applicationContext
      val receiver = object : ResultReceiver(main) {
        override fun onReceiveResult(code: Int, data: Bundle?) {
          if (code == SyncService.READY) {
            // Even a cancelled start must promote before we call stopService.
            if (runId == id) owner = context
            if (runId == null) context.stopService(Intent(context, SyncService::class.java))
          } else if (runId == id) {
            sendEvent("onServiceStopped", mapOf("id" to id, "timeout" to (code == SyncService.TIMEOUT)))
          }
        }
      }
      val intent = Intent(context, SyncService::class.java).putExtra("receiver", receiver)
      val component = if (Build.VERSION.SDK_INT >= 26) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      checkNotNull(component)
      owner = null
      runId = id

      // RN pauses timers on host pause unless a headless task is active. This task
      // waits for the existing JS run, including the gaps between native uploads.
      val data = Arguments.createMap().apply { putInt("id", id) }
      HeadlessJsTaskContext.getInstance(react).startTask(
        HeadlessJsTaskConfig("PhotomapSync", data, 0L, true)
      )
      Unit
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { id: Int ->
      if (runId == id) stop()
    }.runOnQueue(Queues.MAIN)

    OnDestroy { main.post { stop() } }
  }

  private fun stop() {
    owner?.let { it.stopService(Intent(it, SyncService::class.java)) }
    owner = null
    runId = null
  }
}
