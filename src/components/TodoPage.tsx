import { useLiveQuery } from "dexie-react-hooks";
import {
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ListChecks,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  Undo2
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { db, putRecordAndQueue } from "../db";
import { dateAtProductTime, productDateTimeParts } from "../lib/date";
import { syncFields } from "../lib/identity";
import { enableNotifications, refreshNativeReminderSchedule } from "../lib/notifications";
import { showToast } from "../lib/toast";
import { compareTodoOrder, reorderTodo } from "../lib/todoOrder";
import { useTodoDragSort } from "../lib/useTodoDragSort";
import type { TodoItem } from "../types";
import { Modal } from "./Modal";

interface TodoPageProps {
  ownerId: string;
  /** Opens the editor only for this component instance. Kept for simple in-app entry points. */
  openCreateOnMount?: boolean;
  /** A one-shot token used by warm deep links, such as a widget add button. */
  openCreateRequest?: string | null;
  onOpenCreateConsumed?: () => void;
  /** Opens an existing todo after a notification deep link resolves. */
  openTodoId?: string | null;
  onOpenTodoConsumed?: () => void;
}

interface UndoCompletion {
  todoId: string;
  title: string;
}

const TODO_COLORS = ["#ccecf7", "#d6f2df", "#fff0aa", "#eadffc", "#ffddd8", "#dfe8ff"] as const;
const DEFAULT_TODO_COLOR = TODO_COLORS[0];
const SORT_ORDER_STEP = 100;
const UNDO_DURATION_MS = 3200;

export function TodoPage({
  ownerId,
  openCreateOnMount = false,
  openCreateRequest,
  onOpenCreateConsumed,
  openTodoId,
  onOpenTodoConsumed
}: TodoPageProps) {
  const todos = useLiveQuery(
    () => db.todos.where("user_id").equals(ownerId).filter((item) => !item.deleted_at).toArray(),
    [ownerId],
    []
  );
  const [query, setQuery] = useState("");
  const [incompleteOpen, setIncompleteOpen] = useState(true);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [todoToEdit, setTodoToEdit] = useState<TodoItem | null | undefined>(openCreateOnMount ? null : undefined);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [undoCompletion, setUndoCompletion] = useState<UndoCompletion | null>(null);
  const previousOwnerIdRef = useRef(ownerId);
  const consumedCreateRequestRef = useRef<string | null>(null);
  const consumedTodoIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!openCreateRequest || consumedCreateRequestRef.current === openCreateRequest) return;
    consumedCreateRequestRef.current = openCreateRequest;
    setOpenMenuId(null);
    setTodoToEdit(null);
    onOpenCreateConsumed?.();
  }, [onOpenCreateConsumed, openCreateRequest]);

  useEffect(() => {
    if (!openTodoId || consumedTodoIdRef.current === openTodoId) return;
    const target = todos.find((todo) => todo.id === openTodoId && todo.user_id === ownerId);
    if (!target) return;
    consumedTodoIdRef.current = openTodoId;
    setOpenMenuId(null);
    setTodoToEdit(target);
    onOpenTodoConsumed?.();
  }, [onOpenTodoConsumed, openTodoId, ownerId, todos]);

  useEffect(() => {
    if (previousOwnerIdRef.current === ownerId) return;
    previousOwnerIdRef.current = ownerId;
    consumedCreateRequestRef.current = null;
    setQuery("");
    setIncompleteOpen(true);
    setCompletedOpen(false);
    setTodoToEdit(undefined);
    setOpenMenuId(null);
    setBusyId(null);
    setUndoCompletion(null);
    consumedTodoIdRef.current = null;
  }, [ownerId]);

  useEffect(() => {
    if (!undoCompletion) return;
    const timer = window.setTimeout(() => setUndoCompletion(null), UNDO_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [undoCompletion]);

  const normalizedQuery = query.trim().toLocaleLowerCase("zh-CN");
  const matchingTodos = useMemo(() => todos.filter((todo) => (
    !normalizedQuery || todo.title.toLocaleLowerCase("zh-CN").includes(normalizedQuery)
  )), [normalizedQuery, todos]);
  const incompleteTodos = useMemo(
    () => matchingTodos.filter((todo) => !todo.completed_at).sort(compareTodoOrder),
    [matchingTodos]
  );
  const completedTodos = useMemo(
    () => matchingTodos.filter((todo) => Boolean(todo.completed_at)).sort(compareCompletedTodos),
    [matchingTodos]
  );
  const incompleteCount = todos.filter((todo) => !todo.completed_at).length;
  const activeEditor = todoToEdit === null
    ? null
    : todoToEdit?.user_id === ownerId
      ? todoToEdit
      : undefined;

  function updateQuery(value: string) {
    setQuery(value);
    if (value.trim()) {
      setIncompleteOpen(true);
      setCompletedOpen(true);
    }
  }

  function openEditor(todo?: TodoItem) {
    setOpenMenuId(null);
    setTodoToEdit(todo ?? null);
  }

  async function runTodoAction(todo: TodoItem, action: () => Promise<void>, fallback: string) {
    if (busyId) return;
    setBusyId(todo.id);
    try {
      await action();
    } catch (error) {
      showToast(errorMessage(error, fallback), "error", 6000);
    } finally {
      setBusyId((current) => current === todo.id ? null : current);
    }
  }

  async function toggleCompleted(todo: TodoItem) {
    await runTodoAction(todo, async () => {
      const completing = !todo.completed_at;
      const updated: TodoItem = {
        ...todo,
        ...syncFields(todo),
        completed_at: completing ? new Date().toISOString() : null
      };
      await putRecordAndQueue("todos", updated);
      await refreshNativeReminderSchedule(ownerId);
      setOpenMenuId(null);
      if (completing) {
        setUndoCompletion({ todoId: todo.id, title: todo.title });
      } else {
        setUndoCompletion((current) => current?.todoId === todo.id ? null : current);
        showToast("已恢复为未完成待办。", "success");
      }
    }, "更新待办状态失败，请稍后重试。");
  }

  async function undoLastCompletion() {
    const target = undoCompletion;
    if (!target) return;
    setUndoCompletion(null);
    const todo = await db.todos.get(target.todoId);
    if (!todo || todo.user_id !== ownerId || todo.deleted_at || !todo.completed_at) return;
    await runTodoAction(todo, async () => {
      await putRecordAndQueue("todos", { ...todo, ...syncFields(todo), completed_at: null });
      await refreshNativeReminderSchedule(ownerId);
      showToast("已撤销完成。", "success");
    }, "撤销失败，请稍后重试。");
  }

  async function togglePinned(todo: TodoItem) {
    setOpenMenuId(null);
    await runTodoAction(todo, async () => {
      await putRecordAndQueue("todos", { ...todo, ...syncFields(todo), is_pinned: !todo.is_pinned });
      showToast(todo.is_pinned ? "已取消置顶。" : "已置顶。", "success");
    }, "更新置顶状态失败，请稍后重试。");
  }

  async function copyTodo(todo: TodoItem) {
    setOpenMenuId(null);
    await runTodoAction(todo, async () => {
      const copy: TodoItem = {
        ...syncFields(undefined, ownerId),
        title: `${todo.title}（副本）`.slice(0, 120),
        color: normalizeTodoColor(todo.color),
        is_pinned: false,
        sort_order: nextSortOrder(todos),
        completed_at: null,
        reminder_enabled: false,
        reminder_at: null,
        reminder_sent_at: null
      };
      await putRecordAndQueue("todos", copy);
      setIncompleteOpen(true);
      showToast("待办副本已创建。", "success");
    }, "复制待办失败，请稍后重试。");
  }

  async function deleteTodo(todo: TodoItem) {
    setOpenMenuId(null);
    if (!window.confirm(`删除待办“${todo.title}”？删除后会从你的设备和云端移除。`)) return;
    await runTodoAction(todo, async () => {
      const deleted: TodoItem = {
        ...todo,
        ...syncFields(todo),
        deleted_at: new Date().toISOString()
      };
      await putRecordAndQueue("todos", deleted, "delete");
      await refreshNativeReminderSchedule(ownerId);
      setUndoCompletion((current) => current?.todoId === todo.id ? null : current);
      showToast("待办已删除。", "success");
    }, "删除待办失败，请稍后重试。");
  }

  async function moveTodo(todo: TodoItem, direction: -1 | 1) {
    setOpenMenuId(null);
    if (normalizedQuery) return;
    const section = (todo.completed_at ? completedTodos : incompleteTodos)
      .filter((item) => item.is_pinned === todo.is_pinned);
    const index = section.findIndex((item) => item.id === todo.id);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= section.length) return;
    await dropTodo(todo, section[targetIndex]);
  }

  async function dropTodo(todo: TodoItem, target: TodoItem) {
    if (normalizedQuery) return;
    setOpenMenuId(null);
    await runTodoAction(todo, async () => {
      await reorderTodo(ownerId, todo.id, target.id);
    }, "调整待办顺序失败，请稍后重试。");
  }

  const hasMatchingTodos = incompleteTodos.length > 0 || completedTodos.length > 0;

  return (
    <section className="todo-page">
      <header className="page-heading todo-heading">
        <div className="todo-heading-copy">
          <span className="todo-heading-icon" aria-hidden="true"><Check size={22} /></span>
          <div>
            <h1>待办</h1>
          </div>
        </div>
        <button type="button" className="button primary compact todo-heading-add" onClick={() => openEditor()}>
          <Plus size={17} />新增待办
        </button>
      </header>

      <div className="todo-toolbar">
        <label className="todo-search">
          <span className="todo-visually-hidden">搜索待办</span>
          <Search size={17} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder="搜索待办"
            onChange={(event) => updateQuery(event.target.value)}
          />
        </label>
        {query && <button type="button" className="todo-clear-search" onClick={() => updateQuery("")}>清空</button>}
      </div>

      {hasMatchingTodos ? (
        <div className="todo-sections">
          <TodoSection
            title="未完成"
            count={incompleteTodos.length}
            open={incompleteOpen}
            onToggle={() => setIncompleteOpen((current) => !current)}
          >
            {incompleteTodos.length ? (
              <TodoList
                key={ownerId}
                todos={incompleteTodos}
                allowManualMove={!normalizedQuery}
                busyId={busyId}
                openMenuId={openMenuId}
                onMenuToggle={(id) => setOpenMenuId((current) => current === id ? null : id)}
                onEdit={openEditor}
                onToggleCompleted={toggleCompleted}
                onTogglePinned={togglePinned}
                onCopy={copyTodo}
                onDelete={deleteTodo}
                onMove={moveTodo}
                onDrop={dropTodo}
              />
            ) : incompleteCount === 0 && completedTodos.length > 0 && !query ? (
              <div className="todo-cleared-state">
                <CheckCircle2 size={22} />
                <span><strong>待办已清空</strong><small>已完成的事项会继续保留在下方。</small></span>
              </div>
            ) : <p className="todo-section-empty">没有匹配的未完成待办。</p>}
          </TodoSection>

          <TodoSection
            title="已完成"
            count={completedTodos.length}
            open={completedOpen}
            onToggle={() => setCompletedOpen((current) => !current)}
          >
            {completedTodos.length ? (
              <TodoList
                todos={completedTodos}
                allowManualMove={false}
                busyId={busyId}
                openMenuId={openMenuId}
                onMenuToggle={(id) => setOpenMenuId((current) => current === id ? null : id)}
                onEdit={openEditor}
                onToggleCompleted={toggleCompleted}
                onTogglePinned={togglePinned}
                onCopy={copyTodo}
                onDelete={deleteTodo}
                onMove={moveTodo}
                onDrop={dropTodo}
              />
            ) : <p className="todo-section-empty">完成的待办会收在这里。</p>}
          </TodoSection>
        </div>
      ) : (
        <div className="empty-state compact-empty todo-empty-state">
          <ListChecks size={36} />
          <h2>{query ? "没有匹配的待办" : "还没有待办"}</h2>
          <p>{query ? "换个关键词，或清空搜索查看全部待办。" : "把要做的事记下来，完成一项就轻轻勾掉它。"}</p>
          {query ? (
            <button type="button" className="button secondary compact" onClick={() => updateQuery("")}>清空搜索</button>
          ) : (
            <button type="button" className="button primary compact" onClick={() => openEditor()}><Plus size={17} />新增第一项</button>
          )}
        </div>
      )}

      <button type="button" className="todo-floating-add" aria-label="新增待办" onClick={() => openEditor()}>
        <Plus size={27} />
      </button>

      {undoCompletion && (
        <div className="todo-undo-host" role="status" aria-live="polite">
          <article className="app-toast success todo-undo-toast">
            <CheckCircle2 size={18} />
            <span>已完成“{undoCompletion.title}”</span>
            <button type="button" onClick={() => void undoLastCompletion()}><Undo2 size={15} />撤销</button>
          </article>
        </div>
      )}

      {activeEditor !== undefined && (
        <TodoEditor
          key={activeEditor?.id ?? "new-todo"}
          ownerId={ownerId}
          todo={activeEditor ?? undefined}
          allTodos={todos}
          onClose={() => setTodoToEdit(undefined)}
        />
      )}
    </section>
  );
}

interface TodoSectionProps {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

function TodoSection({ title, count, open, onToggle, children }: TodoSectionProps) {
  return (
    <section className="todo-section">
      <button type="button" className="todo-section-toggle" aria-expanded={open} onClick={onToggle}>
        <span>{title}<small>{count}</small></span>
        {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
      </button>
      {open && <div className="todo-section-content">{children}</div>}
    </section>
  );
}

interface TodoListProps {
  todos: TodoItem[];
  allowManualMove: boolean;
  busyId: string | null;
  openMenuId: string | null;
  onMenuToggle: (id: string) => void;
  onEdit: (todo: TodoItem) => void;
  onToggleCompleted: (todo: TodoItem) => Promise<void>;
  onTogglePinned: (todo: TodoItem) => Promise<void>;
  onCopy: (todo: TodoItem) => Promise<void>;
  onDelete: (todo: TodoItem) => Promise<void>;
  onMove: (todo: TodoItem, direction: -1 | 1) => Promise<void>;
  onDrop: (todo: TodoItem, target: TodoItem) => Promise<void>;
}

function TodoList(props: TodoListProps) {
  const drag = useTodoDragSort(props.todos, props.allowManualMove && !props.busyId && !props.openMenuId, props.onDrop);
  const pinnedCount = useMemo(() => props.todos.filter((todo) => todo.is_pinned).length, [props.todos]);
  return (
    <div ref={drag.listRef} className={`todo-list ${drag.draggingId ? "sorting" : ""}`} role="list">
      {props.todos.map((todo, index) => {
        const firstInGroup = todo.is_pinned ? 0 : pinnedCount;
        const endOfGroup = todo.is_pinned ? pinnedCount : props.todos.length;
        return (
          <TodoCard
            key={todo.id}
            todo={todo}
            dragging={drag.draggingId === todo.id}
            dragStyle={drag.styleFor(todo.id)}
            busy={props.busyId === todo.id}
            menuOpen={props.openMenuId === todo.id}
            showMoveActions={props.allowManualMove}
            canMoveUp={props.allowManualMove && index > firstInGroup}
            canMoveDown={props.allowManualMove && index < endOfGroup - 1}
            onMenuToggle={() => props.onMenuToggle(todo.id)}
            onEdit={() => props.onEdit(todo)}
            onToggleCompleted={() => props.onToggleCompleted(todo)}
            onTogglePinned={() => props.onTogglePinned(todo)}
            onCopy={() => props.onCopy(todo)}
            onDelete={() => props.onDelete(todo)}
            onMove={(direction) => props.onMove(todo, direction)}
          />
        );
      })}
    </div>
  );
}

interface TodoCardProps {
  todo: TodoItem;
  dragging: boolean;
  dragStyle?: CSSProperties;
  busy: boolean;
  menuOpen: boolean;
  showMoveActions: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMenuToggle: () => void;
  onEdit: () => void;
  onToggleCompleted: () => Promise<void>;
  onTogglePinned: () => Promise<void>;
  onCopy: () => Promise<void>;
  onDelete: () => Promise<void>;
  onMove: (direction: -1 | 1) => Promise<void>;
}

function TodoCard({
  todo,
  dragging,
  dragStyle,
  busy,
  menuOpen,
  showMoveActions,
  canMoveUp,
  canMoveDown,
  onMenuToggle,
  onEdit,
  onToggleCompleted,
  onTogglePinned,
  onCopy,
  onDelete,
  onMove
}: TodoCardProps) {
  const completed = Boolean(todo.completed_at);
  const reminderText = todo.reminder_enabled && todo.reminder_at && !completed
    ? formatTodoReminderLabel(todo.reminder_at)
    : "";
  return (
    <article
      role="listitem"
      data-todo-id={todo.id}
      className={`todo-card ${completed ? "completed" : ""} ${busy ? "busy" : ""} ${menuOpen ? "menu-open" : ""} ${dragging ? "dragging" : ""}`}
      style={{ "--todo-card-color": normalizeTodoColor(todo.color), ...dragStyle } as CSSProperties}
    >
      <button
        type="button"
        className="todo-check-button"
        disabled={busy}
        aria-label={completed ? `恢复待办 ${todo.title}` : `完成待办 ${todo.title}`}
        onClick={() => void onToggleCompleted()}
      >
        <span>{completed && <Check size={16} strokeWidth={3} />}</span>
      </button>
      <button type="button" className="todo-card-body" disabled={busy} aria-label={`编辑待办 ${todo.title}`} onClick={onEdit}>
        <span className="todo-card-title">{todo.title}</span>
        {(todo.is_pinned || reminderText) && (
          <span className="todo-card-meta">
            {todo.is_pinned && <small><Pin size={12} />置顶</small>}
            {reminderText && <small><Bell size={12} />{reminderText}</small>}
          </span>
        )}
      </button>
      <div className="todo-card-menu-shell">
        <button
          type="button"
          className="todo-card-menu-trigger"
          aria-label={`待办“${todo.title}”操作`}
          aria-expanded={menuOpen}
          disabled={busy}
          onClick={onMenuToggle}
        >
          <MoreHorizontal size={20} />
        </button>
        {menuOpen && (
          <div className="todo-card-menu" role="menu">
            <button type="button" role="menuitem" onClick={() => void onTogglePinned()}>
              {todo.is_pinned ? <PinOff size={15} /> : <Pin size={15} />}{todo.is_pinned ? "取消置顶" : "置顶"}
            </button>
            {showMoveActions && <button type="button" role="menuitem" disabled={!canMoveUp} onClick={() => void onMove(-1)}><ChevronUp size={15} />上移</button>}
            {showMoveActions && <button type="button" role="menuitem" disabled={!canMoveDown} onClick={() => void onMove(1)}><ChevronDown size={15} />下移</button>}
            <button type="button" role="menuitem" onClick={() => void onCopy()}><ClipboardCopy size={15} />复制</button>
            <button type="button" role="menuitem" className="danger" onClick={() => void onDelete()}><Trash2 size={15} />删除</button>
          </div>
        )}
      </div>
    </article>
  );
}

interface TodoEditorProps {
  ownerId: string;
  todo?: TodoItem;
  allTodos: TodoItem[];
  onClose: () => void;
}

function TodoEditor({ ownerId, todo, allTodos, onClose }: TodoEditorProps) {
  const [title, setTitle] = useState(todo?.title ?? "");
  const [color, setColor] = useState(normalizeTodoColor(todo?.color));
  const [pinned, setPinned] = useState(todo?.is_pinned ?? false);
  const [completed, setCompleted] = useState(Boolean(todo?.completed_at));
  const [reminderEnabled, setReminderEnabled] = useState(Boolean(todo?.reminder_enabled && !todo?.completed_at));
  const [reminderInput, setReminderInput] = useState(toDatetimeLocalInput(todo?.reminder_at) ?? defaultReminderInputValue());
  const [reminderMessage, setReminderMessage] = useState("");
  const [reminderError, setReminderError] = useState("");
  const [enablingReminder, setEnablingReminder] = useState(false);
  const [saving, setSaving] = useState(false);
  const selectedColor = normalizeTodoColor(color);
  const customColorSelected = !TODO_COLORS.some((option) => option.toLowerCase() === selectedColor.toLowerCase());

  async function toggleReminder(enabled: boolean) {
    setReminderError("");
    setReminderMessage("");
    if (!enabled) {
      setReminderEnabled(false);
      return;
    }
    setReminderEnabled(true);
    if (!reminderInput) setReminderInput(defaultReminderInputValue());
    setEnablingReminder(true);
    try {
      const result = await enableNotifications((stage) => {
        setReminderMessage({
          permission: "正在检查系统通知权限…",
          "service-worker": "正在启动应用后台服务…",
          "push-service": "正在连接手机系统推送服务…",
          cloud: "正在保存云端推送订阅…"
        }[stage]);
      });
      if (result === "denied") {
        setReminderEnabled(false);
        setReminderMessage("未获得通知权限，请在系统或浏览器设置中允许通知后重试。");
      } else if (result === "unsupported") {
        setReminderEnabled(false);
        setReminderMessage("当前环境不支持系统通知。");
      } else if (result === "local-only") {
        setReminderMessage("已启用提醒；登录并完成云端通知配置后，可在应用关闭时接收。");
      } else {
        setReminderMessage("系统提醒已启用。");
      }
    } catch (error) {
      setReminderMessage(errorMessage(error, "通知启用失败。应用打开时仍会尝试本地提醒。"));
    } finally {
      setEnablingReminder(false);
    }
  }

  async function save() {
    const normalizedTitle = title.trim();
    setReminderError("");
    if (!normalizedTitle) {
      showToast("请填写待办内容。", "error");
      return;
    }
    const reminderAt = reminderEnabled && !completed ? parseReminderInput(reminderInput) : null;
    if (reminderEnabled && !completed) {
      if (!reminderAt) {
        setReminderError("请选择提醒日期和时间。");
        return;
      }
      if (reminderAt.getTime() <= Date.now()) {
        setReminderError("提醒时间必须晚于现在。");
        return;
      }
    }
    if (saving) return;
    setSaving(true);
    try {
      const nextReminderAt = reminderAt?.toISOString() ?? null;
      const reminderChanged = todo
        ? Boolean(todo.reminder_enabled) !== Boolean(reminderEnabled && !completed)
          || (todo.reminder_at ?? null) !== nextReminderAt
        : Boolean(reminderEnabled && !completed);
      const record: TodoItem = {
        ...syncFields(todo, ownerId),
        title: normalizedTitle,
        color: normalizeTodoColor(color),
        is_pinned: pinned,
        sort_order: todo?.sort_order ?? nextSortOrder(allTodos),
        completed_at: completed ? (todo?.completed_at ?? new Date().toISOString()) : null,
        reminder_enabled: reminderEnabled && !completed,
        reminder_at: nextReminderAt,
        reminder_sent_at: reminderChanged ? null : (todo?.reminder_sent_at ?? null)
      };
      await putRecordAndQueue("todos", record);
      await refreshNativeReminderSchedule(ownerId);
      showToast(todo ? "待办已保存。" : "待办已添加。", "success");
      onClose();
    } catch (error) {
      showToast(errorMessage(error, "保存待办失败，请稍后重试。"), "error", 6000);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={todo ? "编辑待办" : "新增待办"} onClose={onClose} className="todo-editor-modal">
      <form className="form-stack todo-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>
          待办内容
          <input
            aria-label="待办内容"
            value={title}
            maxLength={120}
            placeholder="例如：整理本周课程资料"
            onChange={(event) => setTitle(event.target.value)}
          />
          <small>{title.length}/120</small>
        </label>
        <fieldset className="todo-color-fieldset">
          <legend>卡片颜色</legend>
          <div className="todo-color-options">
            {TODO_COLORS.map((option) => (
              <button
                key={option}
                type="button"
                className={selectedColor.toLowerCase() === option.toLowerCase() ? "selected" : ""}
                style={{ backgroundColor: option }}
                aria-label={`选择颜色 ${option}`}
                aria-pressed={selectedColor.toLowerCase() === option.toLowerCase()}
                onClick={() => setColor(option)}
              >
                {selectedColor.toLowerCase() === option.toLowerCase() && <Check size={15} />}
              </button>
            ))}
            <label
              className={`todo-custom-color ${customColorSelected ? "selected" : ""}`}
              style={{ "--todo-custom-selected-color": selectedColor } as CSSProperties}
              title="自定义颜色"
            >
              <span className="todo-visually-hidden">自定义颜色</span>
              {customColorSelected && <Check size={15} />}
              <input type="color" aria-label="自定义颜色" value={selectedColor} onChange={(event) => setColor(event.target.value)} />
            </label>
          </div>
        </fieldset>
        <div className="todo-editor-switches">
          <label className="checkbox-label"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.target.checked)} />置顶显示</label>
          <label className="checkbox-label"><input type="checkbox" checked={completed} onChange={(event) => setCompleted(event.target.checked)} />标记为已完成</label>
          <label className="checkbox-label"><input type="checkbox" checked={reminderEnabled} disabled={completed || enablingReminder} onChange={(event) => void toggleReminder(event.target.checked)} /><Bell size={16} />提醒我</label>
        </div>
        {reminderEnabled && !completed && (
          <label>
            提醒时间
            <input
              type="datetime-local"
              value={reminderInput}
              onChange={(event) => {
                setReminderInput(event.target.value);
                setReminderError("");
              }}
            />
          </label>
        )}
        {reminderMessage && <p className="todo-reminder-message">{reminderMessage}</p>}
        {reminderError && <p className="auth-message error">{reminderError}</p>}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={saving || enablingReminder} onClick={onClose}>取消</button>
          <button type="submit" className="button primary" disabled={saving || enablingReminder}>{saving ? "保存中…" : enablingReminder ? "正在启用提醒…" : "保存待办"}</button>
        </div>
      </form>
    </Modal>
  );
}

function compareCompletedTodos(left: TodoItem, right: TodoItem): number {
  const completionOrder = (right.completed_at ?? "").localeCompare(left.completed_at ?? "");
  return completionOrder || right.updated_at.localeCompare(left.updated_at) || left.id.localeCompare(right.id);
}

function nextSortOrder(todos: TodoItem[]): number {
  const minimum = todos.reduce((current, item) => Math.min(current, Number.isFinite(item.sort_order) ? item.sort_order : 0), 0);
  return minimum - SORT_ORDER_STEP;
}

function normalizeTodoColor(color?: string): string {
  return color && /^#[\da-f]{6}$/i.test(color) ? color : DEFAULT_TODO_COLOR;
}

function parseReminderInput(value: string): Date | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const date = dateAtProductTime(match[1], match[2]);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toDatetimeLocalInput(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = productDateTimeParts(date);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

function defaultReminderInputValue(): string {
  const date = new Date(Date.now() + 60 * 60_000);
  const parts = productDateTimeParts(date);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

function formatTodoReminderLabel(value: string): string {
  const input = toDatetimeLocalInput(value);
  return input ? input.replace("T", " ") : "已设置提醒";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}
