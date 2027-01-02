// Ovynia 自研扩展：创作工作台节点画布 + 社交指纹容器入口。
// 照官方版体验自研实现，不含任何 Pro 私有代码。
// 统一账号：顶栏登录 Ovynia 网站账号（见 src/ovynia_auth.ts），
// 模型调用与智能画布免登录都走网站积分账号，失败明示不假成功。
// 指纹容器：社区版为独立容器档案（种子指纹/代理/时区/语言）+ iframe 预览；
// 内核级指纹预留 fingerprint-chromium 接口（kernelPath 配置，后续接 CDP 驱动）。
import type {
  DesktopExtension,
  DesktopExtensionContext,
  DesktopExtensionTab,
} from "../index";
import "./creative.css";
import { invoke } from "@tauri-apps/api/core";
import {
  initOvyniaAuth, isOvynia401, openOvyniaAccountModal, ovyniaApi,
  ovyniaCredits, ovyniaLoggedIn, ovyniaLogout, ovyniaRefreshMe, ovyniaToken,
  ovyniaUser, OVN_AUTH_EVENT,
} from "../../ovynia_auth";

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


let boardLoading = false;
let boardLoadPending = false;
let boardLoaded = false;
let boardLoadedEl: HTMLElement | null = null; void boardLoadedEl;
let boardSyncTimer: number | null = null;
let boardDirect = false;
let boardError = "";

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
  model?: string; // "pool"=能力池（客户账号额度）；其余为网站模型（扣积分）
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

function mkNode(type: NodeType, title: string, prompt: string, x: number, y: number): CNode {
  return {
    id: uid(), type, title, prompt, x, y,
    status: "idle", output: "", candidates: [], chosen: "", error: "",
    duration: type === "video" ? 5 : 0, ratio: "9:16", model: "ovynia",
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
/* ---------------- 能力池 ---------------- */
type PoolKind="write"|"image"|"video"|"review";
const POOL_LABEL:Record<PoolKind,string>={write:"文案",image:"生图",video:"视频",review:"视觉审阅"};
let poolPick:Partial<Record<PoolKind,string>>=load("ovynia_pool_pick",{});
let poolCursor:Partial<Record<PoolKind,number>>={};
function onlineAccounts(ctx:DesktopExtensionContext){return ctx.snapshot.accounts.filter(a=>a.authState==="authenticated");}
function pickPoolAccount(ctx:DesktopExtensionContext,kind:PoolKind){
  const list=onlineAccounts(ctx); if(!list.length) return null;
  const chosen=list.find(a=>a.uuid===poolPick[kind]); if(chosen) return chosen;
  const i=(poolCursor[kind]??0)%list.length; poolCursor[kind]=i+1; return list[i];
}
async function accountGenerate(ctx:DesktopExtensionContext,kind:PoolKind,prompt:string):Promise<string>{
  const acc=pickPoolAccount(ctx,kind);
  if(!acc) throw new Error("能力池无在线账号：请先在通讯录登录智能体账号。");
  const snap:any=await invoke("send_direct_message",{providerId:acc.providerId,uuid:acc.uuid,content:prompt});
  const chats=snap?.cueDirectChats??[];
  const chat=chats.find((c:any)=>(c.providerId??"cue")===acc.providerId&&c.accountUuid===acc.uuid);
  const msgs=chat?.messages??[];
  const last=[...msgs].reverse().find((m:any)=>m.role!=="user"&&(m.content||m.text));
  const text=String(last?.content??last?.text??"");
  if(!text) throw new Error(`已发送到账号「${acc.alias}」，回复生成中，请到该账号对话查看后把结果填回节点。`);
  return text;
}
async function ovyniaGenerate(type:"text"|"image"|"video",prompt:string,extra:Record<string,unknown>):Promise<{text?:string;url?:string}>{
  if(!ovyniaLoggedIn()) throw new Error("未登录 Ovynia 账号：请点顶栏「登录」，网站模型生成将扣积分；或把节点模型切到「能力池（客户账号）」。");
  const data=await ovyniaApi("/api/desktop/generate",{auth:true,body:{type,prompt,...extra}});
  const url=String(data.url??data.imageUrl??data.videoUrl??"");
  const text=String(data.text??data.output??"");
  if(!url&&!text) throw new Error("Ovynia 未返回结果，请查网站任务记录。");
  void ovyniaRefreshMe().catch(()=>{});
  return {text:text||undefined,url:url||undefined};
}
async function runNode(ctx: DesktopExtensionContext, p: CProject, node: CNode): Promise<void> {
  const ups = upstream(p, node);
  const upText = ups.map((u) => u.output).filter(Boolean).join("\n");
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
    } else if (node.type === "write" || node.type === "image" || node.type === "video") {
      const kind: PoolKind = node.type === "write" ? "write" : node.type;
      if (node.model === "pool") {
        // 能力池：客户绑定智能体账号额度，不扣网站积分
        const ask = node.type === "write" ? `${node.prompt}\n\n上游内容：\n${upText}`
          : node.type === "image" ? `请生成图片（画幅${node.ratio}）：${node.prompt}\n${upText}`
          : `请生成视频（画幅${node.ratio}，${node.duration}秒）：${node.prompt}\n${upText}`;
        node.output = await accountGenerate(ctx, kind, ask);
      } else {
        // 网站模型：扣 Ovynia 积分
        const r = await ovyniaGenerate(node.type === "write" ? "text" : node.type,
          `${node.prompt}\n${upText}`.trim(),
          node.type === "video" ? { duration: node.duration, ratio: node.ratio }
            : node.type === "image" ? { ratio: node.ratio } : {});
        node.output = r.url ?? r.text ?? "";
        if (r.url && node.type === "image") node.candidates = [r.url];
      }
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
          ${(n.type === "write" || n.type === "image" || n.type === "video") ? `<div class="ov-node-model">${n.model === "pool" ? "能力池（客户账号）" : "Ovynia 模型 · 扣积分"}</div>` : ""}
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
      <div class="ov-side-sub">节点画布 · 每节点选模型：网站模型扣积分 / 能力池走客户账号</div>
      <h4>能力池</h4>
      ${(Object.keys(POOL_LABEL) as PoolKind[]).map(k=>`<label class="ov-pool-row">${POOL_LABEL[k]}<select data-ov-pool="${k}"><option value="">自动选在线账号</option>${onlineAccounts(ctx).map(a=>`<option value="${a.uuid}" ${poolPick[k]===a.uuid?"selected":""}>${esc(a.alias)}（${esc(String(a.providerId))}）</option>`).join("")}</select></label>`).join("")}
      <div class="ov-empty">在线账号 ${onlineAccounts(ctx).length} 个；未指定时按顺序轮询。</div>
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
        <button class="ov-btn primary" data-ov-runall ${p ? "" : "disabled"}>运行整条工作流</button>
      </div>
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
        ${(sel.type === "write" || sel.type === "image" || sel.type === "video") ? `<label>模型<select id="ov-ins-model">
          <option value="ovynia" ${sel.model !== "pool" ? "selected" : ""}>${sel.type === "write" ? "Ovynia 文案模型" : sel.type === "image" ? "Ovynia 生图模型" : "Ovynia 视频模型"}（扣网站积分）</option>
          <option value="pool" ${sel.model === "pool" ? "selected" : ""}>能力池（客户账号 · 不扣积分）</option>
        </select></label>
        ${sel.model === "pool" ? `<label>${POOL_LABEL[sel.type === "write" ? "write" : sel.type]}账号<select data-ov-pool="${sel.type === "write" ? "write" : sel.type}"><option value="">自动选在线账号</option>${onlineAccounts(ctx).map(a=>`<option value="${a.uuid}" ${(poolPick as Record<string,string|undefined>)[sel.type === "write" ? "write" : sel.type]===a.uuid?"selected":""}>${esc(a.alias)}（${esc(String(a.providerId))}）</option>`).join("")}</select></label>` : ""}` : ""}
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
      "[data-[data-ov-plugin-page],[data-ov-plugin-toggle],[data-ov-plugin-uninstall],[data-ov-plugin-install],[data-ov-plugin-import],[data-ov-ms-count],[data-ov-board-reload],[data-ov-board-direct],[data-ov-auth-open],[data-ov-auth-refresh],[data-ov-auth-logout],[data-ov-tpl],[data-ov-proj],[data-ov-proj-del],[data-ov-add],[data-ov-node],[data-ov-port-out],[data-ov-port-in],[data-ov-edge],[data-ov-run],[data-ov-runall],[data-ov-del],[data-ov-zoom],[data-ov-choose],[data-ov-fp],[data-ov-fp-add],[data-ov-fp-save],[data-ov-fp-del],[data-ov-fp-seed]"
    );
    if (!el) return;
    const p = activeProject();
    const rerender = () => ctx.rerender();
    if (el.dataset.ovMsCount) { msCount=Number(el.dataset.ovMsCount)===4?4:2; save("ovynia_ms_count",msCount); rerender(); return; }
    if (el.dataset.ovPluginPage) { pluginPage = el.dataset.ovPluginPage as typeof pluginPage; pluginMsg = ""; rerender(); return; }
    if (el.dataset.ovPluginToggle) { const pl = ovPlugins.find((x) => x.id === el.dataset.ovPluginToggle); if (pl) { pl.enabled = !pl.enabled; save(PLUGIN_KEY, ovPlugins); pluginMsg = `插件「${pl.name}」已${pl.enabled ? "启用" : "停用"}`; } rerender(); return; }
    if (el.dataset.ovPluginUninstall) { ovPlugins = ovPlugins.filter((x) => x.id !== el.dataset.ovPluginUninstall); save(PLUGIN_KEY, ovPlugins); pluginMsg = "插件已卸载"; rerender(); return; }
    if (el.dataset.ovPluginInstall) { const pl = PLUGIN_MARKET.find((x) => x.id === el.dataset.ovPluginInstall); if (pl && !ovPlugins.some((x) => x.id === pl.id)) { ovPlugins.push({ ...pl, enabled: true }); save(PLUGIN_KEY, ovPlugins); pluginMsg = `插件「${pl.name}」已安装`; } rerender(); return; }
    if (el.hasAttribute("data-ov-plugin-import")) {
      try {
        const raw = (document.getElementById("ov-plugin-manifest") as HTMLTextAreaElement)?.value || "";
        const m = JSON.parse(raw) as Record<string, unknown>;
        const id = String(m.id ?? ""), name = String(m.name ?? ""), version = String(m.version ?? "");
        if (!id || !name || !version) throw new Error("manifest 缺少 id / name / version 字段");
        if (ovPlugins.some((x) => x.id === id)) throw new Error("该插件已安装");
        ovPlugins.push({ id, name, version, desc: String(m.desc ?? ""), mode: String(m.mode ?? "网页插件"), enabled: true });
        save(PLUGIN_KEY, ovPlugins); pluginPage = "installed"; pluginMsg = `插件「${name}」导入成功`;
      } catch (e) { pluginMsg = `导入失败：${e instanceof Error ? e.message : String(e)}`; }
      rerender(); return;
    }
    if (el.hasAttribute("data-ov-board-reload")) { refreshBoard(ctx); return; }
    if (el.hasAttribute("data-ov-board-direct")) { openBoardDirect(); return; }
    if (el.hasAttribute("data-ov-auth-open")) { openOvyniaAccountModal(); return; }
    if (el.hasAttribute("data-ov-auth-refresh")) { void ovyniaRefreshMe().then(() => syncAuthDom()).catch((e) => ctx.showToast(`刷新失败：${e instanceof Error ? e.message : String(e)}`)); return; }
    if (el.hasAttribute("data-ov-auth-logout")) { ovyniaLogout(); return; }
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
  document.addEventListener("change", (ev) => {
    if ((ev.target as HTMLElement).id === "ov-ins-model") {
      const p = activeProject(); const n = p?.nodes.find((x) => x.id === selectedNodeId);
      if (n) { n.model = (ev.target as HTMLSelectElement).value; persistProjects(); lastCtx?.rerender(); }
      return;
    }
    const sel=(ev.target as HTMLElement).closest<HTMLSelectElement>("[data-ov-pool]");
    if(sel){ poolPick[sel.dataset.ovPool as PoolKind]=sel.value||undefined; save("ovynia_pool_pick",poolPick); lastCtx?.showToast("能力池已更新"); return; }
    const ms=(ev.target as HTMLElement).closest<HTMLSelectElement>("[data-ov-ms-cell]");
    if(ms){ msCells[Number(ms.dataset.ovMsCell)]=ms.value; save("ovynia_ms_cells",msCells); lastCtx?.rerender(); }
  });
  document.addEventListener("input", (ev) => {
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
  if (!ovyniaLoggedIn()) {
    return `<button class="ov-btn primary" data-ov-auth-open>登录 Ovynia 账号</button>`;
  }
  const who = ovyniaUser()?.email || ovyniaUser()?.name || "已登录";
  const credits = ovyniaCredits();
  return `<span class="ov-auth-who" title="${esc(who)}">${esc(who)}</span>
    <span class="ov-auth-credits">${credits === null ? "积分加载中…" : `积分 ${credits.toLocaleString("zh-CN")}`}</span>
    <button class="ov-btn" data-ov-auth-refresh>刷新</button>
    <button class="ov-btn" data-ov-auth-logout>退出</button>`;
}
function renderBoardNotice(): string {
  if (boardLoading) return `<div class="ov-board-notice">正在免登录打开智能画布…</div>`;
  if (boardError) {
    return `<div class="ov-board-notice error"><span>${esc(boardError)}</span>
      ${ovyniaLoggedIn() ? `<button class="ov-btn" data-ov-board-reload>重试</button>` : ""}
      <button class="ov-btn" data-ov-board-direct>直接打开画布</button></div>`;
  }
  if (!ovyniaLoggedIn() && !boardDirect) {
    return `<div class="ov-board-notice"><span>请点顶栏「登录」用 Ovynia 网站账号登录，登录后智能画布自动免登录打开。</span>
      <button class="ov-btn primary" data-ov-auth-open>登录 Ovynia 账号</button>
      <button class="ov-btn" data-ov-board-direct>直接打开画布</button></div>`;
  }
  return "";
}
// 局部更新账号区/提示条，不触碰 iframe。
function syncAuthDom() {
  const area = document.getElementById("ov-auth-area");
  if (area) area.innerHTML = renderAuthArea();
  const notice = document.getElementById("ov-board-notice-wrap");
  if (notice) notice.innerHTML = renderBoardNotice();
}
function boardFrame(): HTMLElement | null {
  return document.getElementById("ov-board-frame");
}
function boardRect() {
  const el = boardFrame(); if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}
async function showBoardNative(url: string) {
  const rect = boardRect(); if (!rect) throw new Error("画布区域未就绪");
  await invoke("ovynia_board_show", { url, ...rect });
  startBoardSync();
}
function hideBoardNative() { void invoke("ovynia_board_hide").catch(() => {}); }
let boardLastRect = "";
let boardSyncTick = 0;
function startBoardSync() {
  if (boardSyncTimer !== null) return;
  boardSyncTimer = window.setInterval(() => {
    const el = boardFrame();
    if (el && !boardLoaded && !boardLoading && !boardError && ovyniaLoggedIn()) ensureBoardLoaded();
    const modalOpen = !!document.querySelector(".ov-auth-modal, [data-ov-auth-modal]");
    if (!el || modalOpen || document.visibilityState === "hidden") { boardLastRect = ""; hideBoardNative(); return; }
    const rect = boardRect(); if (!rect || rect.width < 50 || rect.height < 50) { boardLastRect = ""; hideBoardNative(); return; }
    // 位置没变不反复 set_position/set_size（WKWebView 会闪黑重绘）；
    // 每约 3 秒心跳一次 bounds，bounds 侧会 show，兜底恢复被误隐藏的画布。
    const key = [rect.x, rect.y, rect.width, rect.height].map((n) => Math.round(n)).join(",");
    boardSyncTick += 1;
    if (key === boardLastRect && boardSyncTick % 10 !== 0) return;
    boardLastRect = key;
    void invoke("ovynia_board_bounds", rect).catch(() => {});
  }, 300);
}

async function loadBoardViaCode(force: boolean): Promise<void> {
  const token = ovyniaToken();
  if (!token) return;
  if (boardLoading) { boardLoadPending = true; return; }
  if (!force && boardError) return; // 失败后等手动刷新重试，避免快照反复取码
  const frame = boardFrame();
  if (!frame) { boardLoaded = false; return; } // 画布不在场，下次渲染再取码
  if (!force && boardLoaded) { // 已加载：只恢复显示，不重取码不重导航（切板块来回不白屏）
    boardLoadedEl = frame; startBoardSync();
    const r = boardRect(); if (r) void invoke("ovynia_board_bounds", r).catch(() => {});
    return;
  }
  boardLoading = true;
  boardError = "";
  syncAuthDom();
  try {
    const data = await ovyniaApi("/api/desktop/canvas-code", { auth: true, body: {} });
    if (ovyniaToken() !== token) return;
    const url = String(data.url ?? "");
    if (!url) throw new Error("Ovynia 未返回画布免登录地址，请点「刷新画布」重试。");
    const cur = boardFrame();
    boardLoaded = true;
    boardDirect = false;
    if (cur) {
      boardLoadedEl = cur;
      await showBoardNative(url);
    } else {
      boardLoadedEl = null;
      boardLoaded = false;
    }
  } catch (e) {
    if (ovyniaToken() !== token) return;
    boardLoaded = false;
    boardLoadedEl = null;
    if (isOvynia401(e)) {
      ovyniaLogout();
      hideBoardNative();
      boardError = "";
      lastCtx?.showToast("登录已过期，请点顶栏重新登录 Ovynia 账号");
      syncAuthDom();
    } else {
      boardError = "画布打开失败，请点重试；仍失败请重启软件后重试。"; console.error(e);
    }
  } finally {
    boardLoading = false;
    syncAuthDom();
    if (boardLoadPending) {
      boardLoadPending = false;
      if (ovyniaLoggedIn() && ovyniaToken() !== token) void loadBoardViaCode(true);
    }
  }
}
function ensureBoardLoaded() {
  if (ovyniaLoggedIn()) void loadBoardViaCode(false);
}
function openBoardDirect() {
  boardDirect = true;
  boardLoaded = false;
  boardLoadedEl = null;
  boardError = "";
  void showBoardNative(BOARD_URL).catch((e) => { boardError = String(e); syncAuthDom(); });
  syncAuthDom();
}
function refreshBoard(ctx: DesktopExtensionContext) {
  if (ovyniaLoggedIn()) {
    void loadBoardViaCode(true); // 刷新走 canvas-code 重取一次性 URL
  } else if (boardDirect) {
    void showBoardNative(BOARD_URL).catch(() => {});
  } else {
    openOvyniaAccountModal();
    ctx.showToast("请先登录 Ovynia 账号，或点「直接打开画布」");
  }
}

function renderBoardEmbed(ctx: DesktopExtensionContext): string {
  void ctx;
  queueMicrotask(() => { startBoardSync(); ensureBoardLoaded(); });
  // 画布全幅：上方只留一条细栏，不再放能力池大面板挤压画布。
  // 能力池在创作工作台文案/图片/视频节点的模型选择里（客户账号额度）；
  // 智能画布内生成走网站模型扣积分。
  return `<div class="ov-board">
    <div class="ov-board-bar">
      <b>智能画布</b><span>顶栏登录后自动免登录打开 · 画布内生成扣网站积分</span>
      <span class="ov-toolbar-sp"></span>
      <span class="ov-auth-area" id="ov-auth-area">${renderAuthArea()}</span>
      <button class="ov-btn" data-ov-board-reload>刷新画布</button>
    </div>
    <div id="ov-board-notice-wrap">${renderBoardNotice()}</div>
    <div id="ov-board-frame" class="ov-board-frame"></div>
  </div>`;
}

let msCount:2|4=load("ovynia_ms_count",2);
let msCells:string[]=load("ovynia_ms_cells",["","","",""]);
function renderMultiscreen(ctx:DesktopExtensionContext):string{
  const accs=ctx.snapshot.accounts;
  const cell=(i:number)=>{
    const a=accs.find(x=>x.uuid===msCells[i]);
    return `<div class="ov-ms-cell"><select data-ov-ms-cell="${i}"><option value="">选择账号/群聊</option>
      ${accs.map(x=>`<option value="${x.uuid}" ${msCells[i]===x.uuid?"selected":""}>${esc(x.alias)}（${esc(String(x.providerId))}）</option>`).join("")}
      ${ctx.snapshot.groupChats.map(g=>`<option value="group:${g.id}" ${msCells[i]==="group:"+g.id?"selected":""}>群聊·${esc((g as any).name??g.id)}</option>`).join("")}</select>
      <div class="ov-ms-body">${a?`<b>${esc(a.alias)}</b><div>状态：${a.authState==="authenticated"?"在线":"未登录"}</div><div>${esc(a.quotaText??"")}</div><div class="ov-empty">在左侧通讯录打开该账号即可同屏对照操作；分屏格保留选择。</div>`:`<div class="ov-empty">未选择</div>`}</div></div>`;
  };
  return `<div class="ov-board"><div class="ov-board-bar"><b>多屏工作台</b><span>${msCount} 分屏</span><span class="ov-toolbar-sp"></span>
    <button class="ov-btn" data-ov-ms-count="2">2 分屏</button><button class="ov-btn" data-ov-ms-count="4">4 分屏</button></div>
    <div class="ov-ms-grid cols-${msCount===2?2:2}">${Array.from({length:msCount},(_,i)=>cell(i)).join("")}</div></div>`;
}
const creativeTab: DesktopExtensionTab = {
  id: "ovynia-creative",
  label: () => "创作工作台",
  searchPlaceholder: () => "搜索画布项目",
  plusTitle: () => "新建短片画布",
  hidesNativeWebview: true,
  fullWidthStage: true,
  renderList: () => "",
  renderStage: (ctx) => { lastCtx = ctx; hideBoardNative(); return renderCreative(ctx); },
  onSelect: (ctx) => { lastCtx = ctx; hideBoardNative(); },
  onPlusClick: (ctx) => { lastCtx = ctx; const proj=templateProject("short"); projects.unshift(proj); activeProjectId=proj.id; persistProjects(); ctx.rerender(); },
};
const boardTab: DesktopExtensionTab = {
  id: "ovynia-board",
  label: () => "智能画布",
  searchPlaceholder: () => "搜索画布项目",
  plusTitle: () => "刷新智能画布",
  hidesNativeWebview: true,
  fullWidthStage: true,
  renderList: () => "",
  renderStage: (ctx) => { lastCtx = ctx; return renderBoardEmbed(ctx); },
  onSelect: (ctx) => { lastCtx = ctx; queueMicrotask(ensureBoardLoaded); },
  onPlusClick: (ctx) => { lastCtx = ctx; refreshBoard(ctx); },
};
const multiscreenTab: DesktopExtensionTab = {
  id: "ovynia-multiscreen",
  label: () => "多屏工作台",
  searchPlaceholder: () => "搜索账号",
  plusTitle: () => "切换分屏",
  hidesNativeWebview: true,
  fullWidthStage: true,
  renderList: () => "",
  renderStage: (ctx) => { lastCtx = ctx; hideBoardNative(); return renderMultiscreen(ctx); },
  onSelect: (ctx) => { lastCtx = ctx; hideBoardNative(); },
  onPlusClick: (ctx) => { lastCtx = ctx; msCount=msCount===2?4:2; save("ovynia_ms_count",msCount); ctx.rerender(); },
};

/* ---------------- 插件（自研最小版） ----------------
   官方插件运行时为 Pro 私有注入，社区版无 bridge、入口不显示。
   这里自研插件板块：已安装/市场/导入三页，导入校验 manifest 并登记，
   启停/卸载本地管理；协议沙箱执行为后续，界面明示不假装已运行。 */
interface OvPlugin { id: string; name: string; version: string; desc: string; mode: string; enabled: boolean; builtin?: boolean }
const PLUGIN_KEY = "ovynia_plugins_v1";
let ovPlugins: OvPlugin[] = load(PLUGIN_KEY, [
  { id: "community.gemini_pro", name: "Gemini · Google", version: "1.0.0", desc: "【实验性】Gemini 协议直连插件，需配合指纹浏览器隔离登录，建议仅使用谷歌小号测试体验", mode: "原生协议 · 仅指纹浏览器", enabled: true, builtin: true },
]);
let pluginPage: "installed" | "market" | "import" = "installed";
let pluginMsg = "";
const PLUGIN_MARKET: OvPlugin[] = [
  { id: "community.gemini_pro", name: "Gemini · Google", version: "1.0.0", desc: "Gemini 协议直连，需指纹浏览器隔离登录", mode: "原生协议", enabled: false, builtin: true },
];
function renderPlugins(): string {
  const pageBtn = (k: typeof pluginPage, label: string) =>
    `<button class="ov-btn ${pluginPage === k ? "primary" : ""}" data-ov-plugin-page="${k}">${label}</button>`;
  let body = "";
  if (pluginPage === "installed") {
    body = ovPlugins.map((pl) => `<div class="ov-inspector">
      <b>${esc(pl.name)}</b> <span class="ov-tag">v${esc(pl.version)}</span> <span class="ov-tag">${esc(pl.mode)}</span>
      <div>${esc(pl.desc)}</div><div class="ov-empty">ID: ${esc(pl.id)} · ${pl.enabled ? "已启用" : "已停用"}</div>
      <button class="ov-btn" data-ov-plugin-toggle="${esc(pl.id)}">${pl.enabled ? "停用" : "启用"}</button>
      ${pl.builtin ? "" : `<button class="ov-btn danger" data-ov-plugin-uninstall="${esc(pl.id)}">卸载</button>`}
    </div>`).join("") || `<div class="ov-empty">暂无已安装插件</div>`;
  } else if (pluginPage === "market") {
    body = PLUGIN_MARKET.map((pl) => {
      const installed = ovPlugins.some((x) => x.id === pl.id);
      return `<div class="ov-inspector"><b>${esc(pl.name)}</b> <span class="ov-tag">v${esc(pl.version)}</span>
        <div>${esc(pl.desc)}</div>
        <button class="ov-btn" ${installed ? "disabled" : `data-ov-plugin-install="${esc(pl.id)}"`}>${installed ? "已安装" : "安装"}</button></div>`;
    }).join("") + `<div class="ov-empty">更多插件陆续上架；也可到「导入与开发」导入插件包。</div>`;
  } else {
    body = `<div class="ov-inspector">
      <div>导入插件 manifest（JSON，需含 id / name / version 字段），校验通过后登记到已安装列表。</div>
      <textarea id="ov-plugin-manifest" rows="6" placeholder='{"id":"my.plugin","name":"我的插件","version":"0.1.0","desc":"说明","mode":"网页插件"}'></textarea>
      <button class="ov-btn primary" data-ov-plugin-import>导入插件</button>
      <div class="ov-empty">协议沙箱运行时为后续版本；当前导入先登记管理，不执行第三方代码。</div>
    </div>`;
  }
  return `<div class="ov-board"><div class="ov-board-bar"><b>🧩 AI 平台插件</b>
    <span>网页插件可打开 AI 网站，协议插件可接入单聊和群聊</span><span class="ov-toolbar-sp"></span>
    ${pageBtn("installed", `已安装 (${ovPlugins.length})`)}${pageBtn("market", "插件市场")}${pageBtn("import", "导入与开发")}</div>
    ${pluginMsg ? `<div class="ov-board-notice"><span>${esc(pluginMsg)}</span></div>` : ""}
    ${body}</div>`;
}
const pluginsTab: DesktopExtensionTab = {
  id: "ovynia-plugins",
  label: () => "🧩 插件",
  searchPlaceholder: () => "搜索插件",
  plusTitle: () => "导入插件",
  hidesNativeWebview: true,
  fullWidthStage: true,
  renderList: () => "",
  renderStage: (ctx) => { lastCtx = ctx; hideBoardNative(); return renderPlugins(); },
  onSelect: (ctx) => { lastCtx = ctx; hideBoardNative(); },
  onPlusClick: (ctx) => { lastCtx = ctx; pluginPage = "import"; ctx.rerender(); },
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
  desktopTabs: [creativeTab, boardTab, multiscreenTab, pluginsTab, fingerprintTab],
  init: () => {
    initOvyniaAuth();
    window.addEventListener(OVN_AUTH_EVENT, () => {
      boardError = ""; boardLoaded = false; boardLoadedEl = null; boardDirect = false;
      syncAuthDom();
      if (ovyniaLoggedIn()) void loadBoardViaCode(true);
      else hideBoardNative();
    });
  },
  bindEvents: (ctx) => { lastCtx = ctx; bindOnce(); },
  // 内嵌画布在场时跳过全量重渲染，避免 iframe 被反复重载丢状态；
  // 顺带兜底触发一次免登录取码（已加载标记保证不重复取）
  patchOnSnapshot: (_prev, ctx) => {
    if (ctx.activeTab !== "ovynia-board" || !document.getElementById("ov-board-frame")) { hideBoardNative(); return false; }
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
