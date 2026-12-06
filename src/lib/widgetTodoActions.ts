import { db, putRecordAndQueue } from "../db";
import { syncFields } from "./identity";
import { refreshNativeReminderSchedule } from "./notifications";
import { ScheduleWidget, type ScheduleWidgetPlugin, type ScheduleWidgetTodoAction } from "./scheduleWidgetPlugin";
import { reorderTodo } from "./todoOrder";

type TodoBridge = Pick<ScheduleWidgetPlugin, "getPendingTodoActions" | "ackTodoActions">;
const runs = new Map<string, Promise<void>>();

export function consumePendingWidgetTodoActions(ownerId: string, bridge: TodoBridge = ScheduleWidget): Promise<void> {
  const run = (runs.get(ownerId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const pending = await bridge.getPendingTodoActions({ ownerId });
    if (!pending.accepted || !Array.isArray(pending.actions)) return;
    const acknowledged: string[] = [];
    let remindersChanged = false;
    for (const action of pending.actions) {
      if (!validAction(action)) {
        if (/^[\da-f]{64}$/i.test(action?.actionId)) acknowledged.push(action.actionId);
        continue;
      }
      try {
        if (action.operation === "move") {
          await reorderTodo(ownerId, action.targetId, action.neighborId!, action.placement, action.createdAt);
        } else {
          const changed = await db.transaction("rw", db.todos, db.syncQueue, async () => {
            const todo = await db.todos.get(action.targetId);
            if (!todo || todo.user_id !== ownerId || todo.deleted_at
              || Date.parse(todo.updated_at) > Date.parse(action.createdAt)) return false;
            await putRecordAndQueue("todos", {
              ...todo, ...syncFields(todo), updated_at: action.createdAt, deleted_at: action.createdAt
            }, "delete");
            return true;
          });
          remindersChanged ||= changed;
        }
        acknowledged.push(action.actionId);
      } catch {
        // Preserve the uncommitted action and its dependent actions for retry.
        break;
      }
    }
    if (remindersChanged) await refreshNativeReminderSchedule(ownerId);
    if (acknowledged.length) await bridge.ackTodoActions({ ownerId, actionIds: acknowledged });
  });
  runs.set(ownerId, run);
  void run.finally(() => { if (runs.get(ownerId) === run) runs.delete(ownerId); }).catch(() => undefined);
  return run;
}

function validAction(action: ScheduleWidgetTodoAction): boolean {
  const validId = (value?: string) => typeof value === "string" && value.trim() === value
    && value.length > 0 && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value);
  return Boolean(action && /^[\da-f]{64}$/i.test(action.actionId) && validId(action.targetId)
    && Number.isFinite(Date.parse(action.createdAt)) && Date.parse(action.createdAt) <= Date.now() + 5 * 60_000
    && (action.operation === "delete" || (action.operation === "move" && validId(action.neighborId)
      && action.targetId !== action.neighborId && (action.placement === "before" || action.placement === "after"))));
}
