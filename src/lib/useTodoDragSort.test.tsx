import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TodoItem } from "../types";
import { useTodoDragSort } from "./useTodoDragSort";

const todos = ["a", "b", "c"].map((id) => ({ id, is_pinned: false, completed_at: null } as TodoItem));
function Harness({ enabled = true, onDrop = vi.fn(), onClick = vi.fn() }) {
  const drag = useTodoDragSort(todos, enabled, onDrop);
  return <div ref={drag.listRef}>{todos.map((todo) => (
    <article key={todo.id} data-todo-id={todo.id} data-dragging={drag.draggingId === todo.id} style={drag.styleFor(todo.id)}>
      <button className="todo-card-body" onClick={onClick}>{todo.id}</button>
      <button aria-label={`完成 ${todo.id}`}>完成</button>
    </article>
  ))}</div>;
}
const finger = (y: number) => ({ identifier: 1, clientX: 100, clientY: y });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    const index = todos.findIndex((todo) => todo.id === this.dataset.todoId);
    return { top: 10 + Math.max(index, 0) * 80, bottom: 70 + Math.max(index, 0) * 80, height: 60, width: 320, left: 0, right: 320 } as DOMRect;
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("待办长按拖动", () => {
  it("长按后跨过多条待办，松手保存一次且不会打开编辑器", () => {
    const onDrop = vi.fn().mockResolvedValue(undefined), onClick = vi.fn();
    render(<Harness onDrop={onDrop} onClick={onClick} />);
    const button = screen.getByRole("button", { name: "a" });
    fireEvent.touchStart(button, { touches: [finger(40)] });
    act(() => vi.advanceTimersByTime(460));
    expect(button.parentElement).toHaveAttribute("data-dragging", "true");
    // Android can cancel the parallel PointerEvent stream while TouchEvents remain active.
    fireEvent.pointerCancel(button, { pointerId: 1, pointerType: "touch" });
    const movement = new TouchEvent("touchmove", { cancelable: true });
    Object.defineProperty(movement, "touches", { value: [finger(220)] });
    act(() => document.dispatchEvent(movement));
    expect(movement.defaultPrevented).toBe(true);
    expect(button.parentElement?.style.transform).toBe("translateY(180px)");
    fireEvent.touchEnd(button, { changedTouches: [finger(220)] });
    fireEvent.click(button);
    expect(onDrop).toHaveBeenCalledExactlyOnceWith(todos[0], todos[2]);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("普通滑动在长按前取消排序，点击仍可编辑", () => {
    const onDrop = vi.fn(), onClick = vi.fn();
    render(<Harness onDrop={onDrop} onClick={onClick} />);
    const button = screen.getByRole("button", { name: "a" });
    fireEvent.touchStart(button, { touches: [finger(40)] });
    fireEvent.touchMove(document, { touches: [finger(65)] });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.touchEnd(button, { changedTouches: [finger(65)] });
    expect(onDrop).not.toHaveBeenCalled();
    expect(button.parentElement).toHaveAttribute("data-dragging", "false");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("取消手势、禁用排序和完成按钮均不会保存顺序", () => {
    const onDrop = vi.fn();
    const { rerender } = render(<Harness onDrop={onDrop} />);
    const button = screen.getByRole("button", { name: "a" });
    fireEvent.touchStart(button, { touches: [finger(40)] });
    act(() => vi.advanceTimersByTime(460));
    fireEvent.touchMove(document, { touches: [finger(220)] });
    fireEvent.touchCancel(document);
    fireEvent.touchStart(screen.getByRole("button", { name: "完成 a" }), { touches: [finger(40)] });
    act(() => vi.advanceTimersByTime(460));
    fireEvent.touchEnd(document, { changedTouches: [finger(220)] });
    rerender(<Harness enabled={false} onDrop={onDrop} />);
    fireEvent.touchStart(button, { touches: [finger(40)] });
    act(() => vi.advanceTimersByTime(460));
    fireEvent.touchEnd(document, { changedTouches: [finger(220)] });
    expect(onDrop).not.toHaveBeenCalled();
  });
});
