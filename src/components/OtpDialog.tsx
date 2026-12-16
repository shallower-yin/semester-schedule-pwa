import { ChevronRight, Copy, Download, ImagePlus, KeyRound, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { exportText } from "../lib/fileExport";
import { getCurrentUserId } from "../lib/identity";
import { detectOtpEntry, OtpVault, type OtpAccount, type OtpEntryDraft } from "../lib/otpVault";
import { showToast } from "../lib/toast";
import { generateTotp, parseOtpUri, type OtpParameters } from "../lib/totp";
import { Modal } from "./Modal";

interface OtpDialogProps { ownerId: string; onClose: () => void; onSignIn: () => void }
interface OtpAccountGroup { issuer: string; account: string; entries: OtpAccount[] }
const reason = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";
const accountKey = (account: Pick<OtpAccountGroup, "issuer" | "account">) => JSON.stringify([account.issuer, account.account]);

export function OtpDialog({ ownerId, onClose, onSignIn }: OtpDialogProps) {
  const vault = useMemo(() => new OtpVault(ownerId), [ownerId]);
  const epoch = useRef(0);
  const syncOperation = useRef<symbol | null>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  const qrInput = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [exists, setExists] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [pending, setPending] = useState(false);
  const [accounts, setAccounts] = useState<OtpAccount[]>([]);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<OtpAccountGroup | null | undefined>();
  const [backup, setBackup] = useState("");
  const [backupPassword, setBackupPassword] = useState("");
  const [now, setNow] = useState(Date.now());
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [qrFile, setQrFile] = useState<File | null>(null);
  const [qrParameters, setQrParameters] = useState<OtpParameters | null>(null);
  const [expandedAccounts, setExpandedAccounts] = useState<Set<string>>(() => new Set());

  const refresh = useCallback(() => {
    setExists(vault.exists);
    setUnlocked(vault.unlocked);
    setPending(vault.pending);
    setAccounts(vault.accounts);
  }, [vault]);
  const load = useCallback(async () => {
    if (ownerId === "local") { setLoading(false); return; }
    const current = ++epoch.current;
    setLoading(true); setError(""); setReady(false);
    try {
      const result = await vault.load();
      if (current !== epoch.current) return;
      refresh(); setReady(true);
      setNotice(result.offline ? "暂时无法同步，正在使用本机已保存的数据。" : "");
    } catch (error) { if (current === epoch.current) setError(reason(error)); }
    finally { if (current === epoch.current) setLoading(false); }
  }, [ownerId, refresh, vault]);
  useEffect(() => {
    void load();
    return () => { epoch.current += 1; vault.lock(); };
  }, [load, vault]);
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState === "hidden") { setPassword(""); setBackupPassword(""); }
      else setNow(Date.now());
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);

  const sync = useCallback(async () => {
    if (!vault.unlocked || syncOperation.current) return;
    const operation = Symbol();
    const current = epoch.current;
    syncOperation.current = operation;
    setSyncing(true);
    try {
      const result = await vault.sync();
      if (current !== epoch.current) return;
      refresh(); setSyncError("");
      setNotice(result.conflicts ? "发现并发修改，已保留不同版本；请检查标记为“同步副本”的账号。" : "");
    } catch (error) { if (current === epoch.current) { refresh(); setSyncError(reason(error)); } }
    finally {
      if (syncOperation.current === operation) syncOperation.current = null;
      if (current === epoch.current) setSyncing(false);
    }
  }, [refresh, vault]);
  useEffect(() => {
    if (!unlocked) return;
    void sync();
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    const syncTimer = window.setInterval(() => void sync(), 60_000);
    window.addEventListener("online", sync);
    return () => {
      window.clearInterval(timer); window.clearInterval(syncTimer);
      window.removeEventListener("online", sync);
    };
  }, [sync, unlocked]);

  const periodKey = accounts.filter(account => account.kind !== "secret").map(account => `${account.id}:${Math.floor(now / 1000 / account.period)}`).join("|");
  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    const current = epoch.current;
    Promise.all(accounts.filter(account => account.kind !== "secret").map(async account => [account.id, await generateTotp(account)] as const)).then(values => {
      if (active && current === epoch.current) setCodes(Object.fromEntries(values));
    }).catch(error => { if (active && current === epoch.current) { setCodes({}); setError(reason(error)); } });
    return () => { active = false; };
  }, [accounts, periodKey, unlocked]);

  // Keep the file input mounted while the native picker backgrounds the app.
  useEffect(() => {
    if (!qrFile || !unlocked) return;
    let active = true;
    const current = epoch.current;
    setBusy(true); setError("");
    readOtpQrImage(qrFile).then(parameters => {
      if (!active || current !== epoch.current) return;
      setQrParameters(parameters); setDraft(previous => previous ?? null);
    }).catch(error => { if (active && current === epoch.current) setError(reason(error)); })
      .finally(() => { if (active && current === epoch.current) { setQrFile(null); setBusy(false); } });
    return () => { active = false; };
  }, [qrFile, unlocked]);

  async function perform(operation: () => Promise<void>, syncAfter = false) {
    const current = epoch.current;
    setBusy(true); setError(""); setNotice("");
    try {
      await operation();
      if (current !== epoch.current) return;
      refresh(); setPassword("");
      if (syncAfter) void sync();
    } catch (error) { if (current === epoch.current) { refresh(); setError(reason(error)); } }
    finally { if (current === epoch.current) setBusy(false); }
  }
  function migrate(event: FormEvent) {
    event.preventDefault();
    void perform(() => vault.migrate(password), true);
  }
  async function startOver() {
    if (!window.confirm("旧密钥没有原密码就无法读取。将导出并保留旧加密备份，再建立空的密钥列表。旧 2FA 需到对应网站重新绑定，确定继续？")) return;
    await perform(async () => {
      const current = epoch.current;
      const result = await exportText(vault.exportBackup(), `身份验证器-旧加密备份-${new Date().toISOString().slice(0, 10)}.json`, "application/json;charset=utf-8");
      if (!result.saved || current !== epoch.current || getCurrentUserId() !== ownerId) return;
      await vault.startOver();
    }, true);
  }
  async function saveAccount(entries: OtpEntryDraft[]) {
    const current = epoch.current;
    setError("");
    const retained = new Set(entries.map(entry => entry.id));
    const original = new Map(draft?.entries.map(entry => [entry.id, entry]));
    const changed = entries.filter(entry => {
      const before = entry.id ? original.get(entry.id) : undefined;
      return !before || JSON.stringify({ ...before, ...entry, note: entry.note?.trim() || undefined }) !== JSON.stringify(before);
    });
    const previousKey = draft ? accountKey(draft) : "";
    const nextKey = entries.length ? accountKey(entries[0]) : "";
    await vault.saveEntries(changed, draft?.entries.filter(entry => !retained.has(entry.id)).map(entry => entry.id));
    if (current === epoch.current) {
      if (previousKey && nextKey && previousKey !== nextKey) {
        setExpandedAccounts(previous => {
          if (!previous.has(previousKey)) return previous;
          const next = new Set(previous);
          next.delete(previousKey);
          next.add(nextKey);
          return next;
        });
      }
      refresh(); setDraft(undefined); setQrParameters(null); void sync();
    }
  }
  async function copy(account: OtpAccount, kind: "code" | "secret" = "code") {
    const current = epoch.current;
    try {
      if (!vault.unlocked || getCurrentUserId() !== ownerId) return;
      const currentAccount = vault.accounts.find(item => item.id === account.id);
      if (!currentAccount) return;
      const value = kind === "secret" ? currentAccount.secret : currentAccount.kind !== "secret" ? await generateTotp(currentAccount) : "";
      if (!value) return;
      if (!vault.unlocked || current !== epoch.current || getCurrentUserId() !== ownerId) return;
      if (!navigator.clipboard?.writeText) throw new Error("当前环境无法自动复制，请手动选择并复制内容。");
      await navigator.clipboard.writeText(value);
      if (current === epoch.current) showToast(kind === "secret" ? "已复制。" : "验证码已复制。", "success");
    } catch (error) { if (current === epoch.current) setError(reason(error)); }
  }
  function remove(account: OtpAccountGroup) {
    const warning = account.entries.some(entry => entry.kind !== "secret") ? "请确认还保留其他验证方式。" : "";
    if (!window.confirm(`删除“${account.issuer || account.account}”及其全部密码和密钥？同步后其他设备也会删除。${warning}`)) return;
    const key = accountKey(account);
    void perform(async () => {
      await vault.remove(account.entries.map(entry => entry.id));
      setExpandedAccounts(previous => {
        if (!previous.has(key)) return previous;
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }, true);
  }
  function toggleAccount(key: string) {
    setExpandedAccounts(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  async function exportBackup() {
    try {
      const result = await exportText(vault.exportBackup(), `身份验证器-${new Date().toISOString().slice(0, 10)}.json`, "application/json;charset=utf-8");
      if (result.saved) showToast(unlocked ? "备份已导出。" : "旧加密备份已导出。", "success");
    } catch (error) { setError(reason(error)); }
  }
  async function readBackup(file?: File) {
    if (!file) return;
    try {
      if (file.size > 1_100_000) throw new Error("备份不能超过 1 MB。");
      const current = epoch.current;
      const content = await file.text();
      let parsed: { version?: number } | null;
      try { parsed = JSON.parse(content); } catch { throw new Error("备份文件不是有效的 JSON。"); }
      if (!parsed || ![1, 2].includes(parsed.version ?? 0)) throw new Error("备份文件格式无效。");
      if (current === epoch.current) { setBackup(content); setBackupPassword(""); setError(""); }
    } catch (error) { setError(reason(error)); }
  }
  function importBackup(event: FormEvent) {
    event.preventDefault();
    void perform(async () => {
      const current = epoch.current;
      const count = await vault.importBackup(backup, backupPassword);
      if (current === epoch.current) { setBackup(""); setBackupPassword(""); showToast(`已导入 ${count} 条密钥。`, "success"); }
    }, true);
  }
  function useCloudCopy() {
    if (!window.confirm("重新获取云端数据会替换本机尚未同步的修改。请先导出备份，确定继续？")) return;
    setDraft(undefined); setQrParameters(null); setQrFile(null);
    void perform(() => vault.useCloudCopy());
  }

  const groups = useMemo(() => {
    const grouped = new Map<string, OtpAccountGroup>();
    for (const entry of accounts) {
      const key = JSON.stringify([entry.issuer, entry.account]);
      const group = grouped.get(key);
      if (group) group.entries.push(entry);
      else grouped.set(key, { issuer: entry.issuer, account: entry.account, entries: [entry] });
    }
    return [...grouped.values()];
  }, [accounts]);
  const visible = groups.filter(account => `${account.issuer} ${account.account} ${account.entries.map(entry => entry.note ?? "").join(" ")}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <Modal title="身份验证器" onClose={onClose} wide className="otp-dialog">
    <input ref={qrInput} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="选择单个验证账号二维码" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = "";
      if (file) setQrFile(file);
    }} />
    {ownerId === "local" ? <div className="form-stack"><p>登录后可在手机和电脑间同步密钥。</p><button className="button primary" onClick={onSignIn}>登录</button></div>
      : loading ? <p role="status">正在读取身份验证器…</p>
      : !ready ? <div className="form-stack"><p role="alert">{error}</p><button className="button secondary" onClick={() => void load()}>重新读取</button></div>
      : <div className="otp-content">
        {!unlocked ? <form className="form-stack otp-unlock" onSubmit={migrate}>
          <h3>迁移原有密钥</h3>
          <p className="otp-hint">旧数据需输入一次原密码，迁移后直接查看。原密码至少 12 个字符。</p>
          <label>原解锁密码<input type="password" name="otp-vault-password" autoComplete="current-password" required maxLength={1024} value={password} onChange={event => setPassword(event.target.value)} /></label>
          <button className="button primary" disabled={busy}>{busy ? "正在迁移…" : "迁移并打开"}</button>
          <button className="button secondary" type="button" disabled={busy} onClick={() => void startOver()}>保留旧备份并重新开始</button>
          <p className="otp-hint">忘记密码时，旧密钥无法读取；重新开始后需到对应网站重新绑定 2FA。</p>
        </form> : <>
          <div className="otp-toolbar">
            <input type="search" aria-label="搜索账号" placeholder="搜索服务或账号" value={query} onChange={event => setQuery(event.target.value)} />
            <button className="button primary compact" disabled={busy || draft !== undefined} onClick={() => setDraft(null)}><Plus size={16} />添加账号</button>
            <span className="otp-sync" role="status">{syncing ? "正在同步…" : pending ? "待同步" : "已同步"}</span>
            <button className="icon-button" disabled={busy || syncing} onClick={() => void sync()} aria-label="同步密钥" title="同步密钥"><RefreshCw size={18} className={syncing ? "spinning" : ""} /></button>
          </div>
          {draft !== undefined && <OtpAccountForm key={draft?.entries[0].id ?? "new"} account={draft} initial={qrParameters} disabled={busy} onSave={saveAccount} onChooseQr={() => qrInput.current?.click()} onCancel={() => { setDraft(undefined); setQrParameters(null); setQrFile(null); setBusy(false); }} />}
          {visible.length ? <ul className="otp-list" aria-label="账号">{visible.map(account => {
            const key = accountKey(account);
            const expanded = expandedAccounts.has(key);
            const panelId = `otp-account-entries-${account.entries[0].id}`;
            const label = [account.issuer, account.account].filter(Boolean).join(" · ");
            return <li key={account.entries[0].id}>
              <div className="otp-account-header">
                <button type="button" className="otp-account-name otp-account-toggle" aria-expanded={expanded} aria-controls={panelId} aria-label={label} onClick={() => toggleAccount(key)}>
                  <ChevronRight size={16} className={`otp-account-chevron${expanded ? " expanded" : ""}`} aria-hidden="true" />
                  <strong title={account.issuer || account.account}>{account.issuer || account.account}</strong>
                  {account.issuer && account.account && <span title={account.account}>{account.account}</span>}
                </button>
                <div className="otp-account-actions"><button className="icon-button" disabled={busy || draft !== undefined} onClick={() => { setQrParameters(null); setDraft(account); }} aria-label={`编辑 ${label}`} title="编辑账号"><Pencil size={16} /></button><button className="icon-button danger" disabled={busy || draft !== undefined} onClick={() => remove(account)} aria-label={`删除 ${label}`} title="删除账号"><Trash2 size={16} /></button></div>
              </div>
              {expanded && <div id={panelId} className="otp-account-entries">
                {account.entries.map((entry, index) => {
                  const entryLabel = account.entries.length > 1 ? `${label} · ${index + 1}` : label;
                  const code = codes[entry.id];
                  const remaining = entry.kind !== "secret" ? entry.period - Math.floor(now / 1000) % entry.period : null;
                  return <div className="otp-secret" key={entry.id} role="group" aria-label={`${entryLabel} 密码或密钥`}>
                    <div className="otp-secret-main">
                      {entry.note && <span className="otp-secret-note" title={entry.note} aria-label={`${entryLabel} 备注`}>{entry.note}</span>}
                      <div className="otp-secret-value"><code aria-label={`${entryLabel} 原始密钥`}>{entry.secret}</code></div>
                    </div>
                    <button type="button" className="icon-button" onClick={() => void copy(entry, "secret")} aria-label={`复制 ${entryLabel} 原始密钥`} title="复制密码或密钥"><Copy size={16} /></button>
                    {entry.kind !== "secret" && <div className="otp-code-group">
                      <button type="button" className="otp-code" disabled={!code} onClick={() => void copy(entry)} aria-label={`复制 ${entryLabel} 验证码`} title="复制验证码">
                        <output aria-live="off" aria-label={`${entryLabel} 验证码`}>{code ? `${code.slice(0, code.length / 2)} ${code.slice(code.length / 2)}` : "••• •••"}</output>
                      </button>
                      <span className="otp-lifetime" aria-label={`${entryLabel} 剩余有效期`}>{remaining} 秒</span>
                    </div>}
                  </div>;
                })}
              </div>}
            </li>;
          })}</ul> : <p className="otp-empty">{query ? "没有匹配的账号。" : "还没有保存的账号。"}</p>}
          {accounts.some(account => account.kind !== "secret") && <p className="otp-hint">验证码无效时，请检查设备的日期和时间是否自动同步。</p>}
        </>}
        {(error || syncError) && <p className="auth-message error" role="alert">{error || syncError}</p>}
        {notice && <p className="otp-hint" role="status">{notice}</p>}
        <details className="otp-backup"><summary>备份与恢复</summary>
          <p className="otp-hint">{unlocked ? "备份包含密钥，请妥善保管，仅可导入当前账号；不包含在日程备份中。" : "旧加密备份需要原解锁密码，仅可导入当前账号。"}</p>
          <div className="inline-actions"><button className="button secondary compact" disabled={!exists || busy} onClick={() => void exportBackup()}><Download size={16} />{unlocked ? "导出备份" : "导出旧加密备份"}</button><button className="button secondary compact" disabled={busy || !unlocked} onClick={() => backupInput.current?.click()}><Upload size={16} />导入备份</button>{exists && <button className="button secondary compact" disabled={busy || syncing} onClick={useCloudCopy}>重新获取云端</button>}</div>
          <input ref={backupInput} type="file" accept="application/json,.json" hidden aria-label="选择身份验证器备份" onChange={event => { void readBackup(event.target.files?.[0]); event.target.value = ""; }} />
          {backup && <form className="form-stack otp-import" onSubmit={importBackup}>{JSON.parse(backup).version === 1 && <label>备份原解锁密码<input type="password" autoComplete="off" required value={backupPassword} maxLength={1024} onChange={event => setBackupPassword(event.target.value)} /></label>}<div className="form-actions"><button className="button secondary" type="button" onClick={() => { setBackup(""); setBackupPassword(""); }}>取消导入</button><button className="button primary" disabled={busy}>合并导入</button></div></form>}
        </details>
      </div>}
  </Modal>;
}

function newSecretDraft(entry?: OtpParameters | OtpAccount) {
  const totp = entry && "algorithm" in entry ? entry : null;
  const original = entry && "id" in entry ? entry : undefined;
  return { key: original?.id ?? crypto.randomUUID(), id: original?.id, original, note: entry && "note" in entry ? entry.note ?? "" : "", secret: entry?.secret ?? "", algorithm: totp?.algorithm ?? "SHA1", digits: totp?.digits ?? 6, period: totp?.period ?? 30 };
}

function OtpAccountForm({ account, initial, disabled, onSave, onCancel, onChooseQr }: { account: OtpAccountGroup | null; initial: OtpParameters | null; disabled: boolean; onSave: (value: OtpEntryDraft[]) => Promise<void>; onCancel: () => void; onChooseQr: () => void }) {
  const [issuer, setIssuer] = useState(account?.issuer ?? "");
  const [name, setName] = useState(account?.account ?? "");
  const [entries, setEntries] = useState(() => account?.entries.map(newSecretDraft) ?? [newSecretDraft()]);
  const appliedQr = useRef<OtpParameters | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!initial || appliedQr.current === initial) return;
    appliedQr.current = initial;
    setIssuer(previous => previous || initial.issuer); setName(previous => previous || initial.account);
    setEntries(previous => {
      const empty = previous.findIndex(entry => !entry.secret && !entry.id);
      const added = newSecretDraft(initial);
      return empty < 0 ? [...previous, added] : previous.map((entry, index) => index === empty ? { ...added, key: entry.key, note: entry.note } : entry);
    });
  }, [initial]);
  function updateEntry(key: string, changes: Partial<ReturnType<typeof newSecretDraft>>) {
    setEntries(previous => previous.map(entry => entry.key === key ? { ...entry, ...changes } : entry));
  }
  function readEntryLink(key: string, secret: string) {
    if (!/^otpauth:/i.test(secret.trim())) return;
    try {
      const parameters = parseOtpUri(secret);
      setIssuer(previous => previous || parameters.issuer); setName(previous => previous || parameters.account);
      updateEntry(key, { secret: parameters.secret, algorithm: parameters.algorithm, digits: parameters.digits, period: parameters.period });
    } catch { /* Keep invalid links intact so submit can display the parsing error. */ }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const link = entries.find(entry => /^otpauth(?:-migration)?:/i.test(entry.secret.trim()));
      const uri = link ? parseOtpUri(link.secret) : null;
      const service = issuer.trim() || uri?.issuer || "", login = name.trim() || uri?.account || "";
      const parameters: OtpEntryDraft[] = entries.map(entry => ({
        ...(entry.original?.kind === "secret" && entry.secret === entry.original.secret
          ? { kind: "secret" as const, issuer: service, account: login, secret: entry.secret, note: entry.note.trim() || undefined }
          : detectOtpEntry({ issuer: service, account: login, secret: entry.secret, algorithm: entry.algorithm, digits: entry.digits, period: entry.period, note: entry.note.trim() || undefined })),
        id: entry.id
      }));
      await onSave(parameters);
    } catch (error) { setError(reason(error)); }
    finally { setBusy(false); }
  }
  return <form className="form-stack otp-account-form" onSubmit={submit}>
    <div className="section-heading"><h3>{account ? "编辑账号" : "添加账号"}</h3><button className="button secondary compact" type="button" disabled={busy || disabled} onClick={onChooseQr}><ImagePlus size={16} />导入二维码</button></div>
    <div className="form-grid"><label>服务名称<input maxLength={80} value={issuer} onChange={event => setIssuer(event.target.value)} placeholder="例如 GitHub" /></label><label>账号<input maxLength={160} value={name} onChange={event => setName(event.target.value)} placeholder="邮箱或账号名称" /></label></div>
    {entries.map((entry, index) => <div key={entry.key} className="otp-entry-editor">
      <div className="otp-entry-input">
        <label className="otp-entry-note">备注<input type="text" autoComplete="off" maxLength={80} placeholder="可选，如登录密码" value={entry.note} onChange={event => updateEntry(entry.key, { note: event.target.value })} /></label>
        <label className="otp-entry-secret">密码、密钥或 API Key<input type="password" autoComplete="off" spellCheck={false} maxLength={16384} required placeholder="密码、密钥、API Key 或 otpauth 链接" value={entry.secret} onChange={event => updateEntry(entry.key, { secret: event.target.value })} onBlur={event => readEntryLink(entry.key, event.target.value)} /></label>
        <button className="icon-button danger" type="button" disabled={busy || disabled || entries.length === 1} aria-label={`删除第 ${index + 1} 条密码或密钥`} title="删除此条" onClick={() => setEntries(previous => previous.filter(item => item.key !== entry.key))}><Trash2 size={16} /></button>
      </div>
      <details><summary>验证码参数</summary><div className="otp-parameters"><label>算法<select value={entry.algorithm} onChange={event => updateEntry(entry.key, { algorithm: event.target.value as OtpParameters["algorithm"] })}><option value="SHA1">SHA-1</option><option value="SHA256">SHA-256</option><option value="SHA512">SHA-512</option></select></label><label>位数<select value={entry.digits} onChange={event => updateEntry(entry.key, { digits: Number(event.target.value) as 6 | 8 })}><option value={6}>6 位</option><option value={8}>8 位</option></select></label><label>周期（秒）<input type="number" min={1} max={3600} required value={entry.period} onChange={event => updateEntry(entry.key, { period: Number(event.target.value) })} /></label></div></details>
    </div>)}
    <button className="button secondary compact otp-add-entry" type="button" disabled={busy || disabled} onClick={() => setEntries(previous => [...previous, newSecretDraft()])}><Plus size={16} />添加密码或密钥</button>
    {error && <p className="auth-message error" role="alert">{error}</p>}
    <div className="form-actions"><button className="button secondary" type="button" disabled={busy} onClick={onCancel}>取消</button><button className="button primary" disabled={busy || disabled}><KeyRound size={16} />{busy ? "正在保存…" : "保存账号"}</button></div>
  </form>;
}

async function readOtpQrImage(file: File): Promise<OtpParameters> {
  if (file.size > 8 * 1024 * 1024) throw new Error("二维码图片不能超过 8 MB。");
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("当前环境无法读取图片，请手动输入密钥。");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const { default: jsQR } = await import("jsqr");
    const result = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
    if (!result) throw new Error("未识别到二维码，请使用清晰的单个账号二维码。");
    return parseOtpUri(result.data);
  } finally { bitmap.close(); }
}
