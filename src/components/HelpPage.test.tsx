import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HelpPage } from "./HelpPage";

describe("使用说明", () => {
  it("直接展示常见问题，并说明 AI 助手本地直通与云端额度规则", () => {
    render(<HelpPage />);

    expect(screen.getByRole("heading", { name: "AI 助手怎么快速录入和查日程？" })).toBeInTheDocument();
    expect(screen.getByText(/原快速录入和日程助手已合并进 AI 助手/)).toBeInTheDocument();
    expect(screen.getByText(/不消耗 AI 额度/)).toBeInTheDocument();
    expect(screen.getByText(/自动走云端 AI/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "安卓桌面组件怎么添加？" })).toBeInTheDocument();
    expect(screen.getByText(/点击“添加桌面组件”/)).toBeInTheDocument();
    expect(screen.getByText(/找到“日程计划表”下的“今日日程”/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "帮助" })).not.toBeInTheDocument();
    expect(screen.queryByText("最短路径")).not.toBeInTheDocument();
  });
});
