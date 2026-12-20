package dev.photomap.transfer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.ResultReceiver
import android.util.Log

// The existing upload loop owns the queue. Keep its process and CPU active while the UI is paused.
class SyncService : Service() {
  private val channel = "photomap_sync"
  private var wakeLock: PowerManager.WakeLock? = null

  companion object {
    const val FAILED = 0
    const val READY = 1
    const val TIMEOUT = 2
  }

  private var receiver: ResultReceiver? = null

  private fun promote() {
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(
        NotificationChannel(channel, "Photo sync", NotificationManager.IMPORTANCE_LOW)
      )
      Notification.Builder(this, channel)
    } else {
      Notification.Builder(this)
    }
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE))
    }
    val notification = builder
      .setSmallIcon(android.R.drawable.stat_sys_upload)
      .setContentTitle("Syncing photos and videos")
      .setContentText("Tap to view progress or stop syncing.")
      .setOngoing(true)
      .build()
    startForeground(1, notification)

    val power = requireNotNull(getSystemService(PowerManager::class.java))
    if (wakeLock?.isHeld == true) return
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Photomap:Sync").apply {
      acquire(6 * 60 * 60 * 1000L)
    }
  }

  override fun onBind(intent: Intent?) = null

  @Suppress("DEPRECATION")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    receiver = intent?.getParcelableExtra("receiver")
    try {
      promote()
      receiver?.send(READY, null)
    } catch (e: RuntimeException) {
      // Android can revoke foreground eligibility between request and promotion.
      Log.w("Photomap", "Could not keep sync in the foreground", e)
      receiver?.send(FAILED, null)
      stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    receiver?.send(TIMEOUT, null)
    stopSelf()
  }

  override fun onDestroy() {
    wakeLock?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }
}
