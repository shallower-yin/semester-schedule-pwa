import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { syncFields } from "./identity";
import type { ScheduleWidgetTodoAction } from "./scheduleWidgetPlugin";
import { consumePendingWidgetTodoActions } from "./widgetTodoActions";
import { reorderTodo } from "./todoOrder";

vi.mock("./notifications", () => ({ refreshNativeReminderSchedule: vi.fn().mockResolvedValue(undefined) }));
const createdAt = "2026-01-01T00:00:00.000Z";
const record = (id: string, sort_order: number, extra = {}) => ({
  ...syncFields(undefined, "alice"), id, title: id, sort_order, is_pinned: false, color: "#ffffff",
  completed_at: null, reminder_enabled: false, reminder_at: null, reminder_sent_at: null,
  created_at: createdAt, updated_at: createdAt, ...extra
});
function bridgeFor(actions: ScheduleWidgetTodoAction[]) {
  return { getPendingTodoActions: vi.fn().mockResolvedValue({ accepted: true, actions }),
    ackTodoActions: vi.fn().mockResolvedValue({ accepted: true, acknowledged: actions.length }) };
}
const action = (extra: Partial<ScheduleWidgetTodoAction> = {}): ScheduleWidgetTodoAction => ({
  actionId: "a".repeat(64), operation: "move", targetId: "a", neighborId: "b", placement: "after",
  createdAt: "2026-01-01T00:00:01.000Z", ...extra
});
beforeEach(async () => {
  await db.transaction("rw", db.todos, db.syncQueue, async () => { await db.todos.clear(); await db.syncQueue.clear(); });
  await db.todos.bulkAdd([record("a", 100), record("b", 200), record("c", 300)]);
});

describe("控件待办排序与删除", () => {
  it("依次保存离线移动与删除，确认失败后重放保持最终顺序", async () => {
    const actions = [action(), action({ actionId: "b".repeat(64), targetId: "c", neighborId: "b", placement: "before", createdAt: "2026-01-01T00:00:02.000Z" }),
      action({ actionId: "c".repeat(64), operation: "delete", targetId: "a", createdAt: "2026-01-01T00:00:03.000Z" })];
    const bridge = bridgeFor(actions);
    bridge.ackTodoActions.mockRejectedValueOnce(new Error("桥接暂时失败"));
    await expect(consumePendingWidgetTodoActions("alice", bridge)).rejects.toThrow();
    await consumePendingWidgetTodoActions("alice", bridge);
    expect((await db.todos.toArray()).filter((todo) => !todo.deleted_at).sort((a, b) => a.sort_order - b.sort_order).map((todo) => todo.id)).toEqual(["c", "b"]);
    expect((await db.syncQueue.where("record_id").equals("a").first())?.operation).toBe("delete");
    expect(bridge.ackTodoActions).toHaveBeenLastCalledWith({ ownerId: "alice", actionIds: actions.map((item) => item.actionId) });
  });

  it("移动与同步队列写入失败时整体回滚，并保留后续删除", async () => {
    const bridge = bridgeFor([action(), action({ operation: "delete", targetId: "c" })]);
    const fail = () => { throw new Error("队列写入失败"); };
    db.syncQueue.hook("creating", fail);
    try {
      await consumePendingWidgetTodoActions("alice", bridge);
      expect((await db.todos.get("a"))?.sort_order).toBe(100);
      expect((await db.todos.get("b"))?.sort_order).toBe(200);
      expect((await db.todos.get("c"))?.deleted_at).toBeNull();
      expect(bridge.ackTodoActions).not.toHaveBeenCalled();
    } finally { db.syncQueue.hook("creating").unsubscribe(fail); }
  });

  it("保留置顶分组、其他账号、已完成待办和晚于控件操作的编辑", async () => {
    await db.todos.update("b", { is_pinned: true });
    expect(await reorderTodo("alice", "a", "b")).toBe(false);
    await db.todos.update("b", { is_pinned: false, user_id: "bob" });
    expect(await reorderTodo("alice", "a", "b")).toBe(false);
    await db.todos.update("c", { completed_at: createdAt });
    expect(await reorderTodo("alice", "a", "c")).toBe(false);
    await db.todos.update("a", { title: "已更新的事项", updated_at: "2026-01-02T00:00:00.000Z" });
    await consumePendingWidgetTodoActions("alice", bridgeFor([action({ operation: "delete" })]));
    expect((await db.todos.get("a"))?.deleted_at).toBeNull();
    expect(await db.syncQueue.count()).toBe(0);
  });
});
