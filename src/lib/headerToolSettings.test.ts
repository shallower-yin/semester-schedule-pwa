import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_HEADER_TOOLS, DESKTOP_HEADER_TOOLS, loadHeaderToolSettings, saveHeaderToolSettings } from "./headerToolSettings";

describe("顶部按钮设置", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("没有设置时使用默认工具", () => {
    expect(loadHeaderToolSettings()).toEqual(DEFAULT_HEADER_TOOLS);
  });

  it("允许保存为空，表示顶部不显示工具", () => {
    expect(saveHeaderToolSettings([])).toEqual([]);
    expect(loadHeaderToolSettings()).toEqual([]);
  });

  it("过滤无效工具并去重", () => {
    localStorage.setItem("semester-schedule-header-tools-v2", JSON.stringify(["search", "bad", "search", "aiAssistant"]));
    expect(loadHeaderToolSettings()).toEqual(["search", "aiAssistant"]);
  });

  it("保留原有顶部工具默认顺序并合并旧助手入口", () => {
    localStorage.setItem("semester-schedule-header-tools", JSON.stringify(["account", "scheduleAssistant", "aiAssistant", "quickEntry", "search"]));
    expect(loadHeaderToolSettings()).toEqual(DEFAULT_HEADER_TOOLS);
  });

  it("旧设置迁移时保持手机端默认不显示脑图和音频入口，且将旧入口映射为 AI 助手", () => {
    localStorage.setItem("semester-schedule-header-tools", JSON.stringify(["account", "scheduleAssistant", "aiAssistant", "mindMap", "audioTranscription", "quickEntry", "search"]));
    expect(loadHeaderToolSettings()).toEqual(DEFAULT_HEADER_TOOLS);
  });

  it("v2 设置仅保留旧入口时迁移为 AI 助手，不留下空入口", () => {
    localStorage.setItem("semester-schedule-header-tools-v2", JSON.stringify(["account", "scheduleAssistant", "quickEntry", "search"]));
    expect(loadHeaderToolSettings()).toEqual(["account", "aiAssistant", "search"]);
  });

  it("允许用户主动勾选脑图和音频入口", () => {
    expect(saveHeaderToolSettings(["account", "mindMap", "audioTranscription"])).toEqual(["account", "mindMap", "audioTranscription"]);
    expect(loadHeaderToolSettings()).toEqual(["account", "mindMap", "audioTranscription"]);
  });

  it("翻译助手默认不占顶部位置，但允许主动勾选", () => {
    expect(DEFAULT_HEADER_TOOLS).not.toContain("translation");
    expect(saveHeaderToolSettings(["account", "translation"])).toEqual(["account", "translation"]);
    expect(loadHeaderToolSettings()).toEqual(["account", "translation"]);
  });

  it("网页端固定显示翻译助手入口，不受手机顶部设置影响", () => {
    expect(DESKTOP_HEADER_TOOLS).toContain("translation");
  });
  it("身份验证器可固定到手机顶部，并保留在电脑工具入口", () => {
    expect(saveHeaderToolSettings(["account", "otp", "search"])).toEqual(["account", "otp", "search"]);
    expect(loadHeaderToolSettings()).toEqual(["account", "otp", "search"]);
    expect(DESKTOP_HEADER_TOOLS).toContain("otp");
  });
});
