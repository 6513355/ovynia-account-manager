// Ovynia 自研扩展：创作工作台节点画布 + 社交指纹容器入口。
// 照官方版体验自研实现，不含任何 Pro 私有代码。
// Ovynia 账号在桌面端登录（邮箱密码 / 邮箱验证码），token 存 CFG_KEY，
// 模型调用与智能画布免登录都走网站积分账号，失败明示不假成功。
// 指纹容器：社区版为独立容器档案（种子指纹/代理/时区/语言）+ iframe 预览；
// 内核级指纹预留 fingerprint-chromium 接口（kernelPath 配置，后续接 CDP 驱动）。
import type {
  DesktopExtension,
  DesktopExtensionContext,
  DesktopExtensionTab,
} from "../index";
import "./creative.css";

/* ---------------- 通用 ---------------- */
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

/* ---------------- Ovynia API 配置 ---------------- */
interface OvyniaConfig {
  baseUrl: string;
  token: string;
}
const CFG_KEY = "ovynia_desktop_api_v1";
let cfg: OvyniaConfig = load(CFG_KEY, { baseUrl: "https://ovynia.com", token: "" });

/* ---------------- Ovynia 账号（桌面端登录） ----------------
   契约（base 默认 https://ovynia.com，可由 cfg.baseUrl 覆盖）：
   POST /api/desktop/auth/login {email,password} -> {token,user:{id,email,name},credits}
   POST /api/desktop/auth/otp/send {email} -> {ok:true}
   POST /api/desktop/auth/otp/verify {email,code} -> 同 login
   GET  /api/desktop/me (Bearer) -> {user,credits}
   POST /api/desktop/canvas-code (Bearer) -> {url} 一次性画布免登录 URL */
interface OvyniaUser {
  id: string;
  email: string;
  name: string;
}
let authUser: OvyniaUser | null = null;
let authCredits: number | null = null;
let showLogin = false;
let loginMode: "password" | "otp" = "password";
let loginEmail = "";
let loginCode = "";
let loginBusy = false;
let loginError = "";
let loginNotice = "";
let otpCountdown = 0;
let otpTimer: ReturnType<typeof setInterval> | undefined;
let authInitStarted = false;
// 画布加载状态：boardLoadedEl 记录已用一次性 URL 加载过的 iframe 元素，
// 同一元素不重复取码；元素被重建（切页回来等）时才重新取码。
let boardLoading = false;
let boardLoadPending = false;
let boardLoaded = false;
let boardLoadedEl: HTMLIFrameElement | null = null;
let boardDirect = false;
let boardError = "";

function apiBase(): string {
  return (cfg.baseUrl || "https://ovynia.com").replace(/\/+$/, "");
}
function parseUser(raw: unknown): OvyniaUser | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const email = String(u.email ?? "");
  if (!email && !u.id) return null;
  return { id: String(u.id ?? ""), email, name: String(u.name ?? "") };
}
function parseCredits(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}
async function desktopApi(
  path: string,
  opts: { method?: string; body?: Record<string, unknown>; auth?: boolean } = {}
): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(`${apiBase()}${path}`, {
      method: opts.method ?? "POST",
      headers: {
        "Content-Type": "application/json",
        ...(opts.auth ? { Authorization: `Bearer ${cfg.token.trim()}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error(`无法连接 Ovynia（${apiBase()}）：${e instanceof Error ? e.message : String(e)}`);
  }
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const msg = String(data.error ?? data.message ?? `请求失败（${resp.status}）`);
    throw Object.assign(new Error(msg), { status: resp.status });
  }
  return data;
}
const is401 = (e: unknown) => (e as { status?: number })?.status === 401;
function persistToken(token: string) {
  cfg = { ...cfg, token };
  save(CFG_KEY, cfg);
}
function clearAuth(promptRelogin: boolean) {
  persistToken("");
  authUser = null;
  authCredits = null;
  boardLoaded = false;
  boardLoadedEl = null;
  boardDirect = false;
  if (promptRelogin) {
    showLogin = true;
    loginError = "登录已过期，请重新登录 Ovynia 账号。";
  }
}

async function ovyniaGenerate(
  type: "text" | "image" | "video",
  prompt: string,
  extra: Record<string, unknown>
): Promise<{ text?: string; url?: string }> {
  if (!cfg.token.trim()) {
    throw new Error("未登录 Ovynia 账号：请在创作工作台右上角登录，生成将扣网站积分。");
  }
  const base = cfg.baseUrl.replace(/\/+$/, "");
  let resp: Response;
  try {
    resp = await fetch(`${base}/api/desktop/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.token.trim()}` },
      body: JSON.stringify({ type, prompt, ...extra }),
    });
  } catch (e) {
    throw new Error(`无法连接 Ovynia 接口（${base}）：${e instanceof Error ? e.message : String(e)}`);
  }
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(`Ovynia 接口 ${resp.status}：${String(data.error ?? data.message ?? "生成失败，未扣分请查网站流水")}`);
  }
  const url = String(data.url ?? data.imageUrl ?? data.videoUrl ?? "");
  const text = String(data.text ?? data.output ?? "");
  if (!url && !text) throw new Error("Ovynia 接口未返回结果（无 text/url），请查网站任务记录。");
  return { text: text || undefined, url: url || undefined };
}

/* ---------------- 创作画布 ---------------- */
type NodeType = "text" | "write" | "image" | "select" | "video" | "export";
interface CNode {
  id: string;
  type: NodeType;
  title: string;
  prompt: string;
  x: number;
  y: number;
  status: "idle" | "running" | "done" | "error";
  output: string;
  candidates: string[];
  chosen: string;
  error: string;
  duration: number;
  ratio: string;
}
interface CEdge {
  id: string;
  from: string;
  to: string;
}
interface CProject {
  id: string;
  name: string;
  nodes: CNode[];
  edges: CEdge[];
  updatedAt: number;
}
const NODE_META: Record<NodeType, { label: string; desc: string; color: string }> = {
  text: { label: "文本", desc: "创意 / 脚本 / 旁白文本", color: "#8b9cf9" },
  write: { label: "AI 写作", desc: "扩写剧情、分镜、润色", color: "#c792ea" },
  image: { label: "AI 出图", desc: "多张候选关键帧", color: "#82aaff" },
  select: { label: "选图确认", desc: "并排对比并确认采用", color: "#ffcb6b" },
  video: { label: "AI 视频", desc: "图生视频 / 文生视频", color: "#7fdbca" },
  export: { label: "导出", desc: "汇总成品导出", color: "#addb67" },
};
const PROJ_KEY = "ovynia_creative_projects_v1";
let projects: CProject[] = load(PROJ_KEY, []);
let activeProjectId = projects[0]?.id ?? "";
let selectedNodeId = "";
let connectFrom = "";
let zoom = 0.85;
let showCfg = false;

function mkNode(type: NodeType, title: string, prompt: string, x: number, y: number): CNode {
  return {
    id: uid(), type, title, prompt, x, y,
    status: "idle", output: "", candidates: [], chosen: "", error: "",
    duration: type === "video" ? 5 : 0, ratio: "9:16",
  };
}
function templateProject(kind: string): CProject {
  const nodes: CNode[] = [];
  const edges: CEdge[] = [];
  const link = (a: CNode, b: CNode) => edges.push({ id: uid(), from: a.id, to: b.id });
  if (kind === "blank") {
    nodes.push(mkNode("text", "创意设定", "", 60, 120));
  } else if (kind === "img2video") {
    const a = mkNode("text", "画面描述", "描述参考图与镜头运动", 40, 140);
    const b = mkNode("image", "参考图生图", "电影质感，参考上游描述生成关键帧", 330, 140);
    const c = mkNode("select", "选图确认", "", 620, 140);
    const d = mkNode("video", "图生视频", "镜头缓慢推近，主体自然动作", 900, 140);
    const e = mkNode("export", "导出成品", "", 1180, 140);
    nodes.push(a, b, c, d, e); link(a, b); link(b, c); link(c, d); link(d, e);
  } else if (kind === "vertical30") {
    const a = mkNode("text", "30s 竖屏创意", "一句话创意，竖屏 9:16", 40, 200);
    const b = mkNode("write", "多镜头分镜", "拆成 6 个镜头，每镜 5 秒，含画面与台词", 320, 200);
    nodes.push(a, b); link(a, b);
    const exp = mkNode("export", "成片汇总", "", 1180, 200);
    for (let i = 0; i < 3; i++) {
      const img = mkNode("image", `镜头${i + 1} 关键帧`, `第${i + 1}镜关键帧，竖屏构图`, 620, 40 + i * 190);
      const vid = mkNode("video", `镜头${i + 1} 视频`, `第${i + 1}镜，5秒竖屏`, 900, 40 + i * 190);
      nodes.push(img, vid); link(b, img); link(img, vid); link(vid, exp);
    }
    nodes.push(exp);
  } else {
    // short 短片 6 节点
    const a = mkNode("text", "创意设定", "赛博雨夜街头，霓虹倒映水洼，机械师少女抬头望向悬浮列车。", 40, 160);
    const b = mkNode("write", "分镜脚本扩写", "扩写为电影级画面描述：构图、光影、景别、动作，输出中英文绘图提示词。", 320, 160);
    const c = mkNode("image", "概念关键帧", "电影质感，4K 写实，体积雾与霓虹反射", 610, 160);
    const d = mkNode("select", "选图确认", "", 890, 160);
    const e = mkNode("video", "图生视频合成", "镜头缓慢推近，细雨飘落，人物轻微转头", 1160, 160);
    const f = mkNode("export", "成片汇总导出", "", 1440, 160);
    nodes.push(a, b, c, d, e, f);
    link(a, b); link(b, c); link(c, d); link(d, e); link(e, f);
  }
  const names: Record<string, string> = {
    blank: "空白画布", short: "短片工作流", img2video: "图生视频", vertical30: "30s 竖屏多镜头",
  };
  return { id: uid(), name: `${names[kind] ?? "画布"} ${new Date().toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`, nodes, edges, updatedAt: Date.now() };
}
function activeProject(): CProject | undefined {
  return projects.find((p) => p.id === activeProjectId) ?? projects[0];
}
function persistProjects() {
  save(PROJ_KEY, projects);
}
function upstream(p: CProject, node: CNode): CNode[] {
  return p.edges.filter((e) => e.to === node.id)
    .map((e) => p.nodes.find((n) => n.id === e.from))
    .filter((n): n is CNode => Boolean(n));
}
async function runNode(ctx: DesktopExtensionContext, p: CProject, node: CNode): Promise<void> {
  const ups = upstream(p, node);
  const upText = ups.map((u) => u.output).filter(Boolean).join("\n");
  const upImages = ups.flatMap((u) => (u.chosen ? [u.chosen] : u.candidates));
  node.status = "running"; node.error = "";
  ctx.rerender();
  try {
    if (node.type === "text") {
      node.output = node.prompt.trim();
      if (!node.output) throw new Error("文本节点为空，请先填写内容。");
    } else if (node.type === "select") {
      const cands = ups.flatMap((u) => u.candidates);
      node.candidates = cands;
      if (!cands.length) throw new Error("上游还没有候选图，先运行 AI 出图节点。");
      if (!node.chosen || !cands.includes(node.chosen)) node.chosen = cands[0];
      node.output = node.chosen;
    } else if (node.type === "export") {
      const parts = ups.map((u) => `【${u.title}】\n${u.chosen || u.output || u.candidates.join("\n")}`).join("\n\n");
      if (!parts.trim()) throw new Error("上游无成品可导出，先运行上游节点。");
      node.output = parts;
      const blob = new Blob([parts], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${p.name}-导出.txt`;
      a.click();
      URL.revokeObjectURL(a.href);
    } else if (node.type === "write") {
      const r = await ovyniaGenerate("text", `${node.prompt}\n\n上游内容：\n${upText}`, {});
      node.output = r.text ?? r.url ?? "";
    } else if (node.type === "image") {
      const r = await ovyniaGenerate("image", `${node.prompt}\n${upText}`, { ratio: node.ratio, count: 4 });
      if (r.url) node.candidates = [r.url, ...node.candidates.filter((c) => c !== r.url)];
      node.output = r.url ?? r.text ?? "";
    } else {
      const r = await ovyniaGenerate("video", `${node.prompt}\n${upText}`, {
        ratio: node.ratio, duration: node.duration, referenceImages: upImages.slice(0, 12),
      });
      node.output = r.url ?? r.text ?? "";
    }
    node.status = "done";
  } catch (e) {
    node.status = "error";
    node.error = e instanceof Error ? e.message : String(e);
    ctx.showToast(node.error);
  }
  p.updatedAt = Date.now();
  persistProjects();
  ctx.rerender();
}
async function runAll(ctx: DesktopExtensionContext, p: CProject) {
  // 拓扑顺序
  const done = new Set<string>();
  const order: CNode[] = [];
  let guard = p.nodes.length + 2;
  while (order.length < p.nodes.length && guard-- > 0) {
    for (const n of p.nodes) {
      if (done.has(n.id)) continue;
      if (upstream(p, n).every((u) => done.has(u.id))) {
        done.add(n.id); order.push(n);
      }
    }
  }
  for (const n of order) {
    if (upstream(p, n).some((u) => u.status === "error")) {
      n.status = "error"; n.error = "上游节点失败，已跳过。";
      continue;
    }
    await runNode(ctx, p, n);
  }
  persistProjects();
  ctx.rerender();
}

function renderCreative(ctx: DesktopExtensionContext): string {
  const p = activeProject();
  const sel = p?.nodes.find((n) => n.id === selectedNodeId);
  const edgesSvg = p
    ? p.edges.map((e) => {
        const a = p.nodes.find((n) => n.id === e.from);
        const b = p.nodes.find((n) => n.id === e.to);
        if (!a || !b) return "";
        const x1 = a.x + 230, y1 = a.y + 52, x2 = b.x, y2 = b.y + 52;
        const mx = Math.max(40, Math.abs(x2 - x1) / 2);
        return `<path class="ov-edge" data-ov-edge="${e.id}" d="M${x1},${y1} C${x1 + mx},${y1} ${x2 - mx},${y2} ${x2},${y2}"><title>点击删除连线</title></path>`;
      }).join("")
    : "";
  const nodesHtml = p
    ? p.nodes.map((n) => {
        const meta = NODE_META[n.type];
        const preview = n.type === "select" && n.candidates.length
          ? `<div class="ov-cands">${n.candidates.map((c) => `<img src="${esc(c)}" class="${n.chosen === c ? "chosen" : ""}" data-ov-choose="${n.id}|${esc(c)}" alt="候选图"/>`).join("")}</div>`
          : n.candidates[0]
            ? `<img class="ov-node-img" src="${esc(n.candidates[0])}" alt=""/>`
            : n.output
              ? `<div class="ov-node-out">${esc(n.output.slice(0, 160))}</div>`
              : `<div class="ov-node-desc">${esc(meta.desc)}</div>`;
        return `<div class="ov-node ${selectedNodeId === n.id ? "sel" : ""} st-${n.status}" data-ov-node="${n.id}" style="left:${n.x}px;top:${n.y}px;border-top:3px solid ${meta.color}">
          <div class="ov-node-head" data-ov-drag="${n.id}"><span>${meta.label}</span><b>${esc(n.title)}</b>
            <span class="ov-node-st">${n.status === "running" ? "运行中…" : n.status === "done" ? "✓" : n.status === "error" ? "✕" : ""}</span></div>
          ${preview}
          ${n.error ? `<div class="ov-node-err">${esc(n.error)}</div>` : ""}
          <button class="ov-port in" data-ov-port-in="${n.id}" title="输入端口"></button>
          <button class="ov-port out ${connectFrom === n.id ? "armed" : ""}" data-ov-port-out="${n.id}" title="点击后点目标节点输入端口连线"></button>
        </div>`;
      }).join("")
    : "";
  return `<div class="ov-creative">
    <aside class="ov-side">
      <h3>创作工作台</h3>
      <div class="ov-side-sub">节点画布 · 模型扣 Ovynia 网站积分</div>
      <button class="ov-btn primary" data-ov-tpl="short">＋ 短片模板（6节点）</button>
      <button class="ov-btn" data-ov-tpl="img2video">＋ 图生视频模板</button>
      <button class="ov-btn" data-ov-tpl="vertical30">＋ 30s 竖屏多镜头</button>
      <button class="ov-btn" data-ov-tpl="blank">＋ 空白画布</button>
      <h4>最近项目</h4>
      ${projects.map((pr) => `<button class="ov-proj ${p?.id === pr.id ? "active" : ""}" data-ov-proj="${pr.id}">${esc(pr.name)}<span data-ov-proj-del="${pr.id}" title="删除">✕</span></button>`).join("") || `<div class="ov-empty">还没有项目，点上方模板创建</div>`}
      <h4>节点库</h4>
      <div class="ov-node-lib">${(Object.keys(NODE_META) as NodeType[]).map((t) => `<button data-ov-add="${t}">＋ ${NODE_META[t].label}</button>`).join("")}</div>
    </aside>
    <section class="ov-main">
      <div class="ov-toolbar">
        <b>${p ? esc(p.name) : "未选择项目"}</b>
        <span class="ov-toolbar-sp"></span>
        <button class="ov-btn" data-ov-zoom="-">－</button><span>${Math.round(zoom * 100)}%</span><button class="ov-btn" data-ov-zoom="+">＋</button>
        <button class="ov-btn" data-ov-cfg>Ovynia 接口${cfg.token ? " ✓" : "（未配置）"}</button>
        <button class="ov-btn primary" data-ov-runall ${p ? "" : "disabled"}>运行整条工作流</button>
      </div>
      ${showCfg ? `<div class="ov-cfg">
        <label>API 地址<input id="ov-cfg-base" value="${esc(cfg.baseUrl)}" placeholder="https://ovynia.com"/></label>
        <label>用户 Token<input id="ov-cfg-token" type="password" value="${esc(cfg.token)}" placeholder="Ovynia 网站账号 token"/></label>
        <button class="ov-btn primary" data-ov-cfg-save>保存</button>
        <span>生成扣网站积分；接口未开通/余额不足会明示报错，不会假成功。</span>
      </div>` : ""}
      <div class="ov-canvas" id="ov-canvas">
        <div class="ov-world" style="transform:scale(${zoom})">
          <svg class="ov-edges" width="2400" height="1400">${edgesSvg}</svg>
          ${nodesHtml}
        </div>
        ${connectFrom ? `<div class="ov-hint">连线中：点击目标节点左侧端口完成，点空白取消</div>` : ""}
      </div>
      ${sel && p ? `<div class="ov-inspector">
        <b>${NODE_META[sel.type].label} · ${esc(sel.title)}</b>
        <input id="ov-ins-title" value="${esc(sel.title)}" placeholder="节点名称"/>
        <textarea id="ov-ins-prompt" rows="3" placeholder="提示词 / 文本内容">${esc(sel.prompt)}</textarea>
        ${sel.type === "video" ? `<label>时长(秒)<input id="ov-ins-dur" type="number" min="4" max="30" value="${sel.duration}"/></label>` : ""}
        ${(sel.type === "video" || sel.type === "image") ? `<label>画幅<select id="ov-ins-ratio">${["9:16", "16:9", "1:1", "4:3", "3:4"].map((r) => `<option ${sel.ratio === r ? "selected" : ""}>${r}</option>`).join("")}</select></label>` : ""}
        <button class="ov-btn primary" data-ov-run="${sel.id}">运行当前节点</button>
        <button class="ov-btn danger" data-ov-del="${sel.id}">删除节点</button>
        ${sel.output ? `<div class="ov-ins-out">${esc(sel.output.slice(0, 600))}</div>` : ""}
      </div>` : `<div class="ov-inspector ov-empty">点选节点编辑提示词、单独运行；拖节点头移动；点右侧端口再点目标左侧端口连线。</div>`}
    </section>
  </div>`;
  void ctx;
}

/* ---------------- 指纹容器 ---------------- */
interface FpContainer {
  id: string;
  name: string;
  platform: string;
  url: string;
  proxy: string;
  seed: number;
  kernelPath: string;
}
const FP_KEY = "ovynia_fp_containers_v1";
const FP_PLATFORMS: Record<string, string> = {
  TikTok: "https://www.tiktok.com", WhatsApp: "https://web.whatsapp.com",
  Telegram: "https://web.telegram.org", Instagram: "https://www.instagram.com",
  Facebook: "https://www.facebook.com", X: "https://x.com", 自定义: "",
};
let fpContainers: FpContainer[] = load(FP_KEY, []);
let activeFpId = fpContainers[0]?.id ?? "";
function fpProfile(seed: number) {
  const rnd = (n: number) => {
    let x = seed * 9301 + 49297;
    x = (x * 9301 + 49297) % 233280;
    return x / 233280 * n;
  };
  const uas = [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/138.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Apple Silicon) AppleWebKit/537.36 Chrome/137.0 Safari/537.36",
  ];
  const tzs = ["Asia/Shanghai", "America/Los_Angeles", "Europe/London", "Asia/Tokyo"];
  const langs = ["zh-CN", "en-US", "ja-JP", "en-GB"];
  const screens = ["1920×1080", "2560×1440", "1512×982", "1440×900"];
  const pick = <T,>(arr: T[]) => arr[Math.floor(rnd(arr.length)) % arr.length];
  return { ua: pick(uas), tz: pick(tzs), lang: pick(langs), screen: pick(screens), cores: [4, 8, 10, 12][Math.floor(rnd(4)) % 4] };
}
function renderFpList(): string {
  return `<div class="ov-fp-list">
    <div class="ov-side-sub">社交指纹容器 · 每账号独立档案</div>
    ${fpContainers.map((c) => `<button class="ov-proj ${c.id === activeFpId ? "active" : ""}" data-ov-fp="${c.id}">${esc(c.name)}<small>${esc(c.platform)}</small></button>`).join("") || `<div class="ov-empty">还没有容器，点 + 新建</div>`}
  </div>`;
}
function renderFpStage(): string {
  const c = fpContainers.find((x) => x.id === activeFpId);
  if (!c) {
    return `<div class="ov-fp-empty"><h3>社交指纹容器</h3>
      <p>每个社交账号一个独立容器：独立指纹档案（UA/时区/语言/屏幕/核数由种子生成）、独立代理、独立登录态。</p>
      <p>社区版为容器档案 + 内嵌预览；内核级指纹预留 fingerprint-chromium 接口，填内核路径后后续版本接 CDP 驱动。</p>
      <button class="ov-btn primary" data-ov-fp-add>＋ 新建容器</button></div>`;
  }
  const prof = fpProfile(c.seed);
  return `<div class="ov-fp">
    <div class="ov-toolbar"><b>${esc(c.name)}</b><span class="ov-tag">${esc(c.platform)}</span>
      <span class="ov-toolbar-sp"></span>
      <button class="ov-btn" data-ov-fp-seed>换指纹种子</button>
      <button class="ov-btn danger" data-ov-fp-del>删除容器</button></div>
    <div class="ov-fp-form">
      <label>名称<input id="ov-fp-name" value="${esc(c.name)}"/></label>
      <label>平台<select id="ov-fp-platform">${Object.keys(FP_PLATFORMS).map((k) => `<option ${c.platform === k ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <label>网址<input id="ov-fp-url" value="${esc(c.url)}" placeholder="https://"/></label>
      <label>代理<input id="ov-fp-proxy" value="${esc(c.proxy)}" placeholder="http://或 socks5://（留空直连）"/></label>
      <label>指纹内核路径（预留）<input id="ov-fp-kernel" value="${esc(c.kernelPath)}" placeholder="fingerprint-chromium 可执行文件路径"/></label>
      <button class="ov-btn primary" data-ov-fp-save>保存容器</button>
    </div>
    <div class="ov-fp-profile">
      <span>种子 ${c.seed}</span><span>${esc(prof.screen)}</span><span>${prof.cores} 核</span>
      <span>${esc(prof.tz)}</span><span>${esc(prof.lang)}</span><span class="ov-ua">${esc(prof.ua)}</span>
    </div>
    ${c.kernelPath
      ? `<div class="ov-hint">已填内核路径：内核级指纹启动为预留接口，当前版本用内嵌预览，登录态隔离以档案为准。</div>`
      : `<div class="ov-hint">未填内核路径：内嵌预览模式，完整指纹隔离需接 fingerprint-chromium 内核。</div>`}
    ${c.url ? `<iframe class="ov-fp-frame" src="${esc(c.url)}" sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>` : `<div class="ov-empty">填网址后在此预览</div>`}
  </div>`;
}

/* ---------------- 事件绑定（委托，抗 rerender） ---------------- */
let bound = false;
let lastCtx: DesktopExtensionContext | null = null;
function bindOnce() {
  if (bound) return;
  bound = true;
  document.addEventListener("click", (ev) => {
    const ctx = lastCtx;
    if (!ctx) return;
    const el = (ev.target as HTMLElement).closest<HTMLElement>(
      "[data-ov-board-reload],[data-ov-board-direct],[data-ov-auth-toggle],[data-ov-auth-open],[data-ov-auth-mode],[data-ov-auth-login],[data-ov-auth-otp-send],[data-ov-auth-otp-verify],[data-ov-auth-refresh],[data-ov-auth-logout],[data-ov-tpl],[data-ov-proj],[data-ov-proj-del],[data-ov-add],[data-ov-node],[data-ov-port-out],[data-ov-port-in],[data-ov-edge],[data-ov-run],[data-ov-runall],[data-ov-del],[data-ov-zoom],[data-ov-cfg],[data-ov-cfg-save],[data-ov-choose],[data-ov-fp],[data-ov-fp-add],[data-ov-fp-save],[data-ov-fp-del],[data-ov-fp-seed]"
    );
    if (!el) return;
    const p = activeProject();
    const rerender = () => ctx.rerender();
    if (el.hasAttribute("data-ov-board-reload")) { refreshBoard(ctx); return; }
    if (el.hasAttribute("data-ov-board-direct")) { openBoardDirect(); return; }
    if (el.hasAttribute("data-ov-auth-open")) {
      showLogin = true;
      syncAuthDom(true);
      return;
    }
    if (el.hasAttribute("data-ov-auth-toggle")) {
      showLogin = !showLogin;
      loginError = "";
      syncAuthDom(true);
      return;
    }
    if (el.dataset.ovAuthMode) {
      loginMode = el.dataset.ovAuthMode === "otp" ? "otp" : "password";
      loginError = "";
      syncAuthDom(true);
      return;
    }
    if (el.hasAttribute("data-ov-auth-login")) { void loginWithPassword(ctx); return; }
    if (el.hasAttribute("data-ov-auth-otp-send")) { void sendOtp(ctx); return; }
    if (el.hasAttribute("data-ov-auth-otp-verify")) { void loginWithOtp(ctx); return; }
    if (el.hasAttribute("data-ov-auth-refresh")) { void refreshMe(ctx, true); return; }
    if (el.hasAttribute("data-ov-auth-logout")) { logout(ctx); return; }
    if (el.dataset.ovTpl) {
      const proj = templateProject(el.dataset.ovTpl);
      projects.unshift(proj); activeProjectId = proj.id; selectedNodeId = "";
      persistProjects(); rerender(); return;
    }
    if (el.dataset.ovProjDel) {
      ev.stopPropagation();
      projects = projects.filter((x) => x.id !== el.dataset.ovProjDel);
      if (activeProjectId === el.dataset.ovProjDel) activeProjectId = projects[0]?.id ?? "";
      persistProjects(); rerender(); return;
    }
    if (el.dataset.ovProj) { activeProjectId = el.dataset.ovProj; selectedNodeId = ""; rerender(); return; }
    if (el.dataset.ovCfg !== undefined && el.hasAttribute("data-ov-cfg")) { showCfg = !showCfg; rerender(); return; }
    if (el.hasAttribute("data-ov-cfg-save")) {
      cfg = {
        baseUrl: (document.getElementById("ov-cfg-base") as HTMLInputElement)?.value.trim() || "https://ovynia.com",
        token: (document.getElementById("ov-cfg-token") as HTMLInputElement)?.value.trim() || "",
      };
      save(CFG_KEY, cfg); showCfg = false;
      ctx.showToast(cfg.token ? "Ovynia 接口已保存" : "未填 token，生成会报错提示");
      rerender(); return;
    }
    if (el.dataset.ovZoom) { zoom = Math.min(1.6, Math.max(0.35, zoom + (el.dataset.ovZoom === "+" ? 0.1 : -0.1))); rerender(); return; }
    if (el.dataset.ovAdd && p) {
      const n = mkNode(el.dataset.ovAdd as NodeType, NODE_META[el.dataset.ovAdd as NodeType].label, "", 120 + Math.random() * 300, 120 + Math.random() * 200);
      p.nodes.push(n); selectedNodeId = n.id; persistProjects(); rerender(); return;
    }
    if (el.dataset.ovPortOut) { connectFrom = el.dataset.ovPortOut; selectedNodeId = connectFrom; rerender(); return; }
    if (el.dataset.ovPortIn && p) {
      const to = el.dataset.ovPortIn;
      if (connectFrom && connectFrom !== to && !p.edges.some((e) => e.from === connectFrom && e.to === to)) {
        p.edges.push({ id: uid(), from: connectFrom, to });
        persistProjects();
      }
      connectFrom = ""; selectedNodeId = to; rerender(); return;
    }
    if (el.dataset.ovEdge && p) {
      p.edges = p.edges.filter((e) => e.id !== el.dataset.ovEdge);
      persistProjects(); rerender(); return;
    }
    if (el.dataset.ovChoose && p) {
      const [nid, url] = el.dataset.ovChoose.split("|");
      const n = p.nodes.find((x) => x.id === nid);
      if (n) { n.chosen = url; n.output = url; persistProjects(); rerender(); }
      return;
    }
    if (el.dataset.ovRun && p) {
      const n = p.nodes.find((x) => x.id === el.dataset.ovRun);
      if (n) void runNode(ctx, p, n);
      return;
    }
    if (el.hasAttribute("data-ov-runall") && p) { void runAll(ctx, p); return; }
    if (el.dataset.ovDel && p) {
      p.nodes = p.nodes.filter((x) => x.id !== el.dataset.ovDel);
      p.edges = p.edges.filter((e) => e.from !== el.dataset.ovDel && e.to !== el.dataset.ovDel);
      selectedNodeId = ""; persistProjects(); rerender(); return;
    }
    if (el.dataset.ovFp) { activeFpId = el.dataset.ovFp; rerender(); return; }
    if (el.hasAttribute("data-ov-fp-add")) {
      const c: FpContainer = { id: uid(), name: `容器 ${fpContainers.length + 1}`, platform: "TikTok", url: FP_PLATFORMS.TikTok, proxy: "", seed: Math.floor(Math.random() * 900000 + 100000), kernelPath: "" };
      fpContainers.unshift(c); activeFpId = c.id; save(FP_KEY, fpContainers); rerender(); return;
    }
    if (el.hasAttribute("data-ov-fp-save")) {
      const c = fpContainers.find((x) => x.id === activeFpId);
      if (c) {
        c.name = (document.getElementById("ov-fp-name") as HTMLInputElement)?.value || c.name;
        c.platform = (document.getElementById("ov-fp-platform") as HTMLSelectElement)?.value || c.platform;
        c.url = (document.getElementById("ov-fp-url") as HTMLInputElement)?.value.trim() || FP_PLATFORMS[c.platform] || "";
        c.proxy = (document.getElementById("ov-fp-proxy") as HTMLInputElement)?.value.trim() || "";
        c.kernelPath = (document.getElementById("ov-fp-kernel") as HTMLInputElement)?.value.trim() || "";
        save(FP_KEY, fpContainers); ctx.showToast("容器已保存");
      }
      rerender(); return;
    }
    if (el.hasAttribute("data-ov-fp-seed")) {
      const c = fpContainers.find((x) => x.id === activeFpId);
      if (c) { c.seed = Math.floor(Math.random() * 900000 + 100000); save(FP_KEY, fpContainers); }
      rerender(); return;
    }
    if (el.hasAttribute("data-ov-fp-del")) {
      fpContainers = fpContainers.filter((x) => x.id !== activeFpId);
      activeFpId = fpContainers[0]?.id ?? ""; save(FP_KEY, fpContainers); rerender(); return;
    }
    if (el.dataset.ovNode) { selectedNodeId = el.dataset.ovNode; rerender(); }
  });
  document.addEventListener("input", (ev) => {
    if ((ev.target as HTMLElement).id === "ov-login-email") {
      loginEmail = (ev.target as HTMLInputElement).value;
      return;
    }
    if ((ev.target as HTMLElement).id === "ov-login-code") {
      loginCode = (ev.target as HTMLInputElement).value;
      return;
    }
    const p = activeProject();
    const sel = p?.nodes.find((n) => n.id === selectedNodeId);
    if (!p || !sel) return;
    const id = (ev.target as HTMLElement).id;
    const val = (ev.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
    if (id === "ov-ins-title") sel.title = val;
    else if (id === "ov-ins-prompt") sel.prompt = val;
    else if (id === "ov-ins-dur") sel.duration = Number(val) || 5;
    else if (id === "ov-ins-ratio") sel.ratio = val;
    else return;
    persistProjects();
  });
  // 登录面板回车提交
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || !lastCtx) return;
    const id = (ev.target as HTMLElement).id;
    if (id === "ov-login-email" || id === "ov-login-password" || id === "ov-login-code") {
      ev.preventDefault();
      if (loginMode === "otp") void loginWithOtp(lastCtx);
      else void loginWithPassword(lastCtx);
    }
  });
  // 节点拖拽
  document.addEventListener("pointerdown", (ev) => {
    const head = (ev.target as HTMLElement).closest<HTMLElement>("[data-ov-drag]");
    const p = activeProject();
    if (!head || !p || !lastCtx) return;
    const node = p.nodes.find((n) => n.id === head.dataset.ovDrag);
    if (!node) return;
    selectedNodeId = node.id;
    const startX = ev.clientX, startY = ev.clientY, ox = node.x, oy = node.y;
    const move = (e: PointerEvent) => {
      node.x = Math.max(0, ox + (e.clientX - startX) / zoom);
      node.y = Math.max(0, oy + (e.clientY - startY) / zoom);
      const el = document.querySelector<HTMLElement>(`[data-ov-node="${node.id}"]`);
      if (el) { el.style.left = `${node.x}px`; el.style.top = `${node.y}px`; }
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      persistProjects();
      lastCtx?.rerender();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
}

/* ---------------- 内嵌智能画布（board.ovynia.com） ----------------
   创作工作台入口直接内嵌网站智能画布，不跳浏览器。
   已登录 Ovynia 账号时先 POST /api/desktop/canvas-code 拿一次性免登录
   URL 再设 iframe src；未登录提示先登录，保留「直接打开画布」兜底
   （直达 board.ovynia.com，在画布内走网站登录）。
   账号区/登录面板/提示条都做局部 DOM 更新，不整页 rerender，
   避免已加载的 iframe 被重建、一次性 URL 被重复消费。
   原节点画布 renderCreative 保留不删。 */
const BOARD_URL = "https://board.ovynia.com/";
void renderCreative; // 原节点画布保留，入口已切内嵌智能画布

function renderAuthArea(): string {
  if (!cfg.token.trim()) {
    return `<button class="ov-btn primary" data-ov-auth-toggle>登录 Ovynia 账号</button>`;
  }
  const who = authUser?.email || authUser?.name || "已登录";
  const credits = authCredits === null ? "积分加载中…" : `积分 ${authCredits.toLocaleString("zh-CN")}`;
  return `<span class="ov-auth-who" title="${esc(who)}">${esc(who)}</span>
    <span class="ov-auth-credits">${esc(credits)}</span>
    <button class="ov-btn" data-ov-auth-refresh>刷新</button>
    <button class="ov-btn" data-ov-auth-logout>退出</button>`;
}
function renderLoginPanel(): string {
  if (!showLogin || cfg.token.trim()) return "";
  const otpBtn = otpCountdown > 0 ? `${otpCountdown} 秒后重发` : "发送验证码";
  return `<div class="ov-login">
    <div class="ov-login-tabs">
      <button class="ov-login-tab ${loginMode === "password" ? "active" : ""}" data-ov-auth-mode="password">邮箱密码登录</button>
      <button class="ov-login-tab ${loginMode === "otp" ? "active" : ""}" data-ov-auth-mode="otp">邮箱验证码登录</button>
    </div>
    <label>邮箱<input id="ov-login-email" type="email" autocomplete="username"
      value="${esc(loginEmail)}" placeholder="Ovynia 账号邮箱"/></label>
    ${loginMode === "password"
      ? `<label>密码<input id="ov-login-password" type="password" autocomplete="current-password" placeholder="账号密码"/></label>
         <button class="ov-btn primary" data-ov-auth-login ${loginBusy ? "disabled" : ""}>${loginBusy ? "登录中…" : "登录"}</button>`
      : `<label>验证码<span class="ov-login-code-row">
           <input id="ov-login-code" type="text" inputmode="numeric" autocomplete="one-time-code" value="${esc(loginCode)}" placeholder="邮箱验证码"/>
           <button class="ov-btn" id="ov-otp-send" data-ov-auth-otp-send ${otpCountdown > 0 || loginBusy ? "disabled" : ""}>${otpBtn}</button>
         </span></label>
         <button class="ov-btn primary" data-ov-auth-otp-verify ${loginBusy ? "disabled" : ""}>${loginBusy ? "登录中…" : "登录"}</button>`}
    <div class="ov-login-msg">
      <span class="ov-login-error" id="ov-login-error">${esc(loginError)}</span>
      <span class="ov-login-notice" id="ov-login-notice">${esc(loginNotice)}</span>
    </div>
    <span class="ov-login-hint">使用 Ovynia 网站账号登录，积分与网站同步；没有账号请先在 ovynia.com 注册。</span>
  </div>`;
}
function renderBoardNotice(): string {
  if (boardLoading) return `<div class="ov-board-notice">正在免登录打开智能画布…</div>`;
  if (boardError) {
    return `<div class="ov-board-notice error"><span>${esc(boardError)}</span>
      ${cfg.token.trim() ? `<button class="ov-btn" data-ov-board-reload>重试</button>` : ""}
      <button class="ov-btn" data-ov-board-direct>直接打开画布</button></div>`;
  }
  if (!cfg.token.trim() && !boardDirect) {
    return `<div class="ov-board-notice"><span>请先登录 Ovynia 账号，登录后智能画布免登录打开、积分与网站同步。</span>
      <button class="ov-btn primary" data-ov-auth-open>登录 Ovynia 账号</button>
      <button class="ov-btn" data-ov-board-direct>直接打开画布</button></div>`;
  }
  return "";
}
// 局部更新账号区/提示条（panel=true 时连登录面板一起），不触碰 iframe。
function syncAuthDom(panel = false) {
  const area = document.getElementById("ov-auth-area");
  if (area) area.innerHTML = renderAuthArea();
  const notice = document.getElementById("ov-board-notice-wrap");
  if (notice) notice.innerHTML = renderBoardNotice();
  if (panel) {
    const wrap = document.getElementById("ov-login-wrap");
    if (wrap) wrap.innerHTML = renderLoginPanel();
  }
}
function setLoginMsg(error: string, notice = "") {
  loginError = error;
  loginNotice = notice;
  const e = document.getElementById("ov-login-error");
  if (e) e.textContent = error;
  const n = document.getElementById("ov-login-notice");
  if (n) n.textContent = notice;
}
function boardFrame(): HTMLIFrameElement | null {
  return document.getElementById("ov-board-frame") as HTMLIFrameElement | null;
}

async function loadBoardViaCode(force: boolean): Promise<void> {
  const token = cfg.token.trim();
  if (!token) return;
  if (boardLoading) { boardLoadPending = true; return; }
  if (!force && boardError) return; // 失败后等手动刷新重试，避免快照反复取码
  const frame = boardFrame();
  if (!frame) { boardLoaded = false; return; } // 画布不在场，下次渲染再取码
  if (!force && boardLoaded && boardLoadedEl === frame) return; // 已加载，不重复取码
  boardLoading = true;
  boardError = "";
  syncAuthDom();
  try {
    const data = await desktopApi("/api/desktop/canvas-code", { auth: true, body: {} });
    if (cfg.token.trim() !== token) return; // 期间已退出/换账号，丢弃旧码
    const url = String(data.url ?? "");
    if (!url) throw new Error("Ovynia 未返回画布免登录地址，请点「刷新画布」重试。");
    const cur = boardFrame();
    boardLoaded = true;
    boardDirect = false;
    if (cur) {
      boardLoadedEl = cur;
      cur.src = url;
    } else {
      boardLoadedEl = null;
      boardLoaded = false;
    }
  } catch (e) {
    if (cfg.token.trim() !== token) return;
    boardLoaded = false;
    boardLoadedEl = null;
    if (is401(e)) {
      clearAuth(true);
      const f = boardFrame();
      if (f) f.src = "about:blank";
      boardError = "";
      lastCtx?.showToast("登录已过期，请重新登录 Ovynia 账号");
      syncAuthDom(true);
    } else {
      boardError = `免登录打开画布失败：${e instanceof Error ? e.message : String(e)}`;
    }
  } finally {
    boardLoading = false;
    syncAuthDom();
    if (boardLoadPending) {
      boardLoadPending = false;
      if (cfg.token.trim() && cfg.token.trim() !== token) void loadBoardViaCode(true);
    }
  }
}
function ensureBoardLoaded() {
  if (cfg.token.trim()) void loadBoardViaCode(false);
}
function openBoardDirect() {
  boardDirect = true;
  boardLoaded = false;
  boardLoadedEl = null;
  boardError = "";
  const f = boardFrame();
  if (f) f.src = BOARD_URL;
  syncAuthDom();
}
function refreshBoard(ctx: DesktopExtensionContext) {
  if (cfg.token.trim()) {
    void loadBoardViaCode(true); // 刷新走 canvas-code 重取一次性 URL
  } else if (boardDirect) {
    const f = boardFrame();
    if (f) f.src = BOARD_URL;
  } else {
    showLogin = true;
    syncAuthDom(true);
    ctx.showToast("请先登录 Ovynia 账号，或点「直接打开画布」");
  }
}

function applyAuthSuccess(ctx: DesktopExtensionContext, data: Record<string, unknown>) {
  const token = String(data.token ?? "");
  if (!token) throw new Error("Ovynia 未返回登录 token，请重试。");
  persistToken(token);
  authUser = parseUser(data.user);
  authCredits = parseCredits(data.credits);
  if (authUser?.email) loginEmail = authUser.email;
  showLogin = false;
  loginBusy = false;
  loginCode = "";
  loginError = "";
  loginNotice = "";
  boardError = "";
  boardLoaded = false;
  boardLoadedEl = null;
  boardDirect = false;
  syncAuthDom(true);
  ctx.showToast(`已登录 Ovynia${authUser?.email ? `（${authUser.email}）` : ""}`);
  void loadBoardViaCode(true);
}
function readLoginEmail(): string {
  const v = (document.getElementById("ov-login-email") as HTMLInputElement | null)?.value.trim() ?? loginEmail.trim();
  loginEmail = v;
  return v;
}
async function loginWithPassword(ctx: DesktopExtensionContext) {
  if (loginBusy) return;
  const email = readLoginEmail();
  const password = (document.getElementById("ov-login-password") as HTMLInputElement | null)?.value ?? "";
  if (!email.includes("@")) { setLoginMsg("请填写正确的邮箱地址。"); return; }
  if (!password) { setLoginMsg("请填写账号密码。"); return; }
  loginBusy = true;
  setLoginMsg("");
  syncAuthDom(true);
  try {
    const data = await desktopApi("/api/desktop/auth/login", { body: { email, password } });
    applyAuthSuccess(ctx, data);
  } catch (e) {
    loginBusy = false;
    syncAuthDom(true);
    setLoginMsg(e instanceof Error ? e.message : String(e));
  }
}
function startOtpCountdown() {
  otpCountdown = 60;
  if (otpTimer) clearInterval(otpTimer);
  otpTimer = setInterval(() => {
    otpCountdown -= 1;
    const btn = document.getElementById("ov-otp-send") as HTMLButtonElement | null;
    if (otpCountdown <= 0) {
      otpCountdown = 0;
      if (otpTimer) clearInterval(otpTimer);
      otpTimer = undefined;
      if (btn) { btn.disabled = loginBusy; btn.textContent = "发送验证码"; }
    } else if (btn) {
      btn.disabled = true;
      btn.textContent = `${otpCountdown} 秒后重发`;
    }
  }, 1000);
}
async function sendOtp(ctx: DesktopExtensionContext) {
  if (loginBusy || otpCountdown > 0) return;
  const email = readLoginEmail();
  if (!email.includes("@")) { setLoginMsg("请填写正确的邮箱地址。"); return; }
  loginBusy = true;
  setLoginMsg("");
  syncAuthDom(true);
  try {
    await desktopApi("/api/desktop/auth/otp/send", { body: { email } });
    loginBusy = false;
    startOtpCountdown();
    syncAuthDom(true);
    setLoginMsg("", "验证码已发送，请查收邮箱。");
    ctx.showToast("验证码已发送，请查收邮箱");
  } catch (e) {
    loginBusy = false;
    syncAuthDom(true);
    setLoginMsg(e instanceof Error ? e.message : String(e));
  }
}
async function loginWithOtp(ctx: DesktopExtensionContext) {
  if (loginBusy) return;
  const email = readLoginEmail();
  const code = ((document.getElementById("ov-login-code") as HTMLInputElement | null)?.value ?? loginCode).trim();
  loginCode = code;
  if (!email.includes("@")) { setLoginMsg("请填写正确的邮箱地址。"); return; }
  if (!code) { setLoginMsg("请填写邮箱验证码。"); return; }
  loginBusy = true;
  setLoginMsg("");
  syncAuthDom(true);
  try {
    const data = await desktopApi("/api/desktop/auth/otp/verify", { body: { email, code } });
    applyAuthSuccess(ctx, data);
  } catch (e) {
    loginBusy = false;
    syncAuthDom(true);
    setLoginMsg(e instanceof Error ? e.message : String(e));
  }
}
async function refreshMe(ctx: DesktopExtensionContext | null, manual: boolean) {
  const token = cfg.token.trim();
  if (!token) return;
  try {
    const data = await desktopApi("/api/desktop/me", { method: "GET", auth: true });
    if (cfg.token.trim() !== token) return;
    authUser = parseUser(data.user) ?? authUser;
    authCredits = parseCredits(data.credits);
    if (authUser?.email) loginEmail = authUser.email;
    syncAuthDom();
    if (manual) ctx?.showToast("Ovynia 账号信息已刷新");
  } catch (e) {
    if (cfg.token.trim() !== token) return;
    if (is401(e)) {
      clearAuth(true);
      const f = boardFrame();
      if (f && !boardDirect) f.src = "about:blank";
      syncAuthDom(true);
      ctx?.showToast("登录已过期，请重新登录 Ovynia 账号");
    } else if (manual) {
      ctx?.showToast(`刷新账号信息失败：${e instanceof Error ? e.message : String(e)}`);
    }
    // 启动时非 401 失败保留 token，账号区显示待刷新，可手动刷新
  }
}
function logout(ctx: DesktopExtensionContext) {
  clearAuth(false);
  showLogin = false;
  loginError = "";
  loginNotice = "";
  boardError = "";
  const f = boardFrame();
  if (f) f.src = "about:blank";
  syncAuthDom(true);
  ctx.showToast("已退出 Ovynia 账号");
}

function renderBoardEmbed(): string {
  // 已登录时先占位，渲染后由 ensureBoardLoaded 取一次性 URL 填入；
  // 直接打开兜底模式才直达 BOARD_URL。
  queueMicrotask(ensureBoardLoaded);
  return `<div class="ov-board">
    <div class="ov-board-bar">
      <b>智能画布</b><span>Ovynia 网站板块 · 登录后免登录打开，积分与网站同步</span>
      <span class="ov-toolbar-sp"></span>
      <span class="ov-auth-area" id="ov-auth-area">${renderAuthArea()}</span>
      <button class="ov-btn" data-ov-board-reload>刷新画布</button>
    </div>
    <div id="ov-login-wrap">${renderLoginPanel()}</div>
    <div id="ov-board-notice-wrap">${renderBoardNotice()}</div>
    <iframe id="ov-board-frame" class="ov-board-frame" src="${boardDirect ? BOARD_URL : "about:blank"}"
      allow="clipboard-read; clipboard-write; fullscreen"
      referrerpolicy="strict-origin-when-cross-origin"></iframe>
  </div>`;
}

const creativeTab: DesktopExtensionTab = {
  id: "ovynia-creative",
  label: () => "创作工作台",
  searchPlaceholder: () => "搜索画布项目",
  plusTitle: () => "刷新智能画布",
  hidesNativeWebview: true,
  fullWidthStage: true,
  renderList: () => "",
  renderStage: (ctx) => { lastCtx = ctx; return renderBoardEmbed(); },
  onSelect: (ctx) => { lastCtx = ctx; queueMicrotask(ensureBoardLoaded); },
  onPlusClick: (ctx) => { lastCtx = ctx; refreshBoard(ctx); },
};
const fingerprintTab: DesktopExtensionTab = {
  id: "ovynia-fingerprint",
  label: () => "指纹容器",
  railLabel: () => "社交",
  searchPlaceholder: () => "搜索容器",
  plusTitle: () => "新建指纹容器",
  hidesNativeWebview: true,
  renderList: (ctx) => { lastCtx = ctx; return renderFpList(); },
  renderStage: (ctx) => { lastCtx = ctx; return renderFpStage(); },
  renderSplitStage: (ctx) => { lastCtx = ctx; return renderFpStage(); },
  renderRailItems: () => fpContainers.slice(0, 6).map((c) => ({
    html: `<button class="ov-rail-fp" data-ov-fp="${c.id}" title="${esc(c.name)}">${esc(c.platform.slice(0, 1))}</button>`,
  })),
  onPlusClick: (ctx) => {
    lastCtx = ctx;
    const c: FpContainer = { id: uid(), name: `容器 ${fpContainers.length + 1}`, platform: "TikTok", url: FP_PLATFORMS.TikTok, proxy: "", seed: Math.floor(Math.random() * 900000 + 100000), kernelPath: "" };
    fpContainers.unshift(c); activeFpId = c.id; save(FP_KEY, fpContainers); ctx.rerender();
  },
};

const extension: DesktopExtension = {
  id: "ovynia-creative-fingerprint",
  preservedInputIds: ["ov-login-email", "ov-login-password", "ov-login-code"],
  desktopTabs: [creativeTab, fingerprintTab],
  init: () => {
    // 启动时若已有 token，调 /me 刷新账号与积分；401 清 token 提示重登
    if (authInitStarted) return;
    authInitStarted = true;
    if (cfg.token.trim()) void refreshMe(lastCtx, false);
  },
  bindEvents: (ctx) => { lastCtx = ctx; bindOnce(); },
  // 内嵌画布在场时跳过全量重渲染，避免 iframe 被反复重载丢状态；
  // 顺带兜底触发一次免登录取码（已加载标记保证不重复取）
  patchOnSnapshot: (_prev, ctx) => {
    if (ctx.activeTab !== "ovynia-creative" || !document.getElementById("ov-board-frame")) return false;
    ensureBoardLoaded();
    return true;
  },
  commandPaletteItems: (_ctx, query) => {
    const items = [
      { label: "打开创作工作台（智能画布）", tag: "Ovynia", action: "ovynia-open-creative" },
    ];
    return query ? items.filter((i) => i.label.includes(query)) : items;
  },
  handleCommandAction: (action, _payload, ctx) => {
    lastCtx = ctx;
    if (action === "ovynia-open-creative") { ctx.setActiveTab("ovynia-creative"); return true; }
    if (action === "ovynia-new-canvas") {
      const proj = templateProject("short");
      projects.unshift(proj); activeProjectId = proj.id; persistProjects();
      ctx.setActiveTab("ovynia-creative"); ctx.rerender(); return true;
    }
    return false;
  },
};
export const extensions: DesktopExtension[] = [extension];
export default extension;
