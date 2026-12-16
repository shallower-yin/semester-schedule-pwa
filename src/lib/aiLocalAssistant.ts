import { parseQuickEntry, type QuickEntryDraft } from "./quickEntry";
import { answerScheduleQuestion, type ScheduleAssistantInput } from "./scheduleAssistant";

export const LOCAL_NO_QUOTA_NOTE = "（本次在本地完成，未消耗 AI 额度。）";

export type LocalAssistantResolution =
  | { kind: "create_event"; draft: QuickEntryDraft; sourceText: string }
  | { kind: "answer_query"; answer: string };

export interface LocalAssistantOptions {
  hasAttachments?: boolean;
  now?: Date;
}

const CREATE_PREFIX_RE = /^(?:请|帮我|给我)?\s*(?:添加|创建|新增|新建)\s*(?:一个|一条)?\s*(?:事项|日程)?\s*/u;
const QUICK_ENTRY_BLOCK_RE = /(农历|阴历|旧历|备忘录|待办清单|文件夹|提醒我|提前\s*\d+|重复|每天|每周|每月|每年|隔天|工作日|改成|改为|改到|修改|调整|顺延|推迟|延后|删除|删掉|取消|移除|完成|标记|冲突|撞|重叠|完成率|完成情况|打卡率|逾期|拖延|过期|专注|番茄|学习时长|教室|在哪|哪里|老师|教师|地点|分类|类别|颜色|备注|规划|计划一下|建议|分析|总结|复盘|怎么|如何|为什么|为何|有没有|是不是|行不行|可以吗|好吗|吗|呢|并且|然后|顺便|还有)/;
const EXTRA_TIME_OR_DATE_RE = /\d{1,2}\s*[:：点時时]\s*\d{0,2}|(?:今天|明天|后天|大后天|昨天|这周|本周|下周|周[一二三四五六日天1-7]|星期[一二三四五六日天1-7])/;
const DURATION_RE = /(?:\d+(?:\.\d+)?|半)\s*(?:个)?(?:小时|钟头|分钟|天)/;

const QUERY_BLOCK_RE = /(规划|安排一下|帮我排|重新排|怎么|如何|为何|为什么|建议|分析|总结|复盘|优化|整理|梳理|对比|比较|评价|解释|翻译|脑图|思维导图|导图|转写|额度|权限|口令|设置|同步|备份|导出|导入|登录|注册|应用|软件|功能|使用|帮助|天气|写|生成|创建|添加|新增|新建|修改|改成|改为|改到|调整|删除|删掉|去掉|移除|取消|标记|提醒|备忘|待办清单|文件夹|纪念日|生日|节日|农历|阴历|旧历|如果|假如|假设|应该|适合|最好|先做|优先|顺便|还有|除了|以及|并且|另外|同时|上周|上个月|下个月|下下周|这月|本月|今年|明年|去年|未来|接下来|以后|之后)/;
const SINGLE_DATE_RE = /(?:今天|明天|后天|昨天|(?:这周|本周|下周)(?:周|星期|礼拜)?[一二三四五六日天1-7]|(?:周|星期|礼拜)[一二三四五六日天1-7]|(?:\d{4}年)?\d{1,2}月\d{1,2}(?:日|号)?)/;
const CLOCK_TIME_RE = /\d{1,2}\s*[:：点時时]/;

export function resolveLocalAssistantAction(
  text: string,
  input: ScheduleAssistantInput,
  options: LocalAssistantOptions = {}
): LocalAssistantResolution | null {
  if (options.hasAttachments) return null;
  const trimmed = text.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const now = options.now ?? input.now ?? new Date();

  const draft = matchLocalQuickEntry(trimmed, now);
  if (draft) return { kind: "create_event", draft, sourceText: trimmed };

  if (shouldAnswerScheduleLocally(trimmed, input)) {
    return { kind: "answer_query", answer: answerScheduleQuestion(trimmed, { ...input, now }) };
  }
  return null;
}

export function matchLocalQuickEntry(text: string, now = new Date()): QuickEntryDraft | null {
  const trimmed = text.trim().replace(/。$/, "");
  if (!trimmed || /[\r\n?？!！,，;；。、]/.test(trimmed)) return null;
  if (QUICK_ENTRY_BLOCK_RE.test(trimmed)) return null;
  const candidate = trimmed.replace(CREATE_PREFIX_RE, "").trim();
  const draft = parseQuickEntry(candidate, now);
  if (!draft) return null;
  if (draft.title.length > 40) return null;
  if (/^(?:到|至|-|~|—)/.test(draft.title)) return null;
  if (EXTRA_TIME_OR_DATE_RE.test(draft.title) || DURATION_RE.test(draft.title)) return null;
  return draft;
}

export function shouldAnswerScheduleLocally(text: string, input: ScheduleAssistantInput): boolean {
  const singleClause = text.trim().replace(/[？?。！!]+$/, "");
  if (!singleClause || /[\r\n,，;；。！？!?]/.test(singleClause)) return false;
  const query = singleClause.replace(/\s+/g, "");
  if (!query || query.length > 40 || QUERY_BLOCK_RE.test(query)) return false;

  const hasSingleDate = SINGLE_DATE_RE.test(query);
  const hasMultiDayRange = /(?:这周|本周|下周|整周|本周内|最近|近\d+天|这两天|几天)/.test(
    query.replace(/(?:这周|本周|下周)(?:周|星期|礼拜)?[一二三四五六日天1-7]/g, "")
  );

  if (/(逾期|拖延|过期)/.test(query)) {
    return !hasSingleDate && !/(这周|本周|下周|整周)/.test(query);
  }
  if (/(完成率|完成情况|打卡率)/.test(query)) {
    return /(这周|本周|最近7天|近7天)/.test(query);
  }
  if (/(专注|番茄|学习时长)/.test(query)) {
    return /(今天|最近7天|近7天)/.test(query)
      && !/(昨天|明天|后天|这周|本周|下周|周[一二三四五六日天1-7]|\d+月\d+)/.test(query);
  }
  if (/(冲突|撞|重叠)/.test(query)) {
    return !hasMultiDayRange && !CLOCK_TIME_RE.test(query) && (hasSingleDate || !/(周|月|天)/.test(query));
  }
  if (/(教室|在哪|哪里|地点|老师|教师)/.test(query)) {
    return Boolean(input.semester) && input.courses.some(
      (course) => !course.deleted_at && course.name.trim().length > 0 && query.includes(course.name.replace(/\s+/g, ""))
    );
  }
  if (!hasSingleDate || hasMultiDayRange || CLOCK_TIME_RE.test(query)) return false;
  return /(安排|日程|事项|未完成|没做|未做|待办|课程|课|第[一二三四五六七八九十\d]+节)/.test(query);
}
