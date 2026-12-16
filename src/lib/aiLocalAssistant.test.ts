import { describe, expect, it } from "vitest";
import type { Course, CourseSchedule, EventItem, FocusSession, Semester } from "../types";
import { resolveLocalAssistantAction } from "./aiLocalAssistant";
import type { ScheduleAssistantInput } from "./scheduleAssistant";

const now = new Date(2026, 6, 8, 12, 0, 0);

const baseFields = {
  user_id: "u1",
  created_at: now.toISOString(),
  updated_at: now.toISOString(),
  deleted_at: null,
  version: 1,
  device_id: "test"
};

const semester: Semester = {
  ...baseFields,
  id: "sem-1",
  name: "2026 秋", start_date: "2026-07-06", total_weeks: 16, is_current: true
};

const course: Course = {
  ...baseFields,
  id: "course-1",
  semester_id: semester.id, name: "高数", teacher: "张老师", classroom: "A101", color: "#3d82b8", note: ""
};

const schedule: CourseSchedule = {
  ...baseFields,
  id: "sch-1",
  course_id: course.id, weekday: 3, start_period: 1, end_period: 2, weeks: [1, 2, 3]
};

const eventItem: EventItem = {
  ...baseFields,
  id: "ev-1",
  event_type: "event", title: "交作业", start_date: "2026-07-08", end_date: "2026-07-08",
  start_time: "09:00", end_time: "10:00", all_day: false, category_id: null, color: "#e36b32",
  location: "", note: "", recurrence_type: "none", recurrence_until: null, recurrence_interval: 1,
  reminder_enabled: false, reminder_minutes_before: 10, timezone: "Asia/Shanghai"
};

const focusSession: FocusSession = {
  ...baseFields,
  id: "focus-1",
  mode: "stopwatch", task_title: "交作业", linked_event_id: eventItem.id,
  planned_seconds: null, duration_seconds: 1800,
  started_at: new Date(2026, 6, 8, 10, 0, 0).toISOString(),
  ended_at: new Date(2026, 6, 8, 10, 30, 0).toISOString(),
  completed: true, interrupted: false
};

const input: ScheduleAssistantInput = {
  semester,
  courses: [course],
  schedules: [schedule],
  cancellations: [],
  events: [eventItem],
  categories: [],
  occurrenceStates: [],
  periods: [
    { ...baseFields, id: "p1", semester_id: semester.id, weekday: 3, period_number: 1, kind: "period", sort_order: 1, name: "第一节", start_time: "08:00", end_time: "08:45" },
    { ...baseFields, id: "p2", semester_id: semester.id, weekday: 3, period_number: 2, kind: "period", sort_order: 2, name: "第二节", start_time: "08:55", end_time: "09:40" }
  ],
  focusSessions: [focusSession],
  now
};

describe("AI 助手本地直通分流", () => {
  it("符合快速录入格式时在本地解析创建", () => {
    expect(resolveLocalAssistantAction("明天 9:00 交作业", input, { now })).toEqual({
      kind: "create_event",
      sourceText: "明天 9:00 交作业",
      draft: { title: "交作业", date: "2026-07-09", startTime: "09:00", endTime: "10:00" }
    });
    expect(resolveLocalAssistantAction("帮我添加 这周五 14:30 开组会", input, { now })).toEqual({
      kind: "create_event",
      sourceText: "帮我添加 这周五 14:30 开组会",
      draft: { title: "开组会", date: "2026-07-10", startTime: "14:30", endTime: "15:30" }
    });
  });

  it("常见单日与统计查询直接本地回答", () => {
    expect(resolveLocalAssistantAction("看看我今天的安排", input, { now })).toMatchObject({
      kind: "answer_query",
      answer: expect.stringContaining("交作业")
    });
    expect(resolveLocalAssistantAction("今天有哪些未完成事项？", input, { now })).toMatchObject({
      kind: "answer_query",
      answer: expect.stringContaining("交作业")
    });
    expect(resolveLocalAssistantAction("高数在哪个教室？", input, { now })).toMatchObject({
      kind: "answer_query",
      answer: expect.stringContaining("A101")
    });
    expect(resolveLocalAssistantAction("最近有哪些逾期事项？", input, { now })?.kind).toBe("answer_query");
    expect(resolveLocalAssistantAction("这周完成率多少？", input, { now })).toMatchObject({
      kind: "answer_query",
      answer: expect.stringContaining("完成率 0%")
    });
    expect(resolveLocalAssistantAction("今天专注了多久？", input, { now })).toMatchObject({
      kind: "answer_query",
      answer: expect.stringContaining("30:00")
    });
    expect(resolveLocalAssistantAction("明天有冲突吗？", input, { now })?.kind).toBe("answer_query");
  });

  it("带附件、修改删除、复杂范围、规划分析或自由问答时交回云端 AI", () => {
    expect(resolveLocalAssistantAction("明天 9:00 交作业", input, { now, hasAttachments: true })).toBeNull();
    expect(resolveLocalAssistantAction("今天有什么安排？", input, { now, hasAttachments: true })).toBeNull();

    const cloudCases = [
      "明天 9:00 交作业改成 10:00",
      "明天 9:00 取消开会",
      "明天 9:00 到 11:00 开组会",
      "明天 9:00 交作业，提前10分钟提醒",
      "明天 9:00 交作业，10:00 开会",
      "明天 9:00 交作业有冲突吗",
      "明天下午3点有什么课",
      "明天开会地点在哪里？",
      "检查本周时间冲突",
      "这周有什么安排？",
      "帮我规划这周重点",
      "看看最新安排",
      "这个应用怎么用",
      "今天完成率多少？",
      "这周专注了多久？",
      "帮我记一条备忘录",
      "创建端午节",
      "你好"
    ];
    for (const prompt of cloudCases) {
      expect(resolveLocalAssistantAction(prompt, input, { now }), prompt).toBeNull();
    }
  });
});
