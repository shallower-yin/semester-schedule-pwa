package io.github.shalloweryin.semesterschedule;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/** Durable widget edits; Dexie remains the authoritative database and sync writer. */
final class ScheduleWidgetTodoActions {
    private static final String QUEUE = "todo_actions.";
    private static final String HIDDEN = "todo_applied.";
    private static final String MENU = "todo_menu.";
    private static final int LIMIT = 100;

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(ScheduleWidgetStore.PREFS, Context.MODE_PRIVATE);
    }

    static String menu(Context context, String owner, int widgetId) {
        return prefs(context).getString(MENU + owner + "." + widgetId, "");
    }

    static void setMenu(Context context, String owner, int widgetId, String value) {
        synchronized (ScheduleWidgetStore.class) {
            if (owner.equals(ScheduleWidgetStore.activeOwner(context))) {
                SharedPreferences.Editor editor = prefs(context).edit();
                String key = MENU + owner + "." + widgetId;
                if (value.isEmpty()) editor.remove(key);
                else editor.putString(key, value);
                editor.apply();
            }
        }
    }

    static JSONArray pending(Context context, String owner) {
        if (!owner.equals(ScheduleWidgetStore.activeOwner(context))) return new JSONArray();
        return read(prefs(context), QUEUE + owner);
    }

    static boolean enqueue(Context context, String owner, String targetId, String operation, int direction) {
        synchronized (ScheduleWidgetStore.class) {
            return enqueueLocked(context, owner, targetId, operation, direction);
        }
    }

    private static boolean enqueueLocked(Context context, String owner, String targetId, String operation, int direction) {
        if (!owner.equals(ScheduleWidgetStore.activeOwner(context))) return false;
        JSONObject snapshot = ScheduleWidgetStore.read(context);
        JSONArray todos = snapshot == null ? null : snapshot.optJSONArray("todos");
        int index = indexOf(todos, targetId);
        if (index < 0) return false;
        SharedPreferences state = prefs(context);
        JSONArray actions = read(state, QUEUE + owner);
        if (actions.length() >= LIMIT) return false;
        try {
            JSONObject action = new JSONObject();
            action.put("actionId", UUID.randomUUID().toString().replace("-", "") + UUID.randomUUID().toString().replace("-", ""));
            action.put("targetId", targetId);
            action.put("operation", operation);
            long now = System.currentTimeMillis();
            if (actions.length() > 0) {
                now = Math.max(now, parseTimestamp(actions.getJSONObject(actions.length() - 1).getString("createdAt")) + 1);
            }
            action.put("createdAt", timestampFormat().format(new Date(now)));
            if ("move".equals(operation)) {
                int neighbor = index + direction;
                if (Math.abs(direction) != 1 || !canMove(todos, index, neighbor)) return false;
                action.put("neighborId", todos.getJSONObject(neighbor).getString("targetId"));
                action.put("placement", direction < 0 ? "before" : "after");
            } else if (!"delete".equals(operation)) return false;
            if (!valid(action)) return false;
            apply(snapshot, action);
            actions.put(action);
            boolean saved = state.edit().putString(QUEUE + owner, actions.toString())
                .putString(ScheduleWidgetStore.SNAPSHOT, snapshot.toString()).commit();
            if (saved && "delete".equals(operation)) ReminderAlarmReceiver.cancelByKey(context, "todo:" + targetId);
            return saved;
        } catch (Exception ignored) { return false; }
    }

    /** Keep pending/acknowledged edits visible even if an older WebView projection arrives. */
    static void project(Context context, String owner, JSONObject source, JSONObject snapshot, SharedPreferences.Editor editor) {
        SharedPreferences state = prefs(context);
        JSONArray hidden = read(state, HIDDEN + owner);
        JSONArray retained = new JSONArray();
        for (int i = 0; i < hidden.length(); i++) {
            JSONObject action = hidden.optJSONObject(i);
            if (!satisfied(source, action)) { apply(snapshot, action); retained.put(action); }
        }
        if (retained.length() == 0) editor.remove(HIDDEN + owner);
        else editor.putString(HIDDEN + owner, retained.toString());
        JSONArray pending = read(state, QUEUE + owner);
        for (int i = 0; i < pending.length(); i++) {
            JSONObject action = pending.optJSONObject(i);
            if (!superseded(source.optJSONArray("todos"), action)) apply(snapshot, action);
        }
    }

    static int acknowledge(Context context, String owner, Set<String> ids) {
        synchronized (ScheduleWidgetStore.class) {
            return acknowledgeLocked(context, owner, ids);
        }
    }

    private static int acknowledgeLocked(Context context, String owner, Set<String> ids) {
        if (!owner.equals(ScheduleWidgetStore.activeOwner(context))) return 0;
        SharedPreferences state = prefs(context);
        JSONArray pending = read(state, QUEUE + owner);
        JSONArray retained = new JSONArray();
        JSONArray hidden = read(state, HIDDEN + owner);
        int count = 0;
        for (int i = 0; i < pending.length(); i++) {
            JSONObject action = pending.optJSONObject(i);
            if (ids.contains(action.optString("actionId"))) { count++; hidden.put(action); }
            else retained.put(action);
        }
        JSONArray bounded = new JSONArray();
        for (int i = Math.max(0, hidden.length() - LIMIT); i < hidden.length(); i++) bounded.put(hidden.opt(i));
        boolean saved = state.edit().putString(QUEUE + owner, retained.toString()).putString(HIDDEN + owner, bounded.toString()).commit();
        return saved ? count : 0;
    }

    static boolean canMove(JSONArray todos, int from, int to) {
        if (todos == null || from < 0 || to < 0 || from >= todos.length() || to >= todos.length()) return false;
        JSONObject source = todos.optJSONObject(from), neighbor = todos.optJSONObject(to);
        return source != null && neighbor != null && source.has("isPinned") && neighbor.has("isPinned")
            && source.optBoolean("isPinned") == neighbor.optBoolean("isPinned");
    }

    static int indexOf(JSONArray todos, String id) {
        if (todos == null || id == null || id.isEmpty()) return -1;
        for (int i = 0; i < todos.length(); i++) {
            JSONObject todo = todos.optJSONObject(i);
            if (todo != null && id.equals(todo.optString("targetId"))) return i;
        }
        return -1;
    }

    static void apply(JSONObject snapshot, JSONObject action) {
        if (snapshot == null || !valid(action)) return;
        JSONArray todos = snapshot.optJSONArray("todos");
        int from = indexOf(todos, action.optString("targetId"));
        if (from < 0) return;
        if ("delete".equals(action.optString("operation"))) { todos.remove(from); return; }
        int neighbor = indexOf(todos, action.optString("neighborId"));
        if (!canMove(todos, from, neighbor)) return;
        Object source = todos.remove(from);
        neighbor = indexOf(todos, action.optString("neighborId"));
        int to = neighbor + ("after".equals(action.optString("placement")) ? 1 : 0);
        JSONArray ordered = new JSONArray();
        for (int i = 0; i <= todos.length(); i++) {
            if (i == to) ordered.put(source);
            if (i < todos.length()) ordered.put(todos.opt(i));
        }
        try { snapshot.put("todos", ordered); } catch (Exception ignored) {}
    }

    private static boolean satisfied(JSONObject snapshot, JSONObject action) {
        if (!valid(action)) return true;
        JSONArray todos = snapshot.optJSONArray("todos");
        if (superseded(todos, action)) return true;
        int from = indexOf(todos, action.optString("targetId"));
        if (from < 0) return true;
        if ("delete".equals(action.optString("operation"))) return false;
        int neighbor = indexOf(todos, action.optString("neighborId"));
        return !canMove(todos, from, neighbor)
            || ("before".equals(action.optString("placement")) ? from + 1 == neighbor : from == neighbor + 1);
    }

    private static boolean superseded(JSONArray todos, JSONObject action) {
        if (todos == null || !valid(action)) return false;
        String createdAt = action.optString("createdAt");
        JSONObject target = todos.optJSONObject(indexOf(todos, action.optString("targetId")));
        if (target != null && target.optString("updatedAt").compareTo(createdAt) >= 0) return true;
        if ("delete".equals(action.optString("operation"))) return false;
        JSONObject neighbor = todos.optJSONObject(indexOf(todos, action.optString("neighborId")));
        return neighbor != null && neighbor.optString("updatedAt").compareTo(createdAt) >= 0;
    }

    static boolean valid(JSONObject action) {
        if (action == null || !action.optString("actionId").matches("[0-9a-f]{64}") || !validId(action.optString("targetId"))) return false;
        try { parseTimestamp(action.getString("createdAt")); } catch (Exception ignored) { return false; }
        String op = action.optString("operation");
        return "delete".equals(op) || ("move".equals(op) && validId(action.optString("neighborId"))
            && !action.optString("targetId").equals(action.optString("neighborId"))
            && ("before".equals(action.optString("placement")) || "after".equals(action.optString("placement"))));
    }

    private static boolean validId(String value) {
        return value != null && !value.isEmpty() && value.length() <= 160 && value.equals(value.trim()) && !value.matches(".*[\\x00-\\x1f\\x7f].*");
    }

    private static SimpleDateFormat timestampFormat() {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        format.setLenient(false);
        return format;
    }

    private static long parseTimestamp(String value) throws Exception {
        if (value == null || !value.matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z")) throw new IllegalArgumentException();
        return timestampFormat().parse(value).getTime();
    }

    private static JSONArray read(SharedPreferences state, String key) {
        JSONArray result = new JSONArray();
        Set<String> seen = new HashSet<>();
        try {
            JSONArray raw = new JSONArray(state.getString(key, "[]"));
            for (int i = 0; i < raw.length() && result.length() < LIMIT; i++) {
                JSONObject action = raw.optJSONObject(i);
                if (valid(action) && seen.add(action.optString("actionId"))) result.put(action);
            }
        } catch (Exception ignored) {}
        return result;
    }
}
