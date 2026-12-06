package io.github.shalloweryin.semesterschedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.Intent;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.getcapacitor.JSArray;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class ReminderAlarmReceiverTest {
    private static final int FIRST = 10051;
    private static final int SECOND = 10052;
    private static final int UNSCHEDULED = 10053;
    private Context context;
    private boolean isolated;

    @Before public void useIsolatedScheduler() {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("Use an isolated test installation", 0, ReminderAlarmReceiver.scheduledCount(context));
        isolated = true;
    }

    @After public void cancelTestAlarms() {
        if (!isolated) return;
        for (int id : new int[] { FIRST, SECOND, UNSCHEDULED }) ReminderAlarmReceiver.cancelById(context, id);
    }

    @Test public void syncKeepsUnchangedAlarmsAndAnOldBroadcastCannotConsumeAnEditedReminder() throws Exception {
        long start = System.currentTimeMillis() + 60_000;
        JSONObject first = reminder(FIRST, start);
        JSONObject second = reminder(SECOND, start + 60_000);
        int firstBefore = scheduleCount(FIRST);
        int secondBefore = scheduleCount(SECOND);

        ReminderAlarmReceiver.reconcile(context, reminders(first, second));
        ReminderAlarmReceiver.reconcile(context, reminders(first, second));
        assertEquals(firstBefore + 1, scheduleCount(FIRST));
        assertEquals(secondBefore + 1, scheduleCount(SECOND));

        ReminderAlarmReceiver.reconcile(context, reminders(reminder(FIRST, start + 30_000), second));
        new ReminderAlarmReceiver().onReceive(context, new Intent("io.github.shalloweryin.semesterschedule.REMINDER_FIRE")
            .putExtra("id", FIRST).putExtra("triggerAt", start));
        assertEquals(2, ReminderAlarmReceiver.scheduledCount(context));
        assertEquals(start + 30_000, ReminderAlarmReceiver.nextTriggerAt(context));
        assertEquals(firstBefore + 2, scheduleCount(FIRST));
        assertEquals(secondBefore + 1, scheduleCount(SECOND));
    }

    @Test public void startupSyncRetainsRestoredReminderButNeverCreatesAPreviouslyUnscheduledPastReminder() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject stillDue = reminder(FIRST, now - 60_000);
        JSONObject removed = reminder(SECOND, now - 60_000);
        stillDue.remove("plannedAt");
        removed.remove("plannedAt");
        // Durable records left behind by a stopped process, with no live AlarmManager registration.
        assertTrue(context.getSharedPreferences("native_reminder_store_v3", Context.MODE_PRIVATE).edit()
            .putString("records", new JSONArray().put(stillDue).put(removed).toString()).commit());

        ReminderAlarmReceiver.restore(context);
        long restoredAt = ReminderAlarmReceiver.nextTriggerAt(context);
        assertTrue(restoredAt > now);
        int before = scheduleCount(FIRST);
        int unscheduledBefore = scheduleCount(UNSCHEDULED);

        ReminderAlarmReceiver.reconcile(context, reminders(stillDue, reminder(UNSCHEDULED, now - 120_000)));
        assertEquals(1, ReminderAlarmReceiver.scheduledCount(context));
        assertEquals(restoredAt, ReminderAlarmReceiver.nextTriggerAt(context));
        assertEquals(before, scheduleCount(FIRST));
        assertEquals(unscheduledBefore, scheduleCount(UNSCHEDULED));
    }

    private static JSONObject reminder(int id, long at) {
        return ReminderAlarmReceiver.createRecord(id, "测试提醒", "", "todo:test-" + id, "test:" + at, at);
    }

    private static JSArray reminders(JSONObject... records) {
        JSArray result = new JSArray();
        for (JSONObject record : records) result.put(record);
        return result;
    }

    private int scheduleCount(int id) {
        JSArray events = ReminderAlarmReceiver.diagnostics(context);
        int count = 0;
        for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.optJSONObject(i);
            if (event != null && id == event.optInt("id") && "scheduled".equals(event.optString("stage"))) count++;
        }
        return count;
    }
}
