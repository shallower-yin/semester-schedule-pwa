import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setCurrentUserId } from "../lib/identity";
import { exportText } from "../lib/fileExport";
import { OtpVault, otpCloudTransport, type OtpVaultRecord } from "../lib/otpVault";
import { generateTotp } from "../lib/totp";
import { legacyOtpEntry as parameters, legacyOtpPassword as password, legacyOtpRecord } from "../test/otpLegacyFixture";
import { OtpDialog } from "./OtpDialog";
import jsQR from "jsqr";

vi.mock("jsqr", () => ({ default: vi.fn() }));
vi.mock("../lib/fileExport", () => ({ exportText: vi.fn(async () => ({ saved: true })) }));
vi.mock("../lib/toast", () => ({ showToast: vi.fn() }));
const rows = new Map<string, OtpVaultRecord>();
const token = "sk-TestToken_019/AbC+=test";
const clipboard = vi.fn(async () => {});
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
beforeAll(() => vi.stubGlobal("crypto", webcrypto));
afterAll(() => {
  vi.unstubAllGlobals();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});
beforeEach(() => {
  localStorage.clear(); rows.clear(); clipboard.mockClear();
  vi.mocked(exportText).mockReset().mockResolvedValue({ saved: true });
  setCurrentUserId("alice");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
  vi.spyOn(otpCloudTransport, "read").mockImplementation(async owner => structuredClone(rows.get(owner) ?? null));
  vi.spyOn(otpCloudTransport, "write").mockImplementation(async (owner, expected, payload) => {
    if ((rows.get(owner)?.revision ?? 0) !== expected) return null;
    const row = { user_id: owner, revision: expected + 1, payload, updated_at: new Date().toISOString() };
    rows.set(owner, structuredClone(row));
    return row;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

async function seed() {
  const vault = new OtpVault("alice");
  await vault.load(); await vault.save(parameters); await vault.sync(); vault.lock();
}
function open(ownerId = "alice") { return render(<OtpDialog ownerId={ownerId} onClose={vi.fn()} onSignIn={vi.fn()} />); }
async function expandAccount(name: string) {
  const toggle = await screen.findByRole("button", { name });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  return toggle;
}
async function codeButton(account = "GitHub · otp-test@example.invalid") {
  await expandAccount(account);
  const copy = await screen.findByRole("button", { name: `复制 ${account} 验证码` });
  await waitFor(() => expect(copy).toBeEnabled());
  return copy;
}
async function addKey(issuer: string, value: string) {
  fireEvent.click(await screen.findByRole("button", { name: "添加账号" }));
  fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: issuer } });
  fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
  await waitFor(() => expect(screen.queryByLabelText("密码、密钥或 API Key")).not.toBeInTheDocument());
}
async function selectBackup(content: string) {
  const file = new File([content], "backup.json", { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => content });
  fireEvent.click(screen.getByText("备份与恢复"));
  fireEvent.change(screen.getByLabelText("选择身份验证器备份"), { target: { files: [file] } });
  await screen.findByRole("button", { name: "合并导入" });
}

describe("身份验证器界面", () => {
  it("未登录时提供登录入口，不请求或暴露其他账号的密钥", () => {
    const signIn = vi.fn();
    render(<OtpDialog ownerId="local" onClose={vi.fn()} onSignIn={signIn} />);
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    expect(signIn).toHaveBeenCalledOnce();
    expect(otpCloudTransport.read).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("原解锁密码")).not.toBeInTheDocument();
  });
  it("首次打开直接添加账号，沿用同一个输入框自动识别普通令牌，不显示验证码或类型选择", async () => {
    open();
    expect(await screen.findByRole("button", { name: "添加账号" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/密码/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /锁定/ })).not.toBeInTheDocument();
    await addKey("API", token);
    expect(screen.queryByLabelText("API 原始密钥")).not.toBeInTheDocument();
    expect(await expandAccount("API")).toHaveAttribute("aria-expanded", "true");
    const item = screen.getByLabelText("API 原始密钥").closest("li")!;
    expect(item).toHaveTextContent(token);
    expect(item.querySelector(".otp-secret-note")).toBeNull();
    expect(screen.queryByLabelText("API 备注")).not.toBeInTheDocument();
    expect(within(item).queryByRole("button", { name: /验证码/ })).not.toBeInTheDocument();
    expect(within(item).queryByText(/秒$/)).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "复制 API 原始密钥" }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(token));
    await waitFor(() => expect(rows.get("alice")?.payload.version).toBe(2));
    const payload = rows.get("alice")!.payload;
    if (payload.version !== 2) throw new Error("expected plaintext vault");
    expect(payload.items[0]).not.toHaveProperty("note");
  });
  it.each([["普通密钥", token], ["TOTP", parameters.secret]])("创建 %s 的可选备注显示在密钥左侧，搜索备注可找到账号且复制仍为原文", async (_kind, secret) => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "添加账号" }));
    const noteInput = screen.getByLabelText("备注");
    expect(noteInput).not.toBeRequired();
    expect(noteInput).toHaveAttribute("maxlength", "80");
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: "Notes" } });
    fireEvent.change(noteInput, { target: { value: "  个人用途  " } });
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: secret } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await expandAccount("Notes");
    const note = await screen.findByLabelText("Notes 备注");
    const value = screen.getByLabelText("Notes 原始密钥");
    expect(note).toHaveTextContent("个人用途");
    expect(note).toHaveAttribute("title", "个人用途");
    expect(note.nextElementSibling).toContainElement(value);
    expect(note.compareDocumentPosition(value) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制 Notes 原始密钥" }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledExactlyOnceWith(secret));
    fireEvent.change(screen.getByLabelText("搜索账号"), { target: { value: "个人用途" } });
    expect(screen.getByLabelText("Notes 备注")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("搜索账号"), { target: { value: "其他用途" } });
    expect(screen.queryByLabelText("Notes 原始密钥")).not.toBeInTheDocument();
    await waitFor(() => expect(rows.get("alice")?.payload).toMatchObject({ version: 2, items: [expect.objectContaining({ secret, note: "个人用途" })] }));
  });
  it.each([
    ["普通令牌", { kind: "secret" as const, issuer: "Notes", account: "", secret: token }],
    ["已有普通 Base32 密钥", { kind: "secret" as const, issuer: "Notes", account: "", secret: parameters.secret }],
    ["TOTP", { ...parameters, kind: "totp" as const, issuer: "Notes", account: "" }]
  ])("编辑 %s 可新增、修改和清空备注，重开后保留结果且类型不变", async (_kind, entry) => {
    const vault = new OtpVault("alice");
    await vault.load(); await vault.save(entry, "existing"); await vault.sync();
    let view = open();
    let previous = "";
    for (const note of [" 新增备注 ", "修改备注", " \t "]) {
      fireEvent.click(await screen.findByRole("button", { name: "编辑 Notes" }));
      expect(screen.getByLabelText("备注")).toHaveValue(previous);
      fireEvent.change(screen.getByLabelText("备注"), { target: { value: note } });
      fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
      await waitFor(() => expect(screen.queryByLabelText("备注")).not.toBeInTheDocument());
      previous = note.trim();
      await waitFor(() => {
        const payload = rows.get("alice")?.payload;
        if (payload?.version !== 2) throw new Error("expected plaintext vault");
        expect(payload.items).toHaveLength(1);
        expect(payload.items[0]).toMatchObject({ id: "existing", kind: entry.kind, secret: entry.secret });
        if (previous) expect(payload.items[0]).toHaveProperty("note", previous);
        else expect(payload.items[0]).not.toHaveProperty("note");
      });
      await screen.findByText("已同步");
      view.unmount(); view = open();
      expect(await screen.findByRole("button", { name: "Notes" })).toHaveAttribute("aria-expanded", "false");
      await expandAccount("Notes");
      expect(await screen.findByLabelText("Notes 原始密钥")).toHaveTextContent(entry.secret);
      if (previous) expect(screen.getByLabelText("Notes 备注")).toHaveTextContent(previous);
      else expect(screen.queryByLabelText("Notes 备注")).not.toBeInTheDocument();
    }
  });
  it("2FA 和令牌在同一列表共存，2FA 可复制动态验证码和原始密钥", async () => {
    await seed();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T12:00:10+08:00"));
    open();
    fireEvent.click(await codeButton());
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(expect.stringMatching(/^\d{6}$/)));
    expect(clipboard).toHaveBeenCalledWith(await generateTotp(parameters));
    expect(screen.getByLabelText("GitHub · otp-test@example.invalid 原始密钥")).toHaveTextContent(parameters.secret);
    expect(screen.getByLabelText("GitHub · otp-test@example.invalid 剩余有效期")).toHaveTextContent(/^\d+ 秒$/);
    fireEvent.click(screen.getByRole("button", { name: "复制 GitHub · otp-test@example.invalid 原始密钥" }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(parameters.secret));
    await addKey("API", token);
    expect(await codeButton()).toBeEnabled();
    expect(screen.queryByLabelText("API 原始密钥")).not.toBeInTheDocument();
    await expandAccount("API");
    expect(screen.getByLabelText("API 原始密钥")).toHaveTextContent(token);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
  it("一个账号保存多条密码、API 和 2FA，每条一行且验证码属于对应密钥", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:10+08:00"));
    const view = open();
    fireEvent.click(await screen.findByRole("button", { name: "添加账号" }));
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: parameters.issuer } });
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: parameters.account } });
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: "  Password!123  " } });
    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "登录用途" } });
    for (const [value, note] of [[token, "API"], [parameters.secret, "二步验证"]]) {
      fireEvent.click(screen.getByRole("button", { name: "添加密码或密钥" }));
      fireEvent.change(screen.getAllByLabelText("密码、密钥或 API Key").at(-1)!, { target: { value } });
      fireEvent.change(screen.getAllByLabelText("备注").at(-1)!, { target: { value: note } });
    }
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await expandAccount("GitHub · otp-test@example.invalid");
    const seed = await screen.findByLabelText("GitHub · otp-test@example.invalid · 3 原始密钥");
    const account = seed.closest("li")!;
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    const entries = within(account).getAllByRole("group");
    expect(entries).toHaveLength(3);
    for (const [index, note] of ["登录用途", "API", "二步验证"].entries()) {
      const label = `GitHub · otp-test@example.invalid · ${index + 1}`;
      const tag = within(entries[index]).getByLabelText(`${label} 备注`);
      expect(tag).toHaveTextContent(note);
      expect(tag.nextElementSibling).toContainElement(within(entries[index]).getByLabelText(`${label} 原始密钥`));
    }
    expect(within(entries[0]).queryByLabelText(/验证码/)).not.toBeInTheDocument();
    expect(within(entries[1]).queryByLabelText(/验证码/)).not.toBeInTheDocument();
    const code = within(entries[2]).getByRole("button", { name: /验证码/ });
    await waitFor(() => expect(code).toBeEnabled());
    const expectedCode = await generateTotp(parameters);
    expect(code.textContent?.replace(/\s/g, "")).toBe(expectedCode);
    fireEvent.click(within(entries[0]).getByRole("button", { name: /原始密钥/ }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith("  Password!123  "));
    fireEvent.click(within(entries[1]).getByRole("button", { name: /原始密钥/ }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(token));
    fireEvent.click(code);
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(expectedCode));
    await waitFor(() => expect(rows.get("alice")?.payload.version).toBe(2));

    fireEvent.click(screen.getByRole("button", { name: "编辑 GitHub · otp-test@example.invalid" }));
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "删除第 2 条密码或密钥" }));
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await screen.findByLabelText("Renamed · otp-test@example.invalid · 2 原始密钥");
    await screen.findByText("已同步");
    view.unmount(); open();
    expect(await screen.findByRole("button", { name: "Renamed · otp-test@example.invalid" })).toHaveAttribute("aria-expanded", "false");
    await expandAccount("Renamed · otp-test@example.invalid");
    const restored = await screen.findByLabelText("Renamed · otp-test@example.invalid · 1 原始密钥");
    expect(restored).toHaveTextContent("Password!123");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(within(restored.closest("li")!).getAllByRole("group")).toHaveLength(2);
    expect(screen.getByLabelText("Renamed · otp-test@example.invalid · 1 备注")).toHaveTextContent("登录用途");
    expect(screen.getByLabelText("Renamed · otp-test@example.invalid · 2 备注")).toHaveTextContent("二步验证");
    expect(screen.queryByText(token)).not.toBeInTheDocument();
  });
  it("原有同账号记录自动合并，编辑一条时保留其他设备刚同步的另一条修改", async () => {
    const vault = new OtpVault("alice");
    await vault.load();
    await vault.saveEntries([{ ...parameters, id: "otp" }, { kind: "secret", issuer: parameters.issuer, account: parameters.account, secret: token, id: "api" }]);
    await vault.sync();
    open();
    await expandAccount("GitHub · otp-test@example.invalid");
    await screen.findByLabelText("GitHub · otp-test@example.invalid · 2 原始密钥");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "编辑 GitHub · otp-test@example.invalid" }));
    await vault.save({ kind: "secret", issuer: parameters.issuer, account: parameters.account, secret: "sk-Changed_elsewhere", }, "api");
    await vault.sync();
    fireEvent.click(screen.getByRole("button", { name: "同步密钥" }));
    await screen.findByText("sk-Changed_elsewhere");
    fireEvent.change(screen.getAllByLabelText("密码、密钥或 API Key")[0], { target: { value: "Password!456" } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await screen.findByText("Password!456");
    expect(screen.getByText("sk-Changed_elsewhere")).toBeInTheDocument();
    expect(screen.queryByText(token)).not.toBeInTheDocument();
  });
  it.each([false, true])("导入二维码保留密码和备注，支持新增行或填充空行（预留备注行：%s）", async reserved => {
    const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
    const bitmap = { width: 1, height: 1, close: vi.fn() };
    Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: vi.fn(async () => bitmap) });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(4) }) } as never);
    vi.mocked(jsQR).mockReturnValue({ data: `otpauth://totp/GitHub%3A${parameters.account}?secret=${parameters.secret}&issuer=GitHub&algorithm=SHA256&digits=8&period=60` } as never);
    try {
      open();
      fireEvent.click(await screen.findByRole("button", { name: "添加账号" }));
      fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: "Password!123" } });
      fireEvent.change(screen.getByLabelText("备注"), { target: { value: "原有用途" } });
      if (reserved) {
        fireEvent.click(screen.getByRole("button", { name: "添加密码或密钥" }));
        fireEvent.change(screen.getAllByLabelText("备注")[1], { target: { value: "扫码用途" } });
      }
      fireEvent.change(screen.getByLabelText("选择单个验证账号二维码"), { target: { files: [new File(["fixture"], "qr.png", { type: "image/png" })] } });
      await waitFor(() => expect(screen.getAllByLabelText("密码、密钥或 API Key")).toHaveLength(2));
      const inputs = screen.getAllByLabelText("密码、密钥或 API Key");
      expect(inputs[0]).toHaveValue("Password!123");
      expect(inputs[1]).toHaveValue(parameters.secret);
      expect(screen.getAllByLabelText("备注")[0]).toHaveValue("原有用途");
      expect(screen.getAllByLabelText("备注")[1]).toHaveValue(reserved ? "扫码用途" : "");
      fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
      await expandAccount("GitHub · otp-test@example.invalid");
      await screen.findByLabelText("GitHub · otp-test@example.invalid · 2 原始密钥");
      expect(screen.getByLabelText("GitHub · otp-test@example.invalid · 1 原始密钥")).toHaveTextContent("Password!123");
      expect(screen.getByLabelText("GitHub · otp-test@example.invalid · 1 备注")).toHaveTextContent("原有用途");
      if (reserved) expect(screen.getByLabelText("GitHub · otp-test@example.invalid · 2 备注")).toHaveTextContent("扫码用途");
      else expect(screen.queryByLabelText("GitHub · otp-test@example.invalid · 2 备注")).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText("GitHub · otp-test@example.invalid · 2 验证码").textContent?.replace(/\s/g, "")).toMatch(/^\d{8}$/));
      await waitFor(() => expect(rows.get("alice")?.payload).toMatchObject({ version: 2, items: expect.arrayContaining([expect.objectContaining({ kind: "totp", algorithm: "SHA256", digits: 8, period: 60 })]) }));
      expect(bitmap.close).toHaveBeenCalledOnce();
    } finally {
      if (originalBitmap) Object.defineProperty(globalThis, "createImageBitmap", originalBitmap);
      else Reflect.deleteProperty(globalThis, "createImageBitmap");
    }
  });
  it("恢复验证码参数选择，完整链接自动填写算法、八位验证码和周期", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:10+08:00"));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "添加账号" }));
    fireEvent.click(screen.getByText("验证码参数"));
    expect(screen.getByLabelText("算法")).toHaveValue("SHA1");
    expect(screen.getByLabelText("位数")).toHaveValue("6");
    expect(screen.getByLabelText("周期（秒）")).toHaveValue(30);
    const field = screen.getByLabelText("密码、密钥或 API Key");
    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "链接用途" } });
    fireEvent.change(field, { target: { value: `otpauth://totp/Example%3Auser?secret=${parameters.secret}&issuer=Example&algorithm=SHA512&digits=8&period=60` } });
    fireEvent.blur(field);
    expect(screen.getByLabelText("备注")).toHaveValue("链接用途");
    expect(field).toHaveValue(parameters.secret);
    expect(screen.getByLabelText("算法")).toHaveValue("SHA512");
    expect(screen.getByLabelText("位数")).toHaveValue("8");
    expect(screen.getByLabelText("周期（秒）")).toHaveValue(60);
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await expandAccount("Example · user");
    const expected = await generateTotp({ ...parameters, algorithm: "SHA512", digits: 8, period: 60 });
    await waitFor(() => expect(screen.getByLabelText("Example · user 验证码").textContent?.replace(/\s/g, "")).toBe(expected));
    expect(screen.getByLabelText("Example · user 备注")).toHaveTextContent("链接用途");
    await waitFor(() => expect(rows.get("alice")?.payload).toMatchObject({ version: 2, items: [expect.objectContaining({ algorithm: "SHA512", digits: 8, period: 60, note: "链接用途" })] }));
  });
  it("已有八位账号保留原参数，用户可自行修改算法、位数和周期", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:10+08:00"));
    const custom = { ...parameters, algorithm: "SHA256" as const, digits: 8 as const, period: 60 };
    const vault = new OtpVault("alice");
    await vault.load(); await vault.save(custom); await vault.sync();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "编辑 GitHub · otp-test@example.invalid" }));
    fireEvent.click(screen.getByText("验证码参数"));
    expect(screen.getByLabelText("算法")).toHaveValue("SHA256");
    expect(screen.getByLabelText("位数")).toHaveValue("8");
    expect(screen.getByLabelText("周期（秒）")).toHaveValue(60);
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: "Renamed" } });
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: parameters.secret.toLowerCase().replace(/(.{4})/g, "$1 ") } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await expandAccount("Renamed · otp-test@example.invalid");
    const expectedCustom = await generateTotp(custom);
    await waitFor(() => expect(screen.getByLabelText("Renamed · otp-test@example.invalid 验证码").textContent?.replace(/\s/g, "")).toBe(expectedCustom));
    await waitFor(() => expect(rows.get("alice")?.payload).toMatchObject({ version: 2, items: [expect.objectContaining({ algorithm: "SHA256", digits: 8, period: 60 })] }));
    fireEvent.click(screen.getByRole("button", { name: "编辑 Renamed · otp-test@example.invalid" }));
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: secret } });
    fireEvent.click(screen.getByText("验证码参数"));
    fireEvent.change(screen.getByLabelText("算法"), { target: { value: "SHA512" } });
    fireEvent.change(screen.getByLabelText("位数"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText("周期（秒）"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    const expectedManual = await generateTotp({ ...parameters, secret, algorithm: "SHA512", digits: 6, period: 45 });
    await waitFor(() => expect(screen.getByLabelText("Renamed · otp-test@example.invalid 验证码").textContent?.replace(/\s/g, "")).toBe(expectedManual));
    await waitFor(() => expect(rows.get("alice")?.payload).toMatchObject({ version: 2, items: [expect.objectContaining({ algorithm: "SHA512", digits: 6, period: 45 })] }));
  });
  it("裸密钥可手动设置八位，同一账号每条密钥独立保存参数", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:10+08:00"));
    const view = open();
    fireEvent.click(await screen.findByRole("button", { name: "添加账号" }));
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: "手动测试" } });
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: secret } });
    fireEvent.click(screen.getByText("验证码参数"));
    fireEvent.change(screen.getByLabelText("算法"), { target: { value: "SHA256" } });
    fireEvent.change(screen.getByLabelText("位数"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "添加密码或密钥" }));
    fireEvent.change(screen.getAllByLabelText("密码、密钥或 API Key")[1], { target: { value: parameters.secret } });
    fireEvent.click(screen.getAllByText("验证码参数")[1]);
    expect(screen.getAllByLabelText("位数")[1]).toHaveValue("6");
    expect(screen.getAllByLabelText("算法")[1]).toHaveValue("SHA1");
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await expandAccount("手动测试");
    const expectedEight = await generateTotp({ ...parameters, secret, algorithm: "SHA256", digits: 8 });
    const expectedSix = await generateTotp(parameters);
    await waitFor(() => expect(screen.getByLabelText("手动测试 · 1 验证码").textContent?.replace(/\s/g, "")).toBe(expectedEight));
    await waitFor(() => expect(screen.getByLabelText("手动测试 · 2 验证码").textContent?.replace(/\s/g, "")).toBe(expectedSix));
    await screen.findByText("已同步");
    view.unmount(); open();
    fireEvent.click(await screen.findByRole("button", { name: "编辑 手动测试" }));
    expect(screen.getAllByLabelText("位数").map(field => (field as HTMLSelectElement).value)).toEqual(["8", "6"]);
    expect(screen.getAllByLabelText("算法").map(field => (field as HTMLSelectElement).value)).toEqual(["SHA256", "SHA1"]);
  });
  it("同一输入框支持 otpauth 链接，编辑可在普通令牌与 2FA 之间自动转换", async () => {
    open();
    await addKey("Link", "otpauth://totp/Link?secret=JBSWY3DPEHPK3PXP");
    await expandAccount("Link · Link");
    expect(await screen.findByRole("button", { name: "复制 Link · Link 验证码" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑 Link · Link" }));
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: token } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await waitFor(() => expect(screen.getByLabelText("Link · Link 原始密钥")).toHaveTextContent(token));
    expect(screen.queryByRole("button", { name: "复制 Link · Link 验证码" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑 Link · Link" }));
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    expect(await screen.findByLabelText("Renamed · Link 原始密钥")).toHaveTextContent(token);
    fireEvent.click(screen.getByRole("button", { name: "编辑 Renamed · Link" }));
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: parameters.secret } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    expect(await screen.findByRole("button", { name: "复制 Renamed · Link 验证码" })).toBeInTheDocument();
  });
  it("已有加密数据只迁移一次，错误密码不更改数据，再打开直接查看", async () => {
    rows.set("alice", await legacyOtpRecord());
    const view = open();
    const field = await screen.findByLabelText("原解锁密码");
    expect(document.body.innerHTML).not.toContain(parameters.secret);
    expect(rows.get("alice")!.payload.version).toBe(1);
    fireEvent.change(field, { target: { value: "wrong password" } });
    fireEvent.click(screen.getByRole("button", { name: "迁移并打开" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("原解锁密码不正确");
    expect(otpCloudTransport.write).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "迁移并打开" }));
    await codeButton();
    await waitFor(() => expect(rows.get("alice")!.payload.version).toBe(2));
    view.unmount(); open(); await codeButton();
    expect(screen.queryByLabelText("原解锁密码")).not.toBeInTheDocument();
  });
  it("忘记密码时先导出旧加密备份，保留副本后重新开始，不声称恢复了旧密钥", async () => {
    rows.set("alice", await legacyOtpRecord());
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const view = open();
    fireEvent.click(await screen.findByRole("button", { name: "保留旧备份并重新开始" }));
    expect(await screen.findByRole("button", { name: "添加账号" })).toBeInTheDocument();
    const backup = JSON.parse(vi.mocked(exportText).mock.calls[0][0]);
    expect(backup.version).toBe(1);
    expect(JSON.stringify(backup)).not.toContain(parameters.secret);
    expect(Object.keys(localStorage).some(key => key.includes(":recovery:"))).toBe(true);
    await waitFor(() => expect(rows.get("alice")!.payload.version).toBe(2));
    expect(screen.queryByText(parameters.account)).not.toBeInTheDocument();
    view.unmount(); open();
    expect(await screen.findByRole("button", { name: "添加账号" })).toBeInTheDocument();
    expect(screen.queryByLabelText("原解锁密码")).not.toBeInTheDocument();
  });
  it("取消或导出备份失败时保留旧数据，不重新开始", async () => {
    rows.set("alice", await legacyOtpRecord());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    open();
    const reset = await screen.findByRole("button", { name: "保留旧备份并重新开始" });
    fireEvent.click(reset);
    expect(exportText).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    vi.mocked(exportText).mockResolvedValueOnce({ saved: false });
    fireEvent.click(reset);
    await waitFor(() => expect(exportText).toHaveBeenCalledOnce());
    expect(await screen.findByLabelText("原解锁密码")).toBeInTheDocument();
    expect(rows.get("alice")!.payload.version).toBe(1);
    expect(otpCloudTransport.write).not.toHaveBeenCalled();
    vi.mocked(exportText).mockRejectedValueOnce(new Error("导出失败"));
    fireEvent.click(reset);
    expect(await screen.findByRole("alert")).toHaveTextContent("导出失败");
    expect(rows.get("alice")!.payload.version).toBe(1);
  });
  it("切到后台或闲置五分钟后无需解锁，保留正在输入的令牌", async () => {
    await seed();
    vi.useFakeTimers({ toFake: ["Date"] });
    open(); await codeButton();
    fireEvent.click(screen.getByRole("button", { name: "添加账号" }));
    const field = screen.getByLabelText("密码、密钥或 API Key");
    fireEvent.change(field, { target: { value: token } });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    await codeButton();
    expect(field).toHaveValue(token);
    expect(screen.queryByLabelText("原解锁密码")).not.toBeInTheDocument();
  });
  it("切换账号后清除旧账号密钥，旧界面还未刷新时也拒绝复制", async () => {
    await seed();
    const view = open(); await codeButton();
    const copy = screen.getByRole("button", { name: "复制 GitHub · otp-test@example.invalid 原始密钥" });
    setCurrentUserId("bob");
    fireEvent.click(copy);
    expect(clipboard).not.toHaveBeenCalled();
    view.rerender(<OtpDialog key="bob" ownerId="bob" onClose={vi.fn()} onSignIn={vi.fn()} />);
    await screen.findByRole("button", { name: "添加账号" });
    expect(document.body.innerHTML).not.toContain(parameters.secret);
    expect(document.body.textContent).not.toContain(parameters.account);
    expect(screen.queryByRole("button", { name: /复制 GitHub/ })).not.toBeInTheDocument();
  });
  it("账号切换时旧账号的异步迁移不能在新账号界面复现", async () => {
    rows.set("alice", await legacyOtpRecord());
    const view = open();
    fireEvent.change(await screen.findByLabelText("原解锁密码"), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "迁移并打开" }));
    setCurrentUserId("bob");
    view.rerender(<OtpDialog key="bob" ownerId="bob" onClose={vi.fn()} onSignIn={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "添加账号" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(parameters.account);
    expect(rows.get("alice")!.payload.version).toBe(1);
  });
  it("新备份无需密码导入，旧加密备份仍可输入原密码导入", async () => {
    await seed();
    const vault = new OtpVault("alice");
    await vault.load();
    const backup = vault.exportBackup();
    open(); await codeButton();
    await selectBackup(backup);
    expect(screen.queryByLabelText("备份原解锁密码")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "合并导入" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "合并导入" })).not.toBeInTheDocument());
    const legacy = await legacyOtpRecord("alice", 1, { ...parameters, issuer: "旧备份" });
    await selectBackup(JSON.stringify({ format: "semester-schedule-otp-backup", version: 1, ownerId: "alice", payload: legacy.payload }));
    fireEvent.change(screen.getByLabelText("备份原解锁密码"), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "合并导入" }));
    await expandAccount("旧备份 · otp-test@example.invalid");
    expect(await screen.findByLabelText("旧备份 · otp-test@example.invalid 原始密钥")).toHaveTextContent(parameters.secret);
  });
  it("云端不可用且没有缓存时阻止新建覆盖，重试后直接使用", async () => {
    vi.mocked(otpCloudTransport.read).mockRejectedValue(new Error("数据库更新尚未部署"));
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("数据库更新尚未部署");
    expect(screen.queryByRole("button", { name: "添加账号" })).not.toBeInTheDocument();
    vi.mocked(otpCloudTransport.read).mockResolvedValue(null);
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByRole("button", { name: "添加账号" })).toBeInTheDocument();
  });
  it("二维码选择器返回时无需重新解锁，直接读取图片", async () => {
    const decode = vi.fn(async () => { throw new Error("模拟二维码读取"); });
    const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
    Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: decode });
    try {
      await seed(); open(); await codeButton();
      fireEvent.click(screen.getByRole("button", { name: "添加账号" }));
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
      visibility.mockReturnValue("visible");
      fireEvent.change(screen.getByLabelText("选择单个验证账号二维码"), { target: { files: [new File(["fixture"], "qr.png", { type: "image/png" })] } });
      await waitFor(() => expect(decode).toHaveBeenCalledOnce());
      expect(await screen.findByRole("alert")).toHaveTextContent("模拟二维码读取");
      expect(screen.queryByLabelText("原解锁密码")).not.toBeInTheDocument();
    } finally {
      if (originalBitmap) Object.defineProperty(globalThis, "createImageBitmap", originalBitmap);
      else Reflect.deleteProperty(globalThis, "createImageBitmap");
    }
  });
  it("账号默认折叠，点击单个账号独立展开和收起，编辑和删除按钮不误触折叠", async () => {
    const vault = new OtpVault("alice");
    await vault.load();
    await vault.saveEntries([
      { ...parameters, note: "二步验证", id: "gh-1" },
      { kind: "secret", issuer: "API", account: "dev@example.invalid", secret: token, note: "开发令牌", id: "api-1" }
    ]);
    await vault.sync();
    open();
    const githubToggle = await screen.findByRole("button", { name: "GitHub · otp-test@example.invalid" });
    const apiToggle = screen.getByRole("button", { name: "API · dev@example.invalid" });
    expect(githubToggle).toHaveAttribute("aria-expanded", "false");
    expect(apiToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("GitHub · otp-test@example.invalid 原始密钥")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("GitHub · otp-test@example.invalid 验证码")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("API · dev@example.invalid 原始密钥")).not.toBeInTheDocument();

    fireEvent.click(githubToggle);
    expect(githubToggle).toHaveAttribute("aria-expanded", "true");
    expect(apiToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("GitHub · otp-test@example.invalid 原始密钥")).toHaveTextContent(parameters.secret);
    expect(screen.getByLabelText("GitHub · otp-test@example.invalid 备注")).toHaveTextContent("二步验证");
    expect(screen.queryByLabelText("API · dev@example.invalid 原始密钥")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "编辑 GitHub · otp-test@example.invalid" }));
    expect(githubToggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "删除 API · dev@example.invalid" }));
    expect(apiToggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(apiToggle);
    expect(githubToggle).toHaveAttribute("aria-expanded", "true");
    expect(apiToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("API · dev@example.invalid 原始密钥")).toHaveTextContent(token);

    fireEvent.click(githubToggle);
    expect(githubToggle).toHaveAttribute("aria-expanded", "false");
    expect(apiToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByLabelText("GitHub · otp-test@example.invalid 原始密钥")).not.toBeInTheDocument();
    expect(screen.getByLabelText("API · dev@example.invalid 原始密钥")).toHaveTextContent(token);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "删除 API · dev@example.invalid" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "API · dev@example.invalid" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "添加账号" }));
    fireEvent.change(screen.getByLabelText("服务名称"), { target: { value: "API" } });
    fireEvent.change(screen.getByLabelText("账号", { selector: "input" }), { target: { value: "dev@example.invalid" } });
    fireEvent.change(screen.getByLabelText("密码、密钥或 API Key"), { target: { value: token } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    expect(await screen.findByRole("button", { name: "API · dev@example.invalid" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("API · dev@example.invalid 原始密钥")).not.toBeInTheDocument();
  });
});
