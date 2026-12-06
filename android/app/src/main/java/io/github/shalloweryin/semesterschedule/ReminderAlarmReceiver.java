package io.github.shalloweryin.semesterschedule;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/** Receives exact alarms without requiring the Capacitor WebView process to be alive. */
public class ReminderAlarmReceiver extends BroadcastReceiver {
    private static final String PREFS = "native_reminder_store_v3";
    private static final String RECORDS = "records";
    private static final String EVENTS = "events";
    private static final String ACTION_FIRE = "io.github.shalloweryin.semesterschedule.REMINDER_FIRE";
    private static final int MAX_DIAGNOSTICS = 80;
    private static final long HEALTH_LATE_GRACE_MS = 3 * 60_000L;
    private static final long MISSED_REMINDER_WINDOW_MS = 15 * 60_000L;
    private static final long RECOVERY_DELAY_MS = 5_000L;
    // This cache is deliberately reset by process death. A saved record is not proof Android
    // still has the alarm after a force-stop, time change, or reboot.
    private static final Map<Integer, String> REGISTERED_ALARMS = new HashMap<>();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_FIRE.equals(intent.getAction())) return;
        fire(context, intent);
    }

    private static synchronized void fire(Context context, Intent intent) {
        int id = intent.getIntExtra("id", 0);
        JSONObject record = findRecord(context, id);
        if (record == null) return;
        long triggerAt = record.optLong("triggerAt");
        if (intent.getLongExtra("triggerAt", triggerAt) != triggerAt) return;
        String key = record.optString("key", "");
        long receivedAt = System.currentTimeMillis();
        boolean repeatingHealth = record.optInt("repeatIntervalMinutes") > 0;
        recordDiagnostic(context, "received", id, key);
        cancelAlarm(context, id);
        removeRecord(context, id);
        if (!repeatingHealth || receivedAt - triggerAt <= HEALTH_LATE_GRACE_MS) {
            postNotification(context, id, record.optString("title"), record.optString("body"), key);
        } else {
            recordDiagnostic(context, "health_late_skipped", id, String.valueOf(receivedAt - triggerAt));
        }
        if (repeatingHealth) {
            try {
                long nextTrigger = HealthReminderSlotCalculator.nextSlotAfter(
                    receivedAt,
                    record.optInt("repeatIntervalMinutes"),
                    record.optInt("windowStartMinutes"),
                    record.optInt("windowEndMinutes")
                );
                record.put("triggerAt", nextTrigger);
                record.put("plannedAt", nextTrigger);
                record.put("sig", "health:" + nextTrigger);
                upsertAndSchedule(context, record);
            } catch (Exception error) {
                recordDiagnostic(context, "health_repeat_error", id, error.getClass().getSimpleName());
            }
        }
    }

    public static JSONObject createRecord(int id, String title, String body, String key, String sig, long triggerAt) {
        JSONObject record = new JSONObject();
        try {
            record.put("id", id);
            record.put("title", title == null ? "日程提醒" : title);
            record.put("body", body == null ? "你有一条日程提醒" : body);
            record.put("key", key == null ? "" : key);
            record.put("sig", sig == null ? "" : sig);
            record.put("triggerAt", triggerAt);
            record.put("plannedAt", triggerAt);
        } catch (Exception ignored) {
            // Values above are primitive and safe for JSONObject.
        }
        return record;
    }

    public static synchronized void reconcile(Context context, JSArray desired) throws Exception {
        JSONArray current = readRecords(context);
        Map<Integer, JSONObject> previous = new HashMap<>();
        for (int index = 0; index < current.length(); index += 1) {
            JSONObject record = current.optJSONObject(index);
            if (record != null) previous.put(record.optInt("id"), record);
        }
        long now = System.currentTimeMillis();
        JSONArray next = new JSONArray();
        for (int index = 0; index < desired.length(); index += 1) {
            JSONObject item = desired.getJSONObject(index);
            int id = item.getInt("id");
            long triggerAt = item.getLong("triggerAt");
            JSONObject record;
            if (triggerAt > now) {
                record = createRecord(id, item.optString("title", "日程提醒"), item.optString("body", "你有一条日程提醒"),
                    item.optString("key", ""), item.optString("sig", ""), triggerAt);
            } else {
                record = previous.get(id);
                if (now - triggerAt > MISSED_REMINDER_WINDOW_MS || !sameReminder(record, item)) continue;
                // A pending expired occurrence was already arranged. Keep it if Android can
                // still deliver it, or re-arm it once after the process or system recovers.
                record.put("plannedAt", triggerAt);
                recoverDue(context, record, now);
            }
            previous.remove(id);
            next.put(record);
        }
        for (JSONObject item : previous.values()) {
            long triggerAt = item.optLong("triggerAt");
            String key = item.optString("key", "");
            if (key.startsWith("test:") && now - item.optLong("plannedAt", triggerAt) <= MISSED_REMINDER_WINDOW_MS) {
                recoverDue(context, item, now);
                next.put(item);
            } else if (key.startsWith("health") && triggerAt > now) {
                next.put(item);
            } else {
                cancelAlarm(context, item.optInt("id"));
            }
        }
        writeRecords(context, next);
        for (int index = 0; index < next.length(); index += 1) schedule(context, next.getJSONObject(index));
    }

    private static boolean sameReminder(JSONObject saved, JSONObject desired) {
        return saved != null && saved.optString("key").equals(desired.optString("key"))
            && saved.optString("sig").equals(desired.optString("sig"));
    }

    private static void recoverDue(Context context, JSONObject record, long now) throws Exception {
        long triggerAt = record.optLong("triggerAt");
        if (triggerAt <= now && !isRegistered(context, record)) {
            record.put("plannedAt", record.optLong("plannedAt", triggerAt));
            record.put("triggerAt", now + RECOVERY_DELAY_MS);
        }
    }

    public static synchronized void upsertAndSchedule(Context context, JSONObject record) throws Exception {
        JSONArray current = readRecords(context);
        JSONArray next = new JSONArray();
        int id = record.getInt("id");
        for (int index = 0; index < current.length(); index += 1) {
            JSONObject item = current.optJSONObject(index);
            if (item != null && item.optInt("id") != id) next.put(item);
        }
        next.put(record);
        writeRecords(context, next);
        schedule(context, record);
    }

    public static synchronized void restore(Context context) {
        REGISTERED_ALARMS.clear();
        JSONArray current = readRecords(context);
        JSONArray future = new JSONArray();
        long now = System.currentTimeMillis();
        for (int index = 0; index < current.length(); index += 1) {
            JSONObject record = current.optJSONObject(index);
            if (record == null) continue;
            long triggerAt = record.optLong("triggerAt");
            try {
                if (record.optInt("repeatIntervalMinutes") > 0) {
                    long nextTrigger = HealthReminderSlotCalculator.nextSlotAfter(
                        now,
                        record.optInt("repeatIntervalMinutes"),
                        record.optInt("windowStartMinutes"),
                        record.optInt("windowEndMinutes")
                    );
                    record.put("triggerAt", nextTrigger);
                    record.put("plannedAt", nextTrigger);
                    record.put("sig", "health:" + nextTrigger);
                    future.put(record);
                    schedule(context, record);
                } else if (triggerAt > now) {
                    future.put(record);
                    schedule(context, record);
                } else if (now - record.optLong("plannedAt", triggerAt) <= MISSED_REMINDER_WINDOW_MS) {
                    recoverDue(context, record, now);
                    future.put(record);
                    schedule(context, record);
                } else {
                    cancelAlarm(context, record.optInt("id"));
                }
            } catch (Exception error) {
                recordDiagnostic(context, "restore_error", record.optInt("id"), error.getClass().getSimpleName());
            }
        }
        writeRecords(context, future);
        recordDiagnostic(context, "restored", 0, String.valueOf(future.length()));
    }

    private static void schedule(Context context, JSONObject record) throws Exception {
        if (isRegistered(context, record)) return;
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) throw new IllegalStateException("AlarmManager unavailable");
        int id = record.getInt("id");
        long triggerAt = record.getLong("triggerAt");
        PendingIntent pending = alarmIntent(context, record, PendingIntent.FLAG_UPDATE_CURRENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pending);
        } else {
            manager.setExact(AlarmManager.RTC_WAKEUP, triggerAt, pending);
        }
        REGISTERED_ALARMS.put(id, registrationKey(record));
        recordDiagnostic(context, "scheduled", id, String.valueOf(triggerAt));
    }

    private static String registrationKey(JSONObject record) {
        return record.optLong("triggerAt") + "\n" + record.optString("key") + "\n" + record.optString("sig");
    }

    private static boolean isRegistered(Context context, JSONObject record) {
        return registrationKey(record).equals(REGISTERED_ALARMS.get(record.optInt("id")))
            && alarmIntent(context, record, PendingIntent.FLAG_NO_CREATE) != null;
    }

    private static PendingIntent alarmIntent(Context context, JSONObject record, int baseFlags) {
        Intent intent = new Intent(context, ReminderAlarmReceiver.class);
        intent.setAction(ACTION_FIRE);
        int id = record.optInt("id");
        intent.putExtra("id", id);
        intent.putExtra("triggerAt", record.optLong("triggerAt"));
        int flags = baseFlags;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, id, intent, flags);
    }

    private static void cancelAlarm(Context context, int id) {
        REGISTERED_ALARMS.remove(id);
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        JSONObject record = createRecord(id, "", "", "", "", 0);
        PendingIntent pending = alarmIntent(context, record, PendingIntent.FLAG_NO_CREATE);
        if (manager != null && pending != null) manager.cancel(pending);
        if (pending != null) pending.cancel();
    }

    public static synchronized void cancelAll(Context context) {
        JSONArray current = readRecords(context);
        for (int index = 0; index < current.length(); index += 1) {
            JSONObject record = current.optJSONObject(index);
            if (record != null) cancelAlarm(context, record.optInt("id"));
        }
        writeRecords(context, new JSONArray());
        recordDiagnostic(context, "cancelled_all", 0, String.valueOf(current.length()));
    }

    public static synchronized void cancelById(Context context, int id) {
        if (findRecord(context, id) == null) return;
        cancelAlarm(context, id);
        removeRecord(context, id);
        recordDiagnostic(context, "cancelled", id, "");
    }

    public static synchronized void cancelByKey(Context context, String key) {
        JSONArray current = readRecords(context);
        for (int index = 0; index < current.length(); index++) {
            JSONObject record = current.optJSONObject(index);
            if (record != null && key.equals(record.optString("key"))) cancelById(context, record.optInt("id"));
        }
    }

    private static synchronized void removeRecord(Context context, int id) {
        JSONArray current = readRecords(context);
        JSONArray next = new JSONArray();
        for (int index = 0; index < current.length(); index += 1) {
            JSONObject record = current.optJSONObject(index);
            if (record != null && record.optInt("id") != id) next.put(record);
        }
        writeRecords(context, next);
    }

    public static void postNotification(Context context, int id, String title, String body, String key) {
        ReminderSupportPlugin.ensureChannel(context);
        Intent launch = new Intent(context, MainActivity.class);
        launch.setAction(Intent.ACTION_VIEW);
        launch.setData(Uri.parse("semesterschedule://notification?key=" + Uri.encode(key == null ? "" : key)));
        launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentIntent = PendingIntent.getActivity(context, id, launch, flags);

        Notification publicVersion = new NotificationCompat.Builder(context, ReminderSupportPlugin.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("日程提醒")
            .setContentText("你有一条日程提醒")
            .build();
        Notification notification = new NotificationCompat.Builder(context, ReminderSupportPlugin.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title == null || title.isEmpty() ? "日程提醒" : title)
            .setContentText(body == null || body.isEmpty() ? "你有一条日程提醒" : body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setLights(0xff3157d5, 700, 1800)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)
            .build();
        try {
            NotificationManagerCompat.from(context).notify(id, notification);
            recordDiagnostic(context, "notified", id, key == null ? "" : key);
        } catch (SecurityException error) {
            recordDiagnostic(context, "notify_denied", id, error.getClass().getSimpleName());
        }
    }

    public static synchronized int scheduledCount(Context context) {
        return readRecords(context).length();
    }

    public static synchronized long nextTriggerAt(Context context) {
        JSONArray records = readRecords(context);
        long next = 0;
        for (int index = 0; index < records.length(); index += 1) {
            JSONObject record = records.optJSONObject(index);
            if (record == null) continue;
            long at = record.optLong("triggerAt");
            if (at > 0 && (next == 0 || at < next)) next = at;
        }
        return next;
    }

    public static synchronized void recordDiagnostic(Context context, String stage, int id, String detail) {
        JSONArray current = diagnostics(context);
        JSONArray next = new JSONArray();
        JSONObject event = new JSONObject();
        try {
            event.put("at", System.currentTimeMillis());
            event.put("stage", stage);
            event.put("id", id);
            event.put("detail", detail == null ? "" : detail);
            next.put(event);
            int keep = Math.min(current.length(), MAX_DIAGNOSTICS - 1);
            for (int index = 0; index < keep; index += 1) next.put(current.opt(index));
        } catch (Exception ignored) {
            // Diagnostic logging must never prevent a reminder.
        }
        prefs(context).edit().putString(EVENTS, next.toString()).apply();
    }

    public static synchronized JSArray diagnostics(Context context) {
        try {
            return new JSArray(prefs(context).getString(EVENTS, "[]"));
        } catch (Exception ignored) {
            return new JSArray();
        }
    }

    public static synchronized long lastStageAt(Context context, String stage) {
        JSArray events = diagnostics(context);
        for (int index = 0; index < events.length(); index += 1) {
            JSONObject event = events.optJSONObject(index);
            if (event != null && stage.equals(event.optString("stage"))) return event.optLong("at");
        }
        return 0;
    }

    private static JSONArray readRecords(Context context) {
        try {
            return new JSONArray(prefs(context).getString(RECORDS, "[]"));
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }

    private static JSONObject findRecord(Context context, int id) {
        JSONArray records = readRecords(context);
        for (int index = 0; index < records.length(); index += 1) {
            JSONObject record = records.optJSONObject(index);
            if (record != null && record.optInt("id") == id) return record;
        }
        return null;
    }

    private static void writeRecords(Context context, JSONArray records) {
        prefs(context).edit().putString(RECORDS, records.toString()).apply();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
