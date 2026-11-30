// Telegram activity bot. Tells one person what other users did in the app.
//
// Callers (all POST):
//   * The database: the trigger on activity_logs and two pg_cron jobs send
//       { "action": "instant", "log_id": 123 }   one important event, right away
//       { "action": "digest" }                   everything else since the last digest
//       { "action": "daily" }                    today's summary
//     with the header `x-bot-secret`.
//   * You, once after deploying: { "action": "setup" } registers the Telegram
//     webhook and the command menu, { "action": "test" } sends a hello.
//   * Telegram itself, for the commands /start, /summary and /help, with the
//     header `x-telegram-bot-api-secret-token` (set by "setup").
//
// Secrets (supabase secrets set ...):
//   TELEGRAM_BOT_TOKEN   from @BotFather
//   TELEGRAM_BOT_SECRET  one random string shared with the database and Telegram
//   TELEGRAM_CHAT_ID     the chat that receives everything (send /start to find it)
//
// Only that one chat is ever written to or obeyed. Everything the bot reports
// comes from SQL functions in the daily_report_shipyard schema (see the
// 20261130100000 migration), which also decide who is left out.

import { createClient } from "npm:@supabase/supabase-js@2";

const SCHEMA = "daily_report_shipyard";
const TIME_ZONE = "Asia/Jakarta"; // WIB, UTC+7, no daylight saving
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MESSAGE_LIMIT = 3900; // Telegram's cap is 4096 characters

// deno-lint-ignore no-explicit-any
type Admin = any;

interface CountRow {
  user_id: number | null;
  user_name: string | null;
  role: string | null;
  table_name: string;
  action: string;
  n: number;
}

interface EventRow {
  created_at: string;
  user_name: string | null;
  role: string | null;
  table_name: string;
  action: string;
  description: string | null;
  total: number;
}

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function config() {
  return {
    url: Deno.env.get("SUPABASE_URL") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    token: Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "",
    secret: Deno.env.get("TELEGRAM_BOT_SECRET") ?? "",
    chatId: Deno.env.get("TELEGRAM_CHAT_ID") ?? "",
  };
}

function adminClient(url: string, serviceKey: string): Admin {
  return createClient(url, serviceKey, {
    db: { schema: SCHEMA },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------

interface TelegramReply {
  ok: boolean;
  description?: string;
  parameters?: { retry_after?: number };
  // deno-lint-ignore no-explicit-any
  result?: any;
}

// The token is part of the URL, so nothing here logs the URL or the request.
async function telegram(
  token: string,
  method: string,
  payload: Record<string, unknown>,
  attempt = 0,
): Promise<TelegramReply> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body: TelegramReply = await res
    .json()
    .catch(() => ({ ok: false, description: `HTTP ${res.status}` }));

  // Telegram allows about one message a second to a chat; a burst of instant
  // pings can trip that. Wait as long as it asks and try again.
  if (res.status === 429 && attempt < 3) {
    const wait = Math.min(body.parameters?.retry_after ?? 1, 15);
    await sleep(wait * 1000 + 250);
    return telegram(token, method, payload, attempt + 1);
  }
  return body;
}

// Blocks are kept whole; a message is cut between blocks, never inside one.
function chunk(blocks: string[]): string[] {
  const out: string[] = [];
  let current = "";
  for (const block of blocks) {
    const next = current ? `${current}\n\n${block}` : block;
    if (next.length > MESSAGE_LIMIT && current) {
      out.push(current);
      current = block;
    } else {
      current = next;
    }
  }
  if (current) out.push(current);
  return out;
}

async function send(cfg: ReturnType<typeof config>, chatId: string, blocks: string[]): Promise<void> {
  for (const text of chunk(blocks)) {
    const reply = await telegram(cfg.token, "sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    if (!reply.ok) throw new Error(`Telegram refused the message: ${reply.description ?? "unknown error"}`);
  }
}

// ---------------------------------------------------------------------------
// Wording and time
// ---------------------------------------------------------------------------

// [singular, plural] for each table the app logs.
const NOUNS: Record<string, [string, string]> = {
  material_control: ["material control entry", "material control entries"],
  material_lists: ["master material", "master materials"],
  bastp_work_details: ["BASTP work line", "BASTP work lines"],
  bastp: ["BASTP", "BASTPs"],
  invoice_details: ["invoice", "invoices"],
  work_details: ["work detail", "work details"],
  work_order: ["work order", "work orders"],
  work_progress: ["progress report", "progress reports"],
  work_verification: ["verification", "verifications"],
  projects: ["project", "projects"],
  vessel_readiness_forms: ["readiness form", "readiness forms"],
  docking_plans: ["docking plan", "docking plans"],
  docking_plan_work_orders: ["plan work order", "plan work orders"],
  docking_plan_work_details: ["plan work detail", "plan work details"],
};

const VERBS: Record<string, string> = { create: "added", update: "updated", delete: "deleted" };
const ICONS: Record<string, string> = { create: "➕", update: "✏️", delete: "🗑" };

function countPhrase(table: string, action: string, n: number): string {
  const fallback = table.replace(/_/g, " ");
  const [one, many] = NOUNS[table] ?? [fallback, fallback];
  return `${n} ${n === 1 ? one : many} ${VERBS[action] ?? action}`;
}

const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const dateFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const fmtTime = (d: Date | string) => timeFmt.format(new Date(d));
const fmtDate = (d: Date) => dateFmt.format(d);

// The instant WIB's calendar day started.
function wibDayStart(now: Date): Date {
  const shifted = new Date(now.getTime() + WIB_OFFSET_MS);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - WIB_OFFSET_MS);
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

interface UserGroup {
  name: string;
  role: string | null;
  total: number;
  rows: CountRow[];
}

function groupByUser(rows: CountRow[]): UserGroup[] {
  const groups = new Map<string, UserGroup>();
  for (const row of rows) {
    const key = row.user_id != null ? `id:${row.user_id}` : `name:${row.user_name ?? "?"}`;
    let group = groups.get(key);
    if (!group) {
      group = { name: row.user_name ?? "Unknown user", role: row.role, total: 0, rows: [] };
      groups.set(key, group);
    }
    group.total += row.n;
    group.rows.push(row);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

function userBlock(group: UserGroup, maxPhrases = 6): string {
  const phrases = group.rows
    .slice()
    .sort((a, b) => b.n - a.n)
    .map((r) => countPhrase(r.table_name, r.action, r.n));
  const shown = phrases.slice(0, maxPhrases);
  if (phrases.length > maxPhrases) shown.push(`${phrases.length - maxPhrases} more kinds`);
  const role = group.role ? ` (${esc(group.role)})` : "";
  const noun = group.total === 1 ? "action" : "actions";
  return `<b>${esc(group.name)}</b>${role} · ${group.total} ${noun}\n${esc(shown.join(", "))}`;
}

async function eventBlock(admin: Admin, logId: number): Promise<string | null> {
  const { data: log, error } = await admin
    .from("activity_logs")
    .select("id, created_at, user_id, user_name, table_name, action, record_id, description")
    .eq("id", logId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(`Couldn't read activity log ${logId}: ${error.message}`);
  if (!log) return null;

  let role: string | null = null;
  if (log.user_id != null) {
    const { data: profile } = await admin.from("profiles").select("role").eq("id", log.user_id).maybeSingle();
    role = profile?.role ?? null;
  }

  const what =
    log.description ?? `${VERBS[log.action] ?? log.action} ${log.table_name.replace(/_/g, " ")} #${log.record_id}`;
  const who = `<b>${esc(log.user_name ?? "Unknown user")}</b>${role ? ` (${esc(role)})` : ""}`;
  return `${ICONS[log.action] ?? "•"} ${who}\n${esc(clip(what, 500))}\n<i>${fmtTime(log.created_at)} WIB</i>`;
}

async function digestBlocks(admin: Admin): Promise<{ blocks: string[]; maxId: number } | null> {
  const { data, error } = await admin.rpc("telegram_pending_digest");
  if (error) throw new Error(`telegram_pending_digest failed: ${error.message}`);
  const rows = (data ?? []) as (CountRow & { max_id: number; first_at: string; last_at: string })[];
  if (rows.length === 0) return null;

  const groups = groupByUser(rows);
  const total = groups.reduce((sum, g) => sum + g.total, 0);
  const first = fmtTime(rows[0].first_at);
  const last = fmtTime(rows[0].last_at);
  const window = first === last ? `${first} WIB` : `${first} to ${last} WIB`;

  const blocks = [`<b>Activity</b> · ${window} · ${total} ${total === 1 ? "action" : "actions"}`];
  for (const group of groups) blocks.push(userBlock(group));
  return { blocks, maxId: rows[0].max_id };
}

async function dailyBlocks(admin: Admin, now: Date): Promise<string[]> {
  const from = wibDayStart(now);
  const [today, yesterday, events] = await Promise.all([
    admin.rpc("telegram_activity_counts", { p_from: from.toISOString(), p_to: now.toISOString() }),
    admin.rpc("telegram_activity_counts", {
      p_from: new Date(from.getTime() - DAY_MS).toISOString(),
      p_to: new Date(now.getTime() - DAY_MS).toISOString(),
    }),
    admin.rpc("telegram_important_events", { p_from: from.toISOString(), p_to: now.toISOString(), p_limit: 30 }),
  ]);
  for (const result of [today, yesterday, events]) {
    if (result.error) throw new Error(`Summary query failed: ${result.error.message}`);
  }

  const rows = (today.data ?? []) as CountRow[];
  const before = ((yesterday.data ?? []) as CountRow[]).reduce((sum, r) => sum + r.n, 0);
  const header = `<b>Daily summary</b> · ${fmtDate(now)}, until ${fmtTime(now)} WIB`;

  if (rows.length === 0) {
    return [header, `No activity from other users today. (Same time yesterday: ${before}.)`];
  }

  const groups = groupByUser(rows);
  const total = groups.reduce((sum, g) => sum + g.total, 0);
  const blocks = [
    `${header}\n${total} actions from ${groups.length} ${groups.length === 1 ? "user" : "users"} (same time yesterday: ${before})`,
  ];

  const MAX_USERS = 15;
  for (const group of groups.slice(0, MAX_USERS)) blocks.push(userBlock(group));
  if (groups.length > MAX_USERS) {
    const rest = groups.slice(MAX_USERS);
    blocks.push(`${rest.length} more users with ${rest.reduce((sum, g) => sum + g.total, 0)} actions`);
  }

  const list = (events.data ?? []) as EventRow[];
  if (list.length > 0) {
    const lines = list.map((e) => {
      const who = esc(e.user_name ?? "Unknown user");
      const what = esc(clip(e.description ?? `${e.action} ${e.table_name.replace(/_/g, " ")}`, 140));
      return `${fmtTime(e.created_at)} · ${who}: ${what}`;
    });
    const extra = Number(list[0].total) - list.length;
    if (extra > 0) lines.push(`…and ${extra} more`);
    blocks.push(`<b>Key events</b> (${list[0].total})\n${lines.join("\n")}`);
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// What the database and the operator ask for
// ---------------------------------------------------------------------------

async function handleAction(
  cfg: ReturnType<typeof config>,
  admin: Admin,
  body: { action?: string; log_id?: number },
): Promise<Record<string, unknown>> {
  switch (body.action) {
    case "instant": {
      if (!cfg.chatId) throw new Error("TELEGRAM_CHAT_ID is not set");
      if (typeof body.log_id !== "number") throw new Error("log_id is required");
      const block = await eventBlock(admin, body.log_id);
      if (!block) return { sent: false, reason: "log row not found" };
      await send(cfg, cfg.chatId, [block]);
      return { sent: true };
    }

    case "digest": {
      if (!cfg.chatId) throw new Error("TELEGRAM_CHAT_ID is not set");
      const digest = await digestBlocks(admin);
      if (!digest) return { sent: false, reason: "nothing new" };
      await send(cfg, cfg.chatId, digest.blocks);
      // Only after Telegram accepted it, so a failed send is retried next run.
      const { error } = await admin.rpc("telegram_advance_digest", { p_id: digest.maxId });
      if (error) throw new Error(`telegram_advance_digest failed: ${error.message}`);
      return { sent: true };
    }

    case "daily": {
      if (!cfg.chatId) throw new Error("TELEGRAM_CHAT_ID is not set");
      await send(cfg, cfg.chatId, await dailyBlocks(admin, new Date()));
      return { sent: true };
    }

    case "setup": {
      const webhook = await telegram(cfg.token, "setWebhook", {
        url: `${cfg.url}/functions/v1/telegram-activity-bot`,
        secret_token: cfg.secret,
        allowed_updates: ["message"],
        drop_pending_updates: true,
      });
      const commands = await telegram(cfg.token, "setMyCommands", {
        commands: [
          { command: "summary", description: "Today's activity so far" },
          { command: "help", description: "What this bot does" },
        ],
      });
      return { webhook: webhook.ok ? "ok" : webhook.description, commands: commands.ok ? "ok" : commands.description };
    }

    case "status": {
      // Says whether the stored token works and what is wrong with it if not,
      // without ever returning the token itself.
      const me = await telegram(cfg.token, "getMe", {});
      const webhook = me.ok ? await telegram(cfg.token, "getWebhookInfo", {}) : null;
      return {
        token: {
          works: me.ok,
          botUsername: me.ok ? me.result?.username : undefined,
          telegramSays: me.ok ? undefined : me.description,
          length: cfg.token.length,
          looksLikeBotFatherToken: /^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(cfg.token),
          hasWhitespace: /\s/.test(cfg.token),
          hasQuotes: /["']/.test(cfg.token),
          hasAngleBrackets: /[<>]/.test(cfg.token),
        },
        chatIdSet: cfg.chatId !== "",
        webhookRegistered: webhook?.ok ? Boolean(webhook.result?.url) : null,
        webhookLastError: webhook?.ok ? webhook.result?.last_error_message ?? null : null,
      };
    }

    case "test": {
      if (!cfg.chatId) throw new Error("TELEGRAM_CHAT_ID is not set");
      await send(cfg, cfg.chatId, ["<b>Shipyard activity bot</b> is connected. You will get important events straight away, a digest every 10 minutes when there is activity, and a summary every day at 16:00 WIB."]);
      return { sent: true };
    }

    default:
      throw new Error("Unknown action");
  }
}

// ---------------------------------------------------------------------------
// Messages people type to the bot
// ---------------------------------------------------------------------------

const HELP = [
  "<b>Shipyard activity bot</b>",
  "Reports what other users do in the shipyard app (your own account is left out).",
  "• Important events (approvals, deletions, new work orders, BASTPs, invoices, plans) arrive straight away.\n• Everything else is grouped into a digest every 10 minutes, only when something happened.\n• A daily summary arrives at 16:00 WIB.",
  "/summary: today's activity so far",
];

async function handleTelegramUpdate(cfg: ReturnType<typeof config>, admin: Admin, update: unknown): Promise<void> {
  // deno-lint-ignore no-explicit-any
  const message = (update as any)?.message;
  const chatId = message?.chat?.id != null ? String(message.chat.id) : "";
  const text = typeof message?.text === "string" ? message.text : "";
  if (!chatId || !text.startsWith("/")) return;

  const command = text.split(/[\s@]/)[0].toLowerCase();
  const isOwner = cfg.chatId !== "" && chatId === cfg.chatId;

  if (command === "/start" || command === "/id") {
    if (isOwner) {
      await send(cfg, chatId, [...HELP]);
    } else if (cfg.chatId === "") {
      // First contact, before TELEGRAM_CHAT_ID exists: all this reveals is the
      // sender's own chat id, which is what the operator needs to configure.
      await send(cfg, chatId, [
        `Your chat id is <code>${esc(chatId)}</code>.`,
        "Set it with <code>supabase secrets set TELEGRAM_CHAT_ID=" + esc(chatId) + "</code> to start receiving reports here.",
      ]);
    } else {
      await send(cfg, chatId, ["This bot is private."]);
    }
    return;
  }

  // Everything else is for the configured chat only; anyone else is ignored.
  if (!isOwner) return;

  if (command === "/summary") {
    await send(cfg, chatId, await dailyBlocks(admin, new Date()));
  } else if (command === "/help") {
    await send(cfg, chatId, [...HELP]);
  }
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Only POST is supported" }, 405);

  const cfg = config();
  if (!cfg.url || !cfg.serviceKey || !cfg.token || !cfg.secret) {
    console.error("telegram-activity-bot: missing configuration");
    return json({ error: "Not configured" }, 500);
  }
  const admin = adminClient(cfg.url, cfg.serviceKey);

  const fromTelegram = req.headers.get("x-telegram-bot-api-secret-token");
  const fromDatabase = req.headers.get("x-bot-secret");

  // Telegram retries anything that isn't a 200, so a webhook call always ends in
  // one; failures are logged here instead.
  if (fromTelegram && safeEqual(fromTelegram, cfg.secret)) {
    try {
      await handleTelegramUpdate(cfg, admin, await req.json());
    } catch (error) {
      console.error("telegram-activity-bot: webhook failed:", error instanceof Error ? error.message : error);
    }
    return json({ ok: true });
  }

  if (fromDatabase && safeEqual(fromDatabase, cfg.secret)) {
    try {
      const body = await req.json().catch(() => ({}));
      return json(await handleAction(cfg, admin, body));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("telegram-activity-bot:", message);
      return json({ error: message }, 500);
    }
  }

  return json({ error: "Unauthorized" }, 401);
});
