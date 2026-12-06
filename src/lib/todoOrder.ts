import { db, putRecordAndQueue } from "../db";
import type { TodoItem } from "../types";
import { syncFields } from "./identity";

export function compareTodoOrder(left: TodoItem, right: TodoItem): number {
  if (left.is_pinned !== right.is_pinned) return left.is_pinned ? -1 : 1;
  return left.sort_order - right.sort_order
    || left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id);
}

/** Read and write in one transaction so sorting never restores an older edit. */
export async function reorderTodo(
  ownerId: string, todoId: string, neighborId: string, placement?: "before" | "after", actionTime?: string
): Promise<boolean> {
  if (todoId === neighborId) return false;
  return db.transaction("rw", db.todos, db.syncQueue, async () => {
    const group = (await db.todos.where("user_id").equals(ownerId).toArray())
      .filter((todo) => !todo.deleted_at && !todo.completed_at).sort(compareTodoOrder);
    const source = group.find((todo) => todo.id === todoId);
    const neighbor = group.find((todo) => todo.id === neighborId);
    if (!source || !neighbor || source.is_pinned !== neighbor.is_pinned) return false;
    const operationAt = actionTime ? Date.parse(actionTime) : Number.NaN;
    if (Date.parse(source.updated_at) > operationAt || Date.parse(neighbor.updated_at) > operationAt) return false;
    const section = group.filter((todo) => todo.is_pinned === source.is_pinned);
    const from = section.indexOf(source);
    const oldTarget = section.indexOf(neighbor);
    const side = placement ?? (from < oldTarget ? "after" : "before");
    const reordered = section.filter((todo) => todo.id !== todoId);
    reordered.splice(reordered.indexOf(neighbor) + (side === "after" ? 1 : 0), 0, source);
    if (reordered.every((todo, index) => todo.id === section[index].id)) return false;
    // Keep existing ranks when they are distinct. Normalize ties left by earlier syncs.
    const ranks = section.map((todo) => todo.sort_order);
    const useExistingRanks = ranks.every((rank, index) => Number.isInteger(rank) && (index === 0 || rank > ranks[index - 1]));
    for (let index = 0; index < reordered.length; index += 1) {
      const todo = reordered[index];
      const sortOrder = useExistingRanks ? ranks[index] : (index + 1) * 100;
      if (todo.sort_order === sortOrder) continue;
      await putRecordAndQueue("todos", {
        ...todo, ...syncFields(todo), sort_order: sortOrder,
        ...(actionTime ? { updated_at: Date.parse(todo.updated_at) > operationAt ? todo.updated_at : actionTime } : {})
      });
    }
    return true;
  });
}
