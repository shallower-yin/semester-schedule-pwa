import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { TodoItem } from "../types";

interface DragView {
  id: string;
  targetId: string;
  delta: number;
  from: number;
  to: number;
  step: number;
  ids: string[];
  indexById: Map<string, number>;
}

/** Touch listeners stay non-passive so a long press can take over from normal scrolling. */
export function useTodoDragSort(todos: TodoItem[], enabled: boolean, onDrop: (todo: TodoItem, target: TodoItem) => Promise<void>) {
  const listRef = useRef<HTMLDivElement>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const [drag, setDrag] = useState<DragView | null>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list || !enabled) return;
    let gesture: { id: string; x: number; y: number; currentY: number; touchId?: number; pointerId?: number } | null = null;
    let view: DragView | null = null;
    let timer = 0;
    let frame = 0;
    let suppressClickUntil = 0;
    let scroller: HTMLElement;
    let startScroll = 0;
    let centers: number[] = [];

    function finish(commit = false) {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      const ended = view;
      gesture = null;
      view = null;
      setDrag(null);
      if (ended) suppressClickUntil = Date.now() + 700;
      if (commit && ended && ended.id !== ended.targetId) {
        const todo = todos.find((item) => item.id === ended.id);
        const target = todos.find((item) => item.id === ended.targetId);
        if (todo && target) void onDropRef.current(todo, target);
      }
    }

    function update() {
      if (!gesture || !view) return;
      const delta = gesture.currentY - gesture.y + scroller.scrollTop - startScroll;
      const center = centers[view.from] + delta;
      let to = view.from;
      while (to < centers.length - 1 && center >= centers[to + 1]) to += 1;
      while (to > 0 && center <= centers[to - 1]) to -= 1;
      view = { ...view, delta, to, targetId: view.ids[to] };
      setDrag(view);
    }

    function scrollFrame() {
      if (!gesture || !view) return;
      const pageScroll = scroller === document.scrollingElement;
      const bounds = pageScroll ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
      const distance = gesture.currentY < bounds.top + 64 ? gesture.currentY - bounds.top - 64
        : gesture.currentY > bounds.bottom - 64 ? gesture.currentY - bounds.bottom + 64 : 0;
      if (distance) {
        scroller.scrollTop += Math.max(-14, Math.min(14, distance / 4));
        update();
      }
      frame = requestAnimationFrame(scrollFrame);
    }

    function begin(target: EventTarget | null, x: number, y: number, touchId?: number, pointerId?: number) {
      finish();
      suppressClickUntil = 0;
      if (!(target instanceof Element)) return;
      if (target.closest("button:not(.todo-card-body), input, [role=menu]")) return;
      const row = target.closest<HTMLElement>("[data-todo-id]");
      const todo = todos.find((item) => item.id === row?.dataset.todoId);
      if (!row || !todo || todo.completed_at) return;
      const section = todos.filter((item) => item.is_pinned === todo.is_pinned);
      if (section.length < 2) return;
      gesture = { id: todo.id, x, y, currentY: y, touchId, pointerId };
      timer = window.setTimeout(() => {
        if (!gesture) return;
        const cards = new Map(Array.from(list!.querySelectorAll<HTMLElement>("[data-todo-id]"))
          .map((item) => [item.dataset.todoId, item]));
        const rows = section.map((item) => cards.get(item.id));
        if (!rows.every((item): item is HTMLElement => Boolean(item))) { finish(); return; }
        const bounds = rows.map((item) => item.getBoundingClientRect());
        centers = bounds.map((rect) => rect.top + rect.height / 2);
        scroller = list!;
        while (scroller.parentElement && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) {
          scroller = scroller.parentElement;
        }
        if (!scroller.parentElement) scroller = (document.scrollingElement ?? document.documentElement) as HTMLElement;
        startScroll = scroller.scrollTop;
        const from = section.indexOf(todo);
        const gap = parseFloat(getComputedStyle(list!).rowGap) || 9;
        const ids = section.map((item) => item.id);
        view = { id: todo.id, targetId: todo.id, delta: 0, from, to: from, step: bounds[from].height + gap,
          ids, indexById: new Map(ids.map((id, index) => [id, index])) };
        setDrag(view);
        frame = requestAnimationFrame(scrollFrame);
      }, 450);
    }

    function move(x: number, y: number) {
      if (!gesture) return;
      if (!view && Math.hypot(x - gesture.x, y - gesture.y) > 8) { finish(); return; }
      gesture.currentY = y;
      update();
    }
    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { finish(); return; }
      const touch = event.touches[0];
      begin(event.target, touch.clientX, touch.clientY, touch.identifier);
    }
    function touchMove(event: TouchEvent) {
      if (event.touches.length !== 1) { finish(); return; }
      const touch = Array.from(event.touches).find((item) => item.identifier === gesture?.touchId);
      if (!touch) return;
      if (view) event.preventDefault();
      move(touch.clientX, touch.clientY);
    }
    function touchEnd(event: TouchEvent) {
      if (!gesture || gesture.touchId === undefined) return;
      if (!Array.from(event.changedTouches).some((touch) => touch.identifier === gesture?.touchId)) return;
      if (view) event.preventDefault();
      finish(true);
    }
    function pointerDown(event: PointerEvent) {
      if (event.pointerType === "touch" || event.button !== 0) return;
      begin(event.target, event.clientX, event.clientY, undefined, event.pointerId);
    }
    function pointerMove(event: PointerEvent) {
      if (gesture?.pointerId !== event.pointerId) return;
      if (view) event.preventDefault();
      move(event.clientX, event.clientY);
    }
    function pointerUp(event: PointerEvent) { if (gesture?.pointerId === event.pointerId) finish(true); }
    function pointerCancel(event: PointerEvent) {
      if (gesture?.pointerId !== undefined && gesture.pointerId === event.pointerId) finish();
    }
    function cancel() { finish(); }
    function keyDown(event: KeyboardEvent) { if (event.key === "Escape") finish(); }
    function contextMenu(event: Event) { if (gesture) event.preventDefault(); }
    function click(event: Event) {
      if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); suppressClickUntil = 0; }
    }
    list.addEventListener("touchstart", touchStart, { passive: true });
    document.addEventListener("touchmove", touchMove, { passive: false });
    document.addEventListener("touchend", touchEnd, { passive: false });
    document.addEventListener("touchcancel", cancel);
    list.addEventListener("pointerdown", pointerDown);
    document.addEventListener("pointermove", pointerMove);
    document.addEventListener("pointerup", pointerUp);
    document.addEventListener("pointercancel", pointerCancel);
    list.addEventListener("contextmenu", contextMenu);
    list.addEventListener("click", click, true);
    document.addEventListener("keydown", keyDown);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      finish();
      list.removeEventListener("touchstart", touchStart);
      document.removeEventListener("touchmove", touchMove);
      document.removeEventListener("touchend", touchEnd);
      document.removeEventListener("touchcancel", cancel);
      list.removeEventListener("pointerdown", pointerDown);
      document.removeEventListener("pointermove", pointerMove);
      document.removeEventListener("pointerup", pointerUp);
      document.removeEventListener("pointercancel", pointerCancel);
      list.removeEventListener("contextmenu", contextMenu);
      list.removeEventListener("click", click, true);
      document.removeEventListener("keydown", keyDown);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
    };
  }, [enabled, todos]);

  function styleFor(id: string): CSSProperties | undefined {
    if (!drag) return undefined;
    const index = drag.indexById.get(id);
    if (index === undefined) return undefined;
    let delta = 0;
    if (id === drag.id) delta = drag.delta;
    else if (index > drag.from && index <= drag.to) delta = -drag.step;
    else if (index < drag.from && index >= drag.to) delta = drag.step;
    return delta || id === drag.id ? { transform: `translateY(${delta}px)` } : undefined;
  }
  return { listRef, draggingId: drag?.id, styleFor };
}
