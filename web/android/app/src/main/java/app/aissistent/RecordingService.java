package app.aissistent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * Android takes the microphone away from an app that is not on the screen, unless it shows a notification like this one.
 * The recording itself happens in the page, see web/src/recorder.ts.
 */
public class RecordingService extends Service {

    private static final String CHANNEL = "recording";
    private static final int ID = 1;
    private static RecordingService running;
    private PowerManager.WakeLock awake;

    /** Has to begin while the app is on the screen. After that only the text changes, which is always allowed. */
    static void show(Context context, String channel, String title, String text) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, channel, NotificationManager.IMPORTANCE_LOW));
        if (running != null) {
            manager.notify(ID, running.notification(title, text));
            return;
        }
        Intent intent = new Intent(context, RecordingService.class).putExtra("title", title).putExtra("text", text);
        context.startService(intent);
    }

    static void hide(Context context) {
        context.stopService(new Intent(context, RecordingService.class));
    }

    private Notification notification(String title, String text) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(getColor(R.color.ic_launcher_background))
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        running = this;
        Notification notification = notification(intent.getStringExtra("title"), intent.getStringExtra("text"));
        try {
            ServiceCompat.startForeground(this, ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } catch (RuntimeException e) {
            // The app left the screen in this very moment, or lost the permission for the microphone.
            stopSelf();
            return START_NOT_STICKY;
        }
        if (awake == null) {
            // Without this the phone can sleep between two pieces of sound.
            awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aissistent:recording");
            awake.acquire(12 * 60 * 60 * 1000L);
        }
        // After a crash there is no page any more that records.
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running = null;
        if (awake != null && awake.isHeld()) awake.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
