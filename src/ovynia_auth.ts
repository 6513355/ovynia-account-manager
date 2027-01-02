// Ovynia 统一账号：桌面端顶栏登录 = Ovynia 网站账号，全软件共用。
// 契约（base 默认 https://ovynia.com）：
// POST /api/desktop/auth/login {email,password} -> {token,user:{id,email,name},credits}
// POST /api/desktop/auth/otp/send {email} -> {ok:true}
// POST /api/desktop/auth/otp/verify {email,code} -> 同 login
// GET  /api/desktop/me (Bearer) -> {user,credits}
// POST /api/desktop/canvas-code (Bearer) -> {url} 一次性画布免登录 URL
export interface OvyniaUser { id: string; email: string; name: string }
interface Stored { baseUrl: string; token: string; user?: OvyniaUser | null; credits?: number | null }
const KEY = "ovynia_desktop_api_v1";
export const OVN_AUTH_EVENT = "ovynia-auth-changed";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
function loadStored(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { baseUrl: "https://ovynia.com", token: "", ...JSON.parse(raw) };
  } catch {}
  return { baseUrl: "https://ovynia.com", token: "" };
}
let stored: Stored = loadStored();
let initStarted = false;
export const ovyniaBase = () => (stored.baseUrl || "https://ovynia.com").replace(/\/+$/, "");
export const ovyniaToken = () => stored.token.trim();
export const ovyniaUser = (): OvyniaUser | null => stored.user ?? null;
export const ovyniaCredits = (): number | null => stored.credits ?? null;
export const ovyniaLoggedIn = () => Boolean(ovyniaToken());
function persist() { try { localStorage.setItem(KEY, JSON.stringify(stored)); } catch {} }
function emit() { window.dispatchEvent(new CustomEvent(OVN_AUTH_EVENT)); }
export function setOvyniaBaseToken(baseUrl: string, token: string) {
  stored = { ...stored, baseUrl: baseUrl || "https://ovynia.com", token };
  persist(); emit();
}
function parseUser(raw: unknown): OvyniaUser | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const email = String(u.email ?? "");
  if (!email && !u.id) return null;
  return { id: String(u.id ?? ""), email, name: String(u.name ?? "") };
}
const parseCredits = (raw: unknown): number | null => {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw); return Number.isFinite(n) ? n : null;
};
export async function ovyniaApi(path: string, opts: { method?: string; body?: Record<string, unknown>; auth?: boolean } = {}): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(`${ovyniaBase()}${path}`, {
      method: opts.method ?? "POST",
      headers: { "Content-Type": "application/json", ...(opts.auth ? { Authorization: `Bearer ${ovyniaToken()}` } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error(`无法连接 Ovynia（${ovyniaBase()}）：${e instanceof Error ? e.message : String(e)}`);
  }
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) throw Object.assign(new Error(String(data.error ?? data.message ?? `请求失败（${resp.status}）`)), { status: resp.status });
  return data;
}
export const isOvynia401 = (e: unknown) => (e as { status?: number })?.status === 401;
function applyAuth(data: Record<string, unknown>) {
  const token = String(data.token ?? "");
  if (!token) throw new Error("Ovynia 未返回登录 token，请重试。");
  stored = { ...stored, token, user: parseUser(data.user), credits: parseCredits(data.credits) };
  persist(); emit();
}
export async function ovyniaRefreshMe(): Promise<void> {
  const token = ovyniaToken();
  if (!token) return;
  try {
    const data = await ovyniaApi("/api/desktop/me", { method: "GET", auth: true });
    if (ovyniaToken() !== token) return;
    stored = { ...stored, user: parseUser(data.user) ?? stored.user, credits: parseCredits(data.credits) };
    persist(); emit();
  } catch (e) {
    if (ovyniaToken() === token && isOvynia401(e)) ovyniaLogout();
    else throw e;
  }
}
export function ovyniaLogout() {
  stored = { ...stored, token: "", user: null, credits: null };
  persist(); emit();
}
export function initOvyniaAuth() {
  if (initStarted) return; initStarted = true;
  if (ovyniaLoggedIn()) void ovyniaRefreshMe().catch(() => {});
}
/* ---------- 登录 / 账号弹窗（顶栏入口，全软件唯一登录框） ---------- */
export function openOvyniaAccountModal() {
  document.getElementById("ovn-auth-overlay")?.remove();
  let mode: "password" | "otp" = "password";
  let busy = false, countdown = 0;
  // 草稿必须存变量：render() 会重建 innerHTML，只读 DOM 会在重渲染后拿到空值
  let draftEmail = ovyniaUser()?.email ?? "", draftPassword = "", draftCode = "";
  let timer: ReturnType<typeof setInterval> | undefined;
  const overlay = document.createElement("div");
  overlay.id = "ovn-auth-overlay";
  overlay.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(5,8,20,.62);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(6px)";
  document.body.appendChild(overlay);
  const close = () => { if (timer) clearInterval(timer); overlay.remove(); };
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  const btn = "padding:8px 14px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#e8ecff;cursor:pointer;font-size:14px";
  const primary = btn + ";background:#3b6cff;border-color:#3b6cff;color:#fff;font-weight:600";
  const input = "width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#fff;font-size:14px;outline:none";
  function render(msg = "", err = "") {
    const user = ovyniaUser(), credits = ovyniaCredits();
    overlay.innerHTML = `<div style="width:min(400px,92vw);background:#12172e;color:#e8ecff;border:1px solid rgba(255,255,255,.14);border-radius:18px;padding:24px;box-shadow:0 24px 70px rgba(0,0,0,.5);font-family:system-ui,sans-serif">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <b style="font-size:18px">Ovynia 账号</b>
        <button id="ovn-close" style="${btn};padding:4px 10px">✕</button></div>
      ${ovyniaLoggedIn() ? `
        <p style="margin:8px 0;color:#aab4d8;font-size:14px">已登录，与 Ovynia 网站同一账号，智能画布免登录打开。</p>
        <div style="background:rgba(255,255,255,.05);border-radius:12px;padding:14px;margin:12px 0">
          <div style="font-size:15px;font-weight:600">${esc(user?.email || user?.name || "已登录")}</div>
          <div style="color:#8fd0ff;margin-top:6px">积分 ${credits === null ? "加载中…" : credits.toLocaleString("zh-CN")}</div></div>
        ${err ? `<p style="color:#ff8f8f;font-size:13px">${esc(err)}</p>` : ""}${msg ? `<p style="color:#8fe3b0;font-size:13px">${esc(msg)}</p>` : ""}
        <div style="display:flex;gap:10px">
          <button id="ovn-refresh" style="${btn}" ${busy ? "disabled" : ""}>${busy ? "刷新中…" : "刷新积分"}</button>
          <button id="ovn-logout" style="${btn}">退出登录</button></div>`
      : `
        <p style="margin:8px 0 14px;color:#aab4d8;font-size:14px">用 Ovynia 网站账号登录，全软件通用，智能画布免登录、积分同步。没有账号请先在 ovynia.com 注册（验证码登录未注册会自动建号）。</p>
        <div style="display:flex;gap:8px;margin-bottom:14px">
          <button id="ovn-tab-pw" style="${mode === "password" ? primary : btn};flex:1">邮箱密码</button>
          <button id="ovn-tab-otp" style="${mode === "otp" ? primary : btn};flex:1">邮箱验证码</button></div>
        <label style="display:block;font-size:13px;color:#aab4d8;margin-bottom:10px">邮箱
          <input id="ovn-email" type="email" autocomplete="username" placeholder="Ovynia 账号邮箱" style="${input};margin-top:5px" value="${esc(draftEmail)}"/></label>
        ${mode === "password"
          ? `<label style="display:block;font-size:13px;color:#aab4d8;margin-bottom:14px">密码
               <input id="ovn-password" type="password" autocomplete="current-password" placeholder="账号密码" style="${input};margin-top:5px" value="${esc(draftPassword)}"/></label>`
          : `<label style="display:block;font-size:13px;color:#aab4d8;margin-bottom:14px">验证码
               <span style="display:flex;gap:8px;margin-top:5px">
                 <input id="ovn-code" inputmode="numeric" autocomplete="one-time-code" placeholder="邮箱验证码" style="${input};flex:1" value="${esc(draftCode)}"/>
                 <button id="ovn-send" style="${btn};white-space:nowrap" ${countdown > 0 || busy ? "disabled" : ""}>${countdown > 0 ? `${countdown} 秒后重发` : "发送验证码"}</button>
               </span></label>`}
        ${err ? `<p style="color:#ff8f8f;font-size:13px">${esc(err)}</p>` : ""}${msg ? `<p style="color:#8fe3b0;font-size:13px">${esc(msg)}</p>` : ""}
        <button id="ovn-submit" style="${primary};width:100%;padding:11px" ${busy ? "disabled" : ""}>${busy ? "登录中…" : "登录"}</button>`}
    </div>`;
    const $ = (id: string) => overlay.querySelector<HTMLElement>(`#${id}`);
    const syncDraftsSafe = () => {
      draftEmail = overlay.querySelector<HTMLInputElement>("#ovn-email")?.value ?? draftEmail;
      draftPassword = overlay.querySelector<HTMLInputElement>("#ovn-password")?.value ?? draftPassword;
      draftCode = overlay.querySelector<HTMLInputElement>("#ovn-code")?.value ?? draftCode;
    };
    $("ovn-close")?.addEventListener("click", close);
    $("ovn-refresh")?.addEventListener("click", async () => {
      busy = true; render();
      try { await ovyniaRefreshMe(); busy = false; render("已刷新"); }
      catch (e) { busy = false; render("", e instanceof Error ? e.message : String(e)); }
    });
    $("ovn-logout")?.addEventListener("click", () => { ovyniaLogout(); render("已退出登录"); });
    $("ovn-tab-pw")?.addEventListener("click", () => { syncDraftsSafe(); mode = "password"; render(); });
    $("ovn-tab-otp")?.addEventListener("click", () => { syncDraftsSafe(); mode = "otp"; render(); });
    const syncDrafts = () => {
      draftEmail = overlay.querySelector<HTMLInputElement>("#ovn-email")?.value ?? draftEmail;
      draftPassword = overlay.querySelector<HTMLInputElement>("#ovn-password")?.value ?? draftPassword;
      draftCode = overlay.querySelector<HTMLInputElement>("#ovn-code")?.value ?? draftCode;
    };
    overlay.querySelectorAll("input").forEach((i) => i.addEventListener("input", syncDrafts));
    const email = () => { syncDrafts(); return draftEmail.trim(); };
    $("ovn-send")?.addEventListener("click", async () => {
      if (!email().includes("@")) { render("", "请填写正确的邮箱地址。"); return; }
      const addr = email();
      busy = true; render();
      try {
        await ovyniaApi("/api/desktop/auth/otp/send", { body: { email: addr } });
        busy = false; countdown = 60; render("验证码已发送，请查收邮箱。");
        timer = setInterval(() => { countdown -= 1; if (countdown <= 0) { countdown = 0; if (timer) clearInterval(timer); } const b = $("ovn-send") as HTMLButtonElement | null; if (b) { b.disabled = countdown > 0; b.textContent = countdown > 0 ? `${countdown} 秒后重发` : "发送验证码"; } }, 1000);
      } catch (e) { busy = false; render("", e instanceof Error ? e.message : String(e)); }
    });
    const submit = async () => {
      if (busy) return;
      const addr = email(); const pw = draftPassword; const code = draftCode.trim();
      if (!addr.includes("@")) { render("", "请填写正确的邮箱地址。"); return; }
      if (mode === "password" && !pw) { render("", "请输入密码。"); return; }
      if (mode === "otp" && !code) { render("", "请输入验证码。"); return; }
      busy = true; render();
      try {
        const data = mode === "password"
          ? await ovyniaApi("/api/desktop/auth/login", { body: { email: addr, password: pw } })
          : await ovyniaApi("/api/desktop/auth/otp/verify", { body: { email: addr, code } });
        applyAuth(data); busy = false; render("登录成功，智能画布将免登录打开。");
      } catch (e) { busy = false; render("", e instanceof Error ? e.message : String(e)); }
    };
    $("ovn-submit")?.addEventListener("click", () => void submit());
    overlay.querySelectorAll("input").forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") void submit(); }));
  }
  render();
  if (ovyniaLoggedIn() && ovyniaCredits() === null) void ovyniaRefreshMe().then(() => render()).catch(() => {});
}
