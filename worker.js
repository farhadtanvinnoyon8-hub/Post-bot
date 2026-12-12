// ============================================================================
// Telegram Post Maker Pro + Mini App — Cloudflare Workers Edition
// Features: Forwarded Video/Photo/File (No Sender / No Forward Tag),
// Telegram Mini App (/app), Multi-Channel, Inline URL Buttons,
// Edit-Before-Publish & Copy, Scheduled Posts (Cron), Own Custom Template,
// Saved Posts, Premium Emoji (<tg-emoji>) Preservation & Colored Buttons.
// ============================================================================

const DEF_FOOTER = "🔴 AS YOU KNOW, SO YOU READ";
const DEF_TPL =
  "🔥 <b>NEW CLASS UPLOADED</b>\n\n" +
  "📘 <b>Chapter:</b> {chapter}\n" +
  "🎯 <b>Lecture:</b> {lecture}\n\n" +
  "▶️ <b>YouTube:</b> {youtube}\n" +
  "📄 <b>Slide PDF:</b> {slide}\n\n" +
  "{footer}";
const TPLS = ["Classic", "Modern", "Minimal", "Custom"];

const B = {
  miniApp: "📱 Open Mini App",
  create: "📝 Create New Post",
  direct: "⚡ Direct / Forward Post",
  saved: "📂 Saved Posts",
  sched: "⏰ Scheduled Posts",
  ch: "📢 Channels",
  foot: "✍️ Set Footer",
  chgTpl: "🎨 Change Template",
  ownTpl: "🧩 Set Own Template",
  skMedia: "⏭ Skip Media",
  skCh: "⏭ Skip Chapter",
  skLec: "⏭ Skip Lecture",
  skYt: "⏭ Skip YouTube",
  skSl: "⏭ Skip Slide",
  cancel: "❌ Cancel",
  rstFoot: "🔄 Reset Default Footer",
  empFoot: "🗑 Leave Footer Empty",
  rstTpl: "🔄 Reset Sample Template",
};

const MEM = new Map();

// ============================================================================
// KV Storage Helpers
// ============================================================================
async function kvGet(env, key, fb = null) {
  try {
    if (env.BOT_KV) {
      const val = await env.BOT_KV.get(key, "json");
      return val ?? fb;
    }
    return MEM.has(key) ? MEM.get(key) : fb;
  } catch {
    return fb;
  }
}

async function kvPut(env, key, val) {
  if (env.BOT_KV) await env.BOT_KV.put(key, JSON.stringify(val));
  else MEM.set(key, val);
}

async function getCfg(env, uid) {
  const s = await kvGet(env, `cfg:${uid}`, {});
  const envCh = (env.CHANNEL_ID || "").trim();
  const channels = Array.isArray(s.channels)
    ? s.channels
    : s.channel_id
      ? [String(s.channel_id)]
      : envCh
        ? [envCh]
        : [];
  const activeChannel = s.channel_id ? String(s.channel_id) : channels[0] || "";
  return {
    channel_id: activeChannel,
    channels,
    footer: s.footer ?? DEF_FOOTER,
    template: s.template ?? TPLS[0],
    custom_template: s.custom_template ?? DEF_TPL,
  };
}

async function saveCfg(env, uid, cfg) {
  await kvPut(env, `cfg:${uid}`, cfg);
  return cfg;
}

const getSess = (env, uid) => kvGet(env, `sess:${uid}`, { state: null, guided: {}, draft: null });
const putSess = (env, uid, s) => kvPut(env, `sess:${uid}`, s);
const getLastMedia = (env, uid) => kvGet(env, `media:${uid}`, null);
const putLastMedia = (env, uid, m) => kvPut(env, `media:${uid}`, m);
const getPosts = async (env, uid) => {
  const p = await kvGet(env, `posts:${uid}`, []);
  return Array.isArray(p) ? p : [];
};
const getScheduledAll = async (env) => {
  const list = await kvGet(env, "sched:all", []);
  return Array.isArray(list) ? list : [];
};
const saveScheduledAll = (env, list) => kvPut(env, "sched:all", list);

// ============================================================================
// Media, HTML, Entity & URL Helpers
// ============================================================================
function fmtDur(sec) {
  if (!sec || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function extractMedia(msg) {
  if (!msg) return null;
  if (msg.video) {
    const dur = fmtDur(msg.video.duration);
    const name = msg.video.file_name || "";
    const label = [name || "Video", dur].filter(Boolean).join(" • ");
    return { type: "video", file_id: msg.video.file_id, label };
  }
  if (msg.photo?.length) {
    return { type: "photo", file_id: msg.photo[msg.photo.length - 1].file_id, label: "Photo" };
  }
  if (msg.document) {
    return { type: "document", file_id: msg.document.file_id, label: msg.document.file_name || "Document" };
  }
  if (msg.animation) {
    return { type: "animation", file_id: msg.animation.file_id, label: "Animation / GIF" };
  }
  return null;
}

function normalizeMedia(media, photoId, photoUrl) {
  if (media && media.file_id && media.type) return media;
  if (photoUrl) {
    const u = normUrl(photoUrl);
    if (u) {
      const isVid = /\.(mp4|mov|webm|m4v)(\?|$)/i.test(u);
      return { type: isVid ? "video" : "photo", file_id: u, label: isVid ? "Video URL" : "Image URL" };
    }
  }
  if (photoId) return { type: "photo", file_id: photoId, label: "Photo" };
  return null;
}

function mediaIcon(m, photoId) {
  const t = m?.type || (photoId ? "photo" : "");
  if (t === "video") return "🎬";
  if (t === "photo") return "🖼";
  if (t === "document") return "📎";
  if (t === "animation") return "🎞";
  return "📝";
}

const esc = (s = "") =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function entTag(e) {
  const map = {
    bold: ["<b>", "</b>"],
    italic: ["<i>", "</i>"],
    underline: ["<u>", "</u>"],
    strikethrough: ["<s>", "</s>"],
    spoiler: ["<tg-spoiler>", "</tg-spoiler>"],
    code: ["<code>", "</code>"],
    blockquote: ["<blockquote>", "</blockquote>"],
    expandable_blockquote: ["<blockquote expandable>", "</blockquote>"],
  };
  if (map[e.type]) return map[e.type];
  if (e.type === "pre") {
    return e.language
      ? [`<pre><code class="language-${esc(e.language)}">`, "</code></pre>"]
      : ["<pre>", "</pre>"];
  }
  if (e.type === "text_link") return [`<a href="${esc(e.url || "")}">`, "</a>"];
  if (e.type === "custom_emoji") {
    return [`<tg-emoji emoji-id="${esc(e.custom_emoji_id || "")}">`, "</tg-emoji>"];
  }
  return null;
}

function toHtml(text, ents) {
  if (!text) return "";
  if (!Array.isArray(ents) || !ents.length) return esc(text);
  const ev = [];
  ents.forEach((e, i) => {
    const t = entTag(e);
    if (!t) return;
    ev.push(
      { p: e.offset, o: 1, t: t[0], l: e.length, i },
      { p: e.offset + e.length, o: 0, t: t[1], l: e.length, i }
    );
  });
  ev.sort((a, b) => a.p - b.p || a.o - b.o || (a.o ? b.l - a.l || a.i - b.i : a.l - b.l || b.i - a.i));
  let out = "";
  let cur = 0;
  for (const x of ev) {
    if (x.p > cur) {
      out += esc(text.slice(cur, x.p));
      cur = x.p;
    }
    out += x.t;
  }
  return out + (cur < text.length ? esc(text.slice(cur)) : "");
}

const msgHtml = (m) =>
  typeof m.text === "string"
    ? toHtml(m.text, m.entities)
    : typeof m.caption === "string"
      ? toHtml(m.caption, m.caption_entities)
      : "";

const normUrl = (r = "") => {
  const u = r.trim();
  if (!u) return null;
  if (/^https?:\/\//.test(u)) return u;
  return u.includes(".") && !u.includes(" ") ? `https://${u}` : null;
};

const link = (u) => `<a href="${esc(u)}">Click Here</a>`;

function normCh(r = "") {
  const v = r.trim();
  if (!v) return null;
  if (v.startsWith("@") && v.length > 1 && !v.includes(" ")) return v;
  if (/^-?\d+$/.test(v)) return v;
  if (v.includes("t.me/")) {
    const h = v.replace(/\/+$/, "").split("/").pop();
    return h && !h.startsWith("+") ? `@${h}` : null;
  }
  return null;
}

function buildPostButtonsMarkup(buttons = []) {
  if (!Array.isArray(buttons) || !buttons.length) return undefined;
  const rows = [];
  let row = [];
  for (const btn of buttons) {
    const u = normUrl(btn.url || "");
    const label = (btn.text || "").trim();
    if (!u || !label) continue;
    const item = { text: label, url: u };
    if (btn.style && ["primary", "success", "danger"].includes(btn.style)) {
      item.style = btn.style;
    }
    row.push(item);
    if (row.length === 2) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push(row);
  return rows.length ? { inline_keyboard: rows } : undefined;
}

// ============================================================================
// Template Rendering
// ============================================================================
function renderCustom(tpl, d, foot) {
  const vals = {
    "{chapter}": d.chapter || "",
    "{lecture}": d.lecture || "",
    "{youtube}": d.youtube ? link(d.youtube) : "",
    "{slide}": d.slide ? link(d.slide) : "",
    "{footer}": foot || "",
  };
  const rows = [];
  for (let line of tpl.split("\n")) {
    let skip = false;
    for (const [k, v] of Object.entries(vals)) {
      if (line.includes(k)) {
        if (!v) {
          skip = true;
          break;
        }
        line = line.split(k).join(v);
      }
    }
    if (!skip) rows.push(line);
  }
  const clean = [];
  for (const l of rows) {
    if (!l.trim() && (!clean.length || !clean[clean.length - 1].trim())) continue;
    clean.push(l);
  }
  return clean.join("\n").trim() || "<i>(Empty Post)</i>";
}

function renderPost(d, tpl, foot, customTpl = DEF_TPL) {
  if (tpl === "Custom") return renderCustom(customTpl, d, foot);
  const L = [];
  if (tpl === "Modern") {
    if (d.chapter) L.push(`📚 <b>Chapter:</b> ${d.chapter}`);
    if (d.lecture) L.push(`🎓 <b>Lecture:</b> ${d.lecture}`);
    if ((d.chapter || d.lecture) && (d.youtube || d.slide)) L.push("");
    if (d.youtube) L.push(`🎬 <b>YouTube Video:</b> ${link(d.youtube)}`);
    if (d.slide) L.push(`📑 <b>Class Slide / Notes:</b> ${link(d.slide)}`);
    if (foot) {
      if (L.length) L.push("");
      L.push(foot.includes("<") ? foot : `<blockquote>${foot}</blockquote>`);
    }
  } else if (tpl === "Minimal") {
    if (d.chapter) L.push(`• <b>Chapter:</b> ${d.chapter}`);
    if (d.lecture) L.push(`• <b>Lecture:</b> ${d.lecture}`);
    if (d.youtube) L.push(`• <b>Video:</b> ${link(d.youtube)}`);
    if (d.slide) L.push(`• <b>Slide:</b> ${link(d.slide)}`);
    if (foot) {
      if (L.length) L.push("");
      L.push(foot);
    }
  } else {
    if (d.chapter) L.push(`📖 <b>Chapter:</b> ${d.chapter}`);
    if (d.lecture) L.push(`📝 <b>Lecture:</b> ${d.lecture}`);
    if (d.chapter || d.lecture) L.push("━━━━━━━━━━━━━━");
    if (d.youtube) L.push(`▶️ <b>Video Class:</b> ${link(d.youtube)}`);
    if (d.slide) L.push(`📂 <b>Lecture Slide:</b> ${link(d.slide)}`);
    if (foot) L.push("━━━━━━━━━━━━━━", foot);
  }
  return L.join("\n").trim() || "<i>(Empty Post)</i>";
}

// ============================================================================
// Colored Keyboards
// ============================================================================
function kbMain(origin) {
  const rows = [];
  if (origin) {
    rows.push([{ text: B.miniApp, web_app: { url: `${origin}/app` }, style: "success" }]);
  }
  rows.push(
    [{ text: B.create, style: "success" }, { text: B.direct, style: "primary" }],
    [{ text: B.saved, style: "primary" }, { text: B.sched, style: "primary" }],
    [{ text: B.ch }, { text: B.foot }],
    [{ text: B.chgTpl }, { text: B.ownTpl, style: "primary" }]
  );
  return { keyboard: rows, resize_keyboard: true };
}

const kbStep = (sk) => ({
  keyboard: [[{ text: sk, style: "primary" }, { text: B.cancel, style: "danger" }]],
  resize_keyboard: true,
  one_time_keyboard: true,
});
const kbCancel = () => ({
  keyboard: [[{ text: B.cancel, style: "danger" }]],
  resize_keyboard: true,
  one_time_keyboard: true,
});
const kbFoot = () => ({
  keyboard: [
    [{ text: B.rstFoot, style: "primary" }, { text: B.empFoot, style: "danger" }],
    [{ text: B.cancel, style: "danger" }],
  ],
  resize_keyboard: true,
  one_time_keyboard: true,
});
const kbTpl = () => ({
  keyboard: [[{ text: B.rstTpl, style: "primary" }, { text: B.cancel, style: "danger" }]],
  resize_keyboard: true,
  one_time_keyboard: true,
});

function kbPrev(draft, hasMultiChannels = false, origin = "") {
  const rows = [];
  if (draft.buttons?.length) {
    const urlMarkup = buildPostButtonsMarkup(draft.buttons);
    if (urlMarkup) rows.push(...urlMarkup.inline_keyboard);
  }
  rows.push([
    { text: "💾 Save", callback_data: "post:save", style: "primary" },
    { text: "🚀 Publish (No Sender)", callback_data: "post:pub", style: "success" },
  ]);
  const midRow = [{ text: "✏️ Edit Caption", callback_data: "post:edit", style: "primary" }];
  if (draft.is_guided) {
    midRow.push({ text: "🔄 Template", callback_data: "post:sw", style: "primary" });
  } else if (origin) {
    midRow.push({ text: "📱 Edit in Mini App", web_app: { url: `${origin}/app` }, style: "success" });
  }
  rows.push(midRow);

  const extraRow = [];
  if (draft.is_guided) {
    extraRow.push({
      text: draft.buttons?.length ? "🔘 Remove URL Buttons" : "🔘 Add URL Buttons",
      callback_data: "post:btn",
      style: "primary",
    });
  } else {
    extraRow.push({ text: "✍️ Add Footer", callback_data: "post:addfoot", style: "primary" });
  }
  if (hasMultiChannels) {
    extraRow.push({ text: "📢 Pick Channel", callback_data: "post:chpick", style: "primary" });
  }
  if (extraRow.length) rows.push(extraRow);

  rows.push([{ text: "❌ Cancel", callback_data: "post:x", style: "danger" }]);
  return { inline_keyboard: rows };
}

const kbSaved = (posts) => ({
  inline_keyboard: posts.map((p, i) => [
    {
      text: `${mediaIcon(p.media, p.photo_id)} ${p.title || `Post #${i + 1}`}`,
      callback_data: `saved:v:${i}`,
      style: "primary",
    },
  ]),
});

// ============================================================================
// Telegram Bot API Client (Video, Photo, Document, Animation — No Forward Tag!)
// ============================================================================
async function tg(env, method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || method);
  return d.result;
}

const sendTxt = (env, cid, txt, rm) =>
  tg(env, "sendMessage", {
    chat_id: cid,
    text: txt,
    parse_mode: "HTML",
    ...(rm ? { reply_markup: rm } : {}),
  });

async function sendPost(env, cid, txt, mediaOrPhotoId, rm) {
  const media =
    typeof mediaOrPhotoId === "string"
      ? { type: "photo", file_id: mediaOrPhotoId }
      : mediaOrPhotoId;
  const caption = (txt || "").trim();

  if (media?.file_id) {
    const plainLen = caption.replace(/<[^>]+>/g, "").length;
    const splitLong = plainLen > 1020;
    const capOpts = !splitLong && caption ? { caption, parse_mode: "HTML" } : {};
    const rmOpts = !splitLong && rm ? { reply_markup: rm } : {};

    let res;
    if (media.type === "video") {
      res = await tg(env, "sendVideo", {
        chat_id: cid,
        video: media.file_id,
        supports_streaming: true,
        ...capOpts,
        ...rmOpts,
      });
    } else if (media.type === "document") {
      res = await tg(env, "sendDocument", {
        chat_id: cid,
        document: media.file_id,
        ...capOpts,
        ...rmOpts,
      });
    } else if (media.type === "animation") {
      res = await tg(env, "sendAnimation", {
        chat_id: cid,
        animation: media.file_id,
        ...capOpts,
        ...rmOpts,
      });
    } else {
      res = await tg(env, "sendPhoto", {
        chat_id: cid,
        photo: media.file_id,
        ...capOpts,
        ...rmOpts,
      });
    }
    if (splitLong && caption) {
      return sendTxt(env, cid, caption, rm);
    }
    return res;
  }
  return sendTxt(env, cid, caption || "<i>(Empty Post)</i>", rm);
}

// ============================================================================
// Telegram Mini App Auth (HMAC-SHA256 Verification via Web Crypto)
// ============================================================================
async function verifyInitData(initData, botToken) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const checkStr = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const enc = new TextEncoder();
  const secretKey = await crypto.subtle.importKey(
    "raw",
    enc.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const secret = await crypto.subtle.sign("HMAC", secretKey, enc.encode(botToken));
  const dataKey = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", dataKey, enc.encode(checkStr));
  const hex = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== hash) return null;
  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

// ============================================================================
// Bot Message & Callback Handlers
// ============================================================================
async function onMsg(env, msg, origin) {
  const cid = msg.chat.id;
  const uid = msg.from.id;
  const txt = (msg.text || "").trim();
  const s = await getSess(env, uid);

  if (txt === "/start") {
    s.state = null;
    s.guided = {};
    await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    return sendTxt(
      env,
      cid,
      `👋 <b>Welcome, ${esc(msg.from.first_name || "Friend")}!</b>\n\n` +
        "🎬 <b>সরাসরি ভিডিও/ছবি Forward করুন</b> — কোনো <i>Forwarded from</i> ট্যাগ ছাড়াই চ্যানেলে পোস্ট বা Mini App-এ এডিট করতে পারবেন!\n\n" +
        `📢 <b>Active Channel:</b> <code>${c.channel_id ? esc(c.channel_id) : "Not set"}</code> (${c.channels.length} saved)\n` +
        `🎨 <b>Template:</b> <b>${esc(c.template)}</b>\n` +
        `✍️ <b>Footer:</b> ${c.footer || "<i>Empty</i>"}`,
      kbMain(origin)
    );
  }

  if (txt === B.cancel || txt === "/cancel") {
    s.state = null;
    s.guided = {};
    await putSess(env, uid, s);
    return sendTxt(env, cid, "❌ Cancelled.", kbMain(origin));
  }

  if (txt === B.create) {
    s.state = "MEDIA";
    s.guided = {};
    await putSess(env, uid, s);
    return sendTxt(
      env,
      cid,
      "🎬 <b>Step 1/5: Video / Photo / File</b>\nযেকোনো ভিডিও বা ছবি <b>Forward</b> করে দিন (কোনো sender ট্যাগ থাকবে না), অথবা <b>⏭ Skip Media</b> চাপুন।",
      kbStep(B.skMedia)
    );
  }

  if (txt === B.direct) {
    s.state = "DIR";
    await putSess(env, uid, s);
    return sendTxt(
      env,
      cid,
      "⚡ <b>Direct / Forward Post (No Sender)</b>\nযেকোনো <b>ভিডিও, ছবি, ফাইল বা টেক্সট Forward</b> করে দিন — Forward ট্যাগ ছাড়াই প্রিভিউ ও পাবলিশ করতে পারবেন।",
      kbCancel()
    );
  }

  if (txt === B.saved) {
    s.state = null;
    await putSess(env, uid, s);
    const p = await getPosts(env, uid);
    return p.length
      ? sendTxt(env, cid, `📂 <b>Saved Posts (${p.length})</b>`, kbSaved(p))
      : sendTxt(env, cid, "📂 No saved posts yet.", kbMain(origin));
  }

  if (txt === B.sched) {
    s.state = null;
    await putSess(env, uid, s);
    const all = await getScheduledAll(env);
    const mine = all.filter((x) => x.uid === uid);
    if (!mine.length) {
      return sendTxt(
        env,
        cid,
        "⏰ <b>Scheduled Posts</b>\nNo posts scheduled yet. Open <b>📱 Open Mini App</b> to schedule a post!",
        kbMain(origin)
      );
    }
    const kb = {
      inline_keyboard: mine.map((item) => [
        {
          text: `🗑 ${mediaIcon(item.media, item.photo_id)} ${item.title || item.channel_id} (${new Date(item.run_at).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })})`,
          callback_data: `sched:del:${item.id}`,
          style: "danger",
        },
      ]),
    };
    return sendTxt(env, cid, `⏰ <b>Scheduled Posts (${mine.length})</b>\nTap any item to cancel:`, kb);
  }

  if (txt === B.ch) {
    s.state = "CH";
    await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    const listStr = c.channels.length
      ? c.channels.map((ch) => (ch === c.channel_id ? `• <b>${esc(ch)}</b> ✅` : `• ${esc(ch)}`)).join("\n")
      : "<i>None</i>";
    return sendTxt(
      env,
      cid,
      `📢 <b>Saved Channels</b>\n${listStr}\n\nSend a new <code>@username</code> or ID (<code>-100...</code>) to add & activate it (or manage all channels inside <b>📱 Open Mini App</b>).`,
      kbCancel()
    );
  }

  if (txt === B.foot) {
    s.state = "FOOT";
    await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    return sendTxt(env, cid, `✍️ <b>Set Footer</b>\nCurrent: ${c.footer || "<i>Empty</i>"}\nSend new footer text:`, kbFoot());
  }

  if (txt === B.chgTpl) {
    const c = await getCfg(env, uid);
    c.template = TPLS[(TPLS.indexOf(c.template) + 1 + TPLS.length) % TPLS.length];
    await saveCfg(env, uid, c);
    return sendTxt(env, cid, `🎨 Template: <b>${esc(c.template)}</b>`, kbMain(origin));
  }

  if (txt === B.ownTpl) {
    s.state = "TPL";
    await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    return sendTxt(
      env,
      cid,
      `🧩 <b>Set Own Template</b>\nTags: <code>{chapter}</code> <code>{lecture}</code> <code>{youtube}</code> <code>{slide}</code> <code>{footer}</code>\n\n<b>Current:</b>\n${c.custom_template}`,
      kbTpl()
    );
  }

  // State machine
  if (s.state === "MEDIA" || s.state === "IMG") {
    const m = extractMedia(msg);
    if (m) {
      s.guided.media = m;
      await putLastMedia(env, uid, m);
    } else if (txt === B.skMedia) {
      s.guided.media = null;
    } else {
      return sendTxt(env, cid, "⚠️ একটি <b>ভিডিও/ছবি/ফাইল</b> ফরোয়ার্ড করুন অথবা <b>⏭ Skip Media</b> চাপুন।", kbStep(B.skMedia));
    }
    s.state = "CHP";
    await putSess(env, uid, s);
    return sendTxt(env, cid, "📖 <b>Step 2/5: Chapter</b>\nSend chapter name/number or skip.", kbStep(B.skCh));
  }
  if (s.state === "CHP") {
    s.guided.chapter = txt === B.skCh ? null : msgHtml(msg);
    s.state = "LEC";
    await putSess(env, uid, s);
    return sendTxt(env, cid, "📝 <b>Step 3/5: Lecture</b>\nSend lecture name/number or skip.", kbStep(B.skLec));
  }
  if (s.state === "LEC") {
    s.guided.lecture = txt === B.skLec ? null : msgHtml(msg);
    s.state = "YT";
    await putSess(env, uid, s);
    return sendTxt(env, cid, "🎬 <b>Step 4/5: YouTube Link</b>\nPaste URL or skip.", kbStep(B.skYt));
  }
  if (s.state === "YT") {
    if (txt === B.skYt) s.guided.youtube = null;
    else {
      const u = normUrl(txt);
      if (!u) return sendTxt(env, cid, "⚠️ Invalid URL.", kbStep(B.skYt));
      s.guided.youtube = u;
    }
    s.state = "SL";
    await putSess(env, uid, s);
    return sendTxt(env, cid, "📑 <b>Step 5/5: Drive / Slide Link</b>\nPaste URL or skip.", kbStep(B.skSl));
  }
  if (s.state === "SL") {
    if (txt === B.skSl) s.guided.slide = null;
    else {
      const u = normUrl(txt);
      if (!u) return sendTxt(env, cid, "⚠️ Invalid URL.", kbStep(B.skSl));
      s.guided.slide = u;
    }
    const c = await getCfg(env, uid);
    const out = renderPost(s.guided, c.template, c.footer, c.custom_template);
    const autoBtns = [];
    if (s.guided.youtube) autoBtns.push({ text: "▶️ Watch Video", url: s.guided.youtube, style: "danger" });
    if (s.guided.slide) autoBtns.push({ text: "📄 Download Slide", url: s.guided.slide, style: "primary" });

    s.state = null;
    s.draft = {
      html_text: out,
      media: s.guided.media || null,
      is_guided: true,
      fields: { ...s.guided },
      buttons: autoBtns,
    };
    await putSess(env, uid, s);
    await sendTxt(env, cid, `👀 <b>Preview (No Forward Tag)</b> — ${esc(c.template)}`, kbMain(origin));
    return sendPost(env, cid, out, s.draft.media, kbPrev(s.draft, c.channels.length > 1, origin)).catch((e) =>
      sendTxt(env, cid, `⚠️ ${esc(e.message)}`, kbMain(origin))
    );
  }
  if (s.state === "DIR") {
    const m = extractMedia(msg);
    const h = msgHtml(msg);
    if (!h && !m) return sendTxt(env, cid, "⚠️ ভিডিও, ছবি, ফাইল বা টেক্সট পাঠান।", kbCancel());
    if (m) await putLastMedia(env, uid, m);
    const c = await getCfg(env, uid);
    s.state = null;
    s.draft = { html_text: h, media: m, is_guided: false, fields: null, buttons: [] };
    await putSess(env, uid, s);
    await sendTxt(env, cid, "👀 <b>Clean Preview (No Sender / No Forward Tag)</b>", kbMain(origin));
    return sendPost(env, cid, h, m, kbPrev(s.draft, c.channels.length > 1, origin));
  }
  if (s.state === "EDIT_DRAFT") {
    if (!s.draft) {
      s.state = null;
      await putSess(env, uid, s);
      return sendTxt(env, cid, "⚠️ Draft expired.", kbMain(origin));
    }
    const c = await getCfg(env, uid);
    s.draft.html_text = msgHtml(msg);
    s.state = null;
    await putSess(env, uid, s);
    await sendTxt(env, cid, "✅ <b>Updated Preview</b>", kbMain(origin));
    return sendPost(env, cid, s.draft.html_text, s.draft.media || s.draft.photo_id, kbPrev(s.draft, c.channels.length > 1, origin));
  }
  if (s.state === "CH") {
    const t = normCh(txt);
    if (!t) return sendTxt(env, cid, "⚠️ Invalid channel. Use <code>@username</code> or <code>-100...</code>.", kbCancel());
    const c = await getCfg(env, uid);
    if (!c.channels.includes(t)) c.channels.push(t);
    c.channel_id = t;
    await saveCfg(env, uid, c);
    s.state = null;
    await putSess(env, uid, s);
    return sendTxt(env, cid, `✅ Channel <code>${esc(t)}</code> saved & set as active!`, kbMain(origin));
  }
  if (s.state === "FOOT") {
    const c = await getCfg(env, uid);
    c.footer = txt === B.rstFoot ? DEF_FOOTER : txt === B.empFoot ? "" : msgHtml(msg);
    await saveCfg(env, uid, c);
    s.state = null;
    await putSess(env, uid, s);
    return sendTxt(env, cid, `✅ Footer updated:\n${c.footer || "<i>Empty</i>"}`, kbMain(origin));
  }
  if (s.state === "TPL") {
    const c = await getCfg(env, uid);
    c.custom_template = txt === B.rstTpl ? DEF_TPL : msgHtml(msg);
    c.template = "Custom";
    await saveCfg(env, uid, c);
    s.state = null;
    await putSess(env, uid, s);
    const pv = renderCustom(
      c.custom_template,
      { chapter: "Ch-03", lecture: "Lec-02", youtube: "https://youtu.be/x", slide: "https://drive.google.com/x" },
      c.footer
    );
    return sendTxt(env, cid, `✅ <b>Custom Template Active!</b>\n\n${pv}`, kbMain(origin));
  }
  if (s.state === "SAVE") {
    if (!txt || !s.draft) {
      s.state = null;
      await putSess(env, uid, s);
      return sendTxt(env, cid, "⚠️ Cancelled.", kbMain(origin));
    }
    const posts = await getPosts(env, uid);
    posts.push({
      title: txt.slice(0, 80),
      html_text: s.draft.html_text,
      media: s.draft.media || (s.draft.photo_id ? { type: "photo", file_id: s.draft.photo_id, label: "Photo" } : null),
      buttons: s.draft.buttons || [],
    });
    await kvPut(env, `posts:${uid}`, posts);
    s.state = null;
    await putSess(env, uid, s);
    return sendTxt(env, cid, `✅ Saved as <b>${esc(txt.slice(0, 80))}</b>!`, kbMain(origin));
  }

  // Instant Forward / Media Catch (Idle Mode):
  // Any video/photo/document forwarded directly to the bot becomes an instant No-Sender draft + synced to Mini App!
  const instantMedia = extractMedia(msg);
  if (instantMedia) {
    await putLastMedia(env, uid, instantMedia);
    const c = await getCfg(env, uid);
    const h = msgHtml(msg);
    s.draft = { html_text: h, media: instantMedia, is_guided: false, fields: null, buttons: [] };
    await putSess(env, uid, s);
    await sendTxt(
      env,
      cid,
      `${mediaIcon(instantMedia)} <b>${esc(instantMedia.label)} রিসিভ হয়েছে (No Sender Mode)!</b>\nনিচ থেকে সরাসরি চ্যানেলে পাবলিশ করুন, ক্যাপশন এডিট করুন, অথবা <b>📱 Edit in Mini App</b> চাপুন:`,
      kbMain(origin)
    );
    return sendPost(env, cid, h, instantMedia, kbPrev(s.draft, c.channels.length > 1, origin));
  }

  return sendTxt(
    env,
    cid,
    "👇 যেকোনো <b>ভিডিও/ছবি সরাসরি Forward</b> করুন অথবা নিচ থেকে <b>📱 Open Mini App</b> চালু করুন।",
    kbMain(origin)
  );
}

async function onCb(env, cq, origin) {
  const data = cq.data || "";
  const uid = cq.from.id;
  const cid = cq.message.chat.id;
  const mid = cq.message.message_id;
  await tg(env, "answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {});

  if (data.startsWith("post:")) {
    const s = await getSess(env, uid);
    const d = s.draft;
    const c = await getCfg(env, uid);

    if (data === "post:x") {
      s.draft = null;
      s.state = null;
      await putSess(env, uid, s);
      await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {});
      return sendTxt(env, cid, "❌ Discarded.", kbMain(origin));
    }
    if (!d) return sendTxt(env, cid, "⚠️ Draft expired.", kbMain(origin));

    const draftMedia = d.media || (d.photo_id ? { type: "photo", file_id: d.photo_id, label: "Photo" } : null);

    if (data === "post:edit") {
      s.state = "EDIT_DRAFT";
      await putSess(env, uid, s);
      return sendTxt(env, cid, "✏️ নতুন ক্যাপশন/টেক্সট পাঠান (ফরম্যাটিং ও Premium emoji ঠিক থাকবে):", kbCancel());
    }

    if (data === "post:addfoot") {
      if (c.footer && !(d.html_text || "").includes(c.footer)) {
        d.html_text = d.html_text ? `${d.html_text}\n\n${c.footer}` : c.footer;
        await putSess(env, uid, s);
        const m = draftMedia ? "editMessageCaption" : "editMessageText";
        return tg(env, m, {
          chat_id: cid,
          message_id: mid,
          [draftMedia ? "caption" : "text"]: d.html_text,
          parse_mode: "HTML",
          reply_markup: kbPrev(d, c.channels.length > 1, origin),
        }).catch(() => {});
      }
      return;
    }

    if (data === "post:btn") {
      if (d.buttons?.length) {
        d.buttons = [];
      } else if (d.fields) {
        d.buttons = [];
        if (d.fields.youtube) d.buttons.push({ text: "▶️ Watch Video", url: d.fields.youtube, style: "danger" });
        if (d.fields.slide) d.buttons.push({ text: "📄 Download Slide", url: d.fields.slide, style: "primary" });
      }
      await putSess(env, uid, s);
      return tg(env, "editMessageReplyMarkup", {
        chat_id: cid,
        message_id: mid,
        reply_markup: kbPrev(d, c.channels.length > 1, origin),
      }).catch(() => {});
    }

    if (data === "post:sw" && d.is_guided && d.fields) {
      c.template = TPLS[(TPLS.indexOf(c.template) + 1 + TPLS.length) % TPLS.length];
      await saveCfg(env, uid, c);
      d.html_text = renderPost(d.fields, c.template, c.footer, c.custom_template);
      await putSess(env, uid, s);
      const m = draftMedia ? "editMessageCaption" : "editMessageText";
      return tg(env, m, {
        chat_id: cid,
        message_id: mid,
        [draftMedia ? "caption" : "text"]: d.html_text,
        parse_mode: "HTML",
        reply_markup: kbPrev(d, c.channels.length > 1, origin),
      }).catch(() => {});
    }

    if (data === "post:chpick") {
      const kb = {
        inline_keyboard: c.channels.map((ch, idx) => [
          { text: `📢 Publish to ${ch}`, callback_data: `post:pubch:${idx}`, style: "success" },
        ]),
      };
      return sendTxt(env, cid, "📢 কোন চ্যানেলে পাবলিশ করবেন?", kb);
    }

    if (data === "post:pub" || data.startsWith("post:pubch:")) {
      const targetCh = data.startsWith("post:pubch:")
        ? c.channels[Number(data.split(":")[2])]
        : c.channel_id;
      if (!targetCh) return sendTxt(env, cid, "⚠️ আগে Channel সেট করুন!", kbMain(origin));
      try {
        await sendPost(env, targetCh, d.html_text, draftMedia, buildPostButtonsMarkup(d.buttons));
        await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {});
        return sendTxt(env, cid, `🚀 Published (No Sender) to <code>${esc(targetCh)}</code>!`, kbMain(origin));
      } catch (e) {
        return sendTxt(env, cid, `❌ Failed: <code>${esc(e.message)}</code>`, kbMain(origin));
      }
    }

    if (data === "post:save") {
      s.state = "SAVE";
      await putSess(env, uid, s);
      return sendTxt(env, cid, "💾 এই পোস্টের জন্য ছোট একটি Title লিখুন:", kbCancel());
    }
  }

  if (data.startsWith("saved:")) {
    const [, act, idxStr] = data.split(":");
    const posts = await getPosts(env, uid);
    if (act === "b") {
      return posts.length
        ? sendTxt(env, cid, `📂 <b>Saved (${posts.length})</b>`, kbSaved(posts))
        : sendTxt(env, cid, "📂 Empty.", kbMain(origin));
    }
    const i = Number(idxStr);
    const p = posts[i];
    if (!p) return sendTxt(env, cid, "⚠️ Post not found.");
    const savedMedia = p.media || (p.photo_id ? { type: "photo", file_id: p.photo_id, label: "Photo" } : null);
    if (act === "v") {
      return sendPost(env, cid, p.html_text, savedMedia, {
        inline_keyboard: [
          [
            { text: "🚀 Publish (No Sender)", callback_data: `saved:p:${i}`, style: "success" },
            { text: "🗑 Delete", callback_data: `saved:d:${i}`, style: "danger" },
          ],
          [{ text: "🔙 Back", callback_data: "saved:b", style: "primary" }],
        ],
      });
    }
    if (act === "p") {
      const c = await getCfg(env, uid);
      if (!c.channel_id) return sendTxt(env, cid, "⚠️ Set Channel first!", kbMain(origin));
      return sendPost(env, c.channel_id, p.html_text, savedMedia, buildPostButtonsMarkup(p.buttons))
        .then(() => sendTxt(env, cid, `🚀 Published <b>${esc(p.title)}</b>!`, kbMain(origin)))
        .catch((e) => sendTxt(env, cid, `❌ ${esc(e.message)}`, kbMain(origin)));
    }
    if (act === "d") {
      posts.splice(i, 1);
      await kvPut(env, `posts:${uid}`, posts);
      await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {});
      return posts.length
        ? sendTxt(env, cid, `🗑 Deleted <b>${esc(p.title)}</b>.`, kbSaved(posts))
        : sendTxt(env, cid, `🗑 Deleted <b>${esc(p.title)}</b>.`, kbMain(origin));
    }
  }

  if (data.startsWith("sched:del:")) {
    const id = data.slice("sched:del:".length);
    const all = await getScheduledAll(env);
    const next = all.filter((x) => !(x.id === id && x.uid === uid));
    await saveScheduledAll(env, next);
    await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {});
    return sendTxt(env, cid, "🗑 Scheduled post cancelled.", kbMain(origin));
  }
}

// ============================================================================
// Mini App API Handler
// ============================================================================
async function handleApi(req, env, path) {
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });

  const body = await req.json().catch(() => ({}));
  const user = await verifyInitData(body.initData || "", env.BOT_TOKEN);
  if (!user || !user.id) return json({ ok: false, error: "Unauthorized (open inside Telegram)" }, 401);
  const uid = user.id;

  if (path === "/api/state") {
    const cfg = await getCfg(env, uid);
    const saved = await getPosts(env, uid);
    const scheduled = (await getScheduledAll(env)).filter((x) => x.uid === uid);
    const last_media = await getLastMedia(env, uid);
    return json({ ok: true, user: { id: uid, name: user.first_name || "" }, cfg, saved, scheduled, last_media });
  }

  if (path === "/api/media/clear") {
    await putLastMedia(env, uid, null);
    return json({ ok: true });
  }

  if (path === "/api/settings") {
    const cfg = await getCfg(env, uid);
    if (Array.isArray(body.channels)) {
      cfg.channels = [...new Set(body.channels.map(normCh).filter(Boolean))];
      if (!cfg.channels.includes(cfg.channel_id)) cfg.channel_id = cfg.channels[0] || "";
    }
    if (typeof body.channel_id === "string" && body.channel_id.trim()) {
      const ch = normCh(body.channel_id);
      if (ch) {
        if (!cfg.channels.includes(ch)) cfg.channels.push(ch);
        cfg.channel_id = ch;
      }
    }
    if (typeof body.footer === "string") cfg.footer = body.footer;
    if (typeof body.template === "string" && TPLS.includes(body.template)) cfg.template = body.template;
    if (typeof body.custom_template === "string" && body.custom_template.trim()) {
      cfg.custom_template = body.custom_template;
    }
    await saveCfg(env, uid, cfg);
    return json({ ok: true, cfg });
  }

  if (path === "/api/publish") {
    const cfg = await getCfg(env, uid);
    const targetCh = normCh(body.channel_id || "") || cfg.channel_id;
    if (!targetCh) return json({ ok: false, error: "No channel selected" }, 400);
    const htmlText = (body.html_text || "").trim();
    const media = normalizeMedia(body.media, body.photo_id, body.media_url || body.photo_url);
    if (!htmlText && !media) return json({ ok: false, error: "Post text & media are both empty" }, 400);
    try {
      await sendPost(env, targetCh, htmlText, media, buildPostButtonsMarkup(body.buttons));
      return json({ ok: true, channel_id: targetCh });
    } catch (e) {
      return json({ ok: false, error: e.message }, 400);
    }
  }

  if (path === "/api/schedule") {
    const cfg = await getCfg(env, uid);
    const targetCh = normCh(body.channel_id || "") || cfg.channel_id;
    if (!targetCh) return json({ ok: false, error: "No channel selected" }, 400);
    const htmlText = (body.html_text || "").trim();
    const media = normalizeMedia(body.media, body.photo_id, body.media_url || body.photo_url);
    const runAt = Date.parse(body.run_at || "");
    if (!htmlText && !media) return json({ ok: false, error: "Post text & media are both empty" }, 400);
    if (!runAt || runAt < Date.now() - 60000) return json({ ok: false, error: "Pick a future date & time" }, 400);

    const all = await getScheduledAll(env);
    const item = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      uid,
      channel_id: targetCh,
      title: (body.title || media?.label || targetCh).slice(0, 60),
      html_text: htmlText,
      media,
      buttons: Array.isArray(body.buttons) ? body.buttons : [],
      run_at: runAt,
    };
    all.push(item);
    await saveScheduledAll(env, all);
    return json({ ok: true, item });
  }

  if (path === "/api/schedule/delete") {
    const all = await getScheduledAll(env);
    await saveScheduledAll(env, all.filter((x) => !(x.id === body.id && x.uid === uid)));
    return json({ ok: true });
  }

  if (path === "/api/saved/add") {
    const posts = await getPosts(env, uid);
    const media = normalizeMedia(body.media, body.photo_id, body.media_url || body.photo_url);
    posts.push({
      title: (body.title || media?.label || "Untitled Post").slice(0, 80),
      html_text: (body.html_text || "").trim(),
      media,
      buttons: Array.isArray(body.buttons) ? body.buttons : [],
      created_at: new Date().toISOString(),
    });
    await kvPut(env, `posts:${uid}`, posts);
    return json({ ok: true, saved: posts });
  }

  if (path === "/api/saved/delete") {
    const posts = await getPosts(env, uid);
    const idx = Number(body.index);
    if (idx >= 0 && idx < posts.length) {
      posts.splice(idx, 1);
      await kvPut(env, `posts:${uid}`, posts);
    }
    return json({ ok: true, saved: posts });
  }

  return json({ ok: false, error: "Unknown endpoint" }, 404);
}

// ============================================================================
// Telegram Mini App HTML UI (/app)
// ============================================================================
const MINI_APP_HTML = `<!DOCTYPE html>
<html lang="bn">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Post Maker Mini App</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
  :root {
    --bg: var(--tg-theme-bg-color, #111827);
    --card: var(--tg-theme-secondary-bg-color, #1f2937);
    --text: var(--tg-theme-text-color, #f9fafb);
    --muted: var(--tg-theme-hint-color, #9ca3af);
    --accent: var(--tg-theme-button-color, #2563eb);
    --accent-text: var(--tg-theme-button-text-color, #ffffff);
    --green: #16a34a;
    --red: #dc2626;
    --border: rgba(255,255,255,0.08);
  }
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  body { margin: 0; background: var(--bg); color: var(--text); padding: 12px 12px 28px; font-size: 14px; }
  .tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 12px; }
  .tab { border: none; border-radius: 10px; padding: 10px 6px; font-size: 13px; font-weight: 600; background: var(--card); color: var(--muted); cursor: pointer; }
  .tab.active { background: var(--accent); color: var(--accent-text); }
  .panel { display: none; flex-direction: column; gap: 10px; }
  .panel.active { display: flex; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  label { font-size: 12px; color: var(--muted); font-weight: 600; }
  input, select, textarea { width: 100%; padding: 10px 11px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 14px; outline: none; }
  textarea { min-height: 110px; resize: vertical; line-height: 1.45; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .btn { border: none; border-radius: 10px; padding: 11px 12px; font-size: 13px; font-weight: 600; cursor: pointer; color: #fff; background: var(--accent); }
  .btn.green { background: var(--green); }
  .btn.red { background: var(--red); }
  .btn.ghost { background: var(--bg); color: var(--text); border: 1px solid var(--border); }
  .btn:disabled { opacity: 0.55; }
  .check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
  .check input { width: auto; }
  .media-box { padding: 10px; border-radius: 10px; background: var(--bg); border: 1px dashed var(--accent); display: flex; flex-direction: column; gap: 6px; }
  .media-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--green); color: #fff; }
  .item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px; border-radius: 10px; background: var(--bg); }
  .item-title { font-weight: 600; font-size: 13px; word-break: break-word; }
  .item-sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
  .toast { position: fixed; bottom: 14px; left: 14px; right: 14px; padding: 11px 14px; border-radius: 10px; background: #111; color: #fff; font-size: 13px; text-align: center; display: none; z-index: 99; }
</style>
</head>
<body>
  <div class="tabs">
    <button class="tab active" data-tab="compose">📝 Post</button>
    <button class="tab" data-tab="saved">📂 Saved</button>
    <button class="tab" data-tab="settings">⚙️ Settings</button>
  </div>

  <!-- COMPOSE TAB -->
  <div class="panel active" id="p-compose">
    <div class="card">
      <label>🎬 Forwarded Video / Media (No Sender Tag)</label>
      <div class="media-box" id="media-box"></div>
      <input id="in-media-url" placeholder="অথবা সরাসরি Video/Image URL দিন (Optional)">
    </div>

    <div class="card">
      <div class="row">
        <div>
          <label>Target Channel</label>
          <select id="sel-ch"></select>
        </div>
        <div>
          <label>Template</label>
          <select id="sel-tpl">
            <option>Classic</option><option>Modern</option><option>Minimal</option><option>Custom</option>
          </select>
        </div>
      </div>
      <div class="row">
        <div><label>Chapter</label><input id="in-ch" placeholder="Chapter 03"></div>
        <div><label>Lecture</label><input id="in-lec" placeholder="Lecture 02"></div>
      </div>
      <div><label>YouTube Link</label><input id="in-yt" placeholder="https://youtu.be/..."></div>
      <div><label>Google Drive / Slide Link</label><input id="in-sl" placeholder="https://drive.google.com/..."></div>
      <label class="check"><input type="checkbox" id="chk-btns" checked> পোস্টের নিচে Watch Video / Slide বাটন যোগ করুন</label>
      <div class="row">
        <input id="in-ebtn-txt" placeholder="Extra Button Name">
        <input id="in-ebtn-url" placeholder="Extra Button URL">
      </div>
    </div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <label>Editable Live Caption / Preview (HTML)</label>
        <button class="btn ghost" style="padding:5px 10px;font-size:12px;" id="btn-copy">📋 Copy</button>
      </div>
      <textarea id="in-preview" placeholder="এখানে ক্যাপশন/পোস্টের প্রিভিউ দেখাবে — সরাসরি এডিটও করতে পারবেন"></textarea>
      <div class="row">
        <button class="btn green" id="btn-pub">🚀 Publish (No Sender)</button>
        <button class="btn" id="btn-save">💾 Save Post</button>
      </div>
    </div>

    <div class="card">
      <label>⏰ Schedule Auto-Publish (Optional)</label>
      <input type="datetime-local" id="in-sched">
      <button class="btn ghost" id="btn-sched">⏰ Schedule Post</button>
    </div>
  </div>

  <!-- SAVED & SCHEDULED TAB -->
  <div class="panel" id="p-saved">
    <div class="card">
      <label>📂 Saved Posts</label>
      <div id="saved-list" style="display:flex;flex-direction:column;gap:8px;"></div>
    </div>
    <div class="card">
      <label>⏰ Scheduled Posts</label>
      <div id="sched-list" style="display:flex;flex-direction:column;gap:8px;"></div>
    </div>
  </div>

  <!-- SETTINGS TAB -->
  <div class="panel" id="p-settings">
    <div class="card">
      <label>📢 Saved Channels</label>
      <div id="ch-list" style="display:flex;flex-direction:column;gap:6px;"></div>
      <div class="row">
        <input id="in-new-ch" placeholder="@channel বা -100...">
        <button class="btn green" id="btn-add-ch">➕ Add Channel</button>
      </div>
    </div>
    <div class="card">
      <label>✍️ Persistent Footer</label>
      <input id="in-footer">
      <label>🧩 Own Custom Template ({chapter}, {lecture}, {youtube}, {slide}, {footer})</label>
      <textarea id="in-custom-tpl"></textarea>
      <button class="btn" id="btn-save-cfg">💾 Save Settings</button>
    </div>
  </div>

  <div class="toast" id="toast"></div>

<script>
const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); }
const initData = tg?.initData || "";
let STATE = { cfg: { channels: [], channel_id: "", footer: "", template: "Classic", custom_template: "" }, saved: [], scheduled: [], last_media: null };
let manualEdit = false;
let useForwardedMedia = true;
let loadedMedia = null;

const $ = (id) => document.getElementById(id);
function toast(msg) { const t = $("toast"); t.textContent = msg; t.style.display = "block"; setTimeout(() => t.style.display = "none", 2600); }
async function api(path, body = {}) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, initData }) });
  return await r.json();
}
const esc = (s = "") => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const link = (u) => '<a href="' + esc(u) + '">Click Here</a>';
const mIcon = (m) => m?.type === "video" ? "🎬" : m?.type === "document" ? "📎" : m?.type === "photo" ? "🖼" : "📝";

function activeMedia() {
  if (loadedMedia) return loadedMedia;
  if (useForwardedMedia && STATE.last_media) return STATE.last_media;
  return null;
}

function renderMediaBox() {
  const m = loadedMedia || STATE.last_media;
  if (m) {
    $("media-box").innerHTML =
      '<div class="media-top">' +
        '<div><span class="item-title">' + mIcon(m) + " " + esc(m.label || m.type) + '</span> <span class="badge">No Sender</span></div>' +
        '<button class="btn red" style="padding:4px 8px;font-size:11px;" id="btn-clr-media">Clear</button>' +
      '</div>' +
      '<label class="check"><input type="checkbox" id="chk-use-media" ' + (useForwardedMedia ? "checked" : "") + '> এই মিডিয়া পোস্টে যোগ করুন</label>';
    $("chk-use-media").addEventListener("change", (e) => { useForwardedMedia = e.target.checked; });
    $("btn-clr-media").addEventListener("click", async () => {
      loadedMedia = null;
      STATE.last_media = null;
      await api("/api/media/clear");
      renderMediaBox();
      toast("Media cleared");
    });
  } else {
    $("media-box").innerHTML =
      '<div class="item-sub">বটে সরাসরি যেকোনো <b>ভিডিও/ছবি Forward</b> করে দিন — এখানে অটোমেটিক চলে আসবে এবং চ্যানেলে কোনো <b>Forwarded from</b> ট্যাগ দেখাবে না!</div>';
  }
}

function buildButtons() {
  const btns = [];
  if ($("chk-btns").checked) {
    if ($("in-yt").value.trim()) btns.push({ text: "▶️ Watch Video", url: $("in-yt").value.trim(), style: "danger" });
    if ($("in-sl").value.trim()) btns.push({ text: "📄 Download Slide", url: $("in-sl").value.trim(), style: "primary" });
  }
  if ($("in-ebtn-txt").value.trim() && $("in-ebtn-url").value.trim()) {
    btns.push({ text: $("in-ebtn-txt").value.trim(), url: $("in-ebtn-url").value.trim(), style: "success" });
  }
  return btns;
}

function buildPreview() {
  if (manualEdit) return;
  const tpl = $("sel-tpl").value;
  const d = { chapter: $("in-ch").value.trim(), lecture: $("in-lec").value.trim(), youtube: $("in-yt").value.trim(), slide: $("in-sl").value.trim() };
  const foot = STATE.cfg.footer || "";
  if (tpl === "Custom") {
    const vals = { "{chapter}": d.chapter, "{lecture}": d.lecture, "{youtube}": d.youtube ? link(d.youtube) : "", "{slide}": d.slide ? link(d.slide) : "", "{footer}": foot };
    const rows = [];
    for (let l of (STATE.cfg.custom_template || "").split("\\n")) {
      let skip = false;
      for (const [k, v] of Object.entries(vals)) { if (l.includes(k)) { if (!v) { skip = true; break; } l = l.split(k).join(v); } }
      if (!skip) rows.push(l);
    }
    $("in-preview").value = rows.join("\\n").trim();
    return;
  }
  const L = [];
  if (tpl === "Modern") {
    if (d.chapter) L.push("📚 <b>Chapter:</b> " + esc(d.chapter));
    if (d.lecture) L.push("🎓 <b>Lecture:</b> " + esc(d.lecture));
    if ((d.chapter || d.lecture) && (d.youtube || d.slide)) L.push("");
    if (d.youtube) L.push("🎬 <b>YouTube Video:</b> " + link(d.youtube));
    if (d.slide) L.push("📑 <b>Class Slide / Notes:</b> " + link(d.slide));
    if (foot) { if (L.length) L.push(""); L.push("<blockquote>" + foot + "</blockquote>"); }
  } else if (tpl === "Minimal") {
    if (d.chapter) L.push("• <b>Chapter:</b> " + esc(d.chapter));
    if (d.lecture) L.push("• <b>Lecture:</b> " + esc(d.lecture));
    if (d.youtube) L.push("• <b>Video:</b> " + link(d.youtube));
    if (d.slide) L.push("• <b>Slide:</b> " + link(d.slide));
    if (foot) { if (L.length) L.push(""); L.push(foot); }
  } else {
    if (d.chapter) L.push("📖 <b>Chapter:</b> " + esc(d.chapter));
    if (d.lecture) L.push("📝 <b>Lecture:</b> " + esc(d.lecture));
    if (d.chapter || d.lecture) L.push("━━━━━━━━━━━━━━");
    if (d.youtube) L.push("▶️ <b>Video Class:</b> " + link(d.youtube));
    if (d.slide) L.push("📂 <b>Lecture Slide:</b> " + link(d.slide));
    if (foot) L.push("━━━━━━━━━━━━━━", foot);
  }
  $("in-preview").value = L.join("\\n").trim();
}

function renderAll() {
  renderMediaBox();
  const chs = STATE.cfg.channels || [];
  $("sel-ch").innerHTML = chs.length
    ? chs.map((c) => '<option value="' + esc(c) + '"' + (c === STATE.cfg.channel_id ? " selected" : "") + ">" + esc(c) + "</option>").join("")
    : '<option value="">No channel (Add in Settings)</option>';
  $("sel-tpl").value = STATE.cfg.template || "Classic";
  $("in-footer").value = STATE.cfg.footer || "";
  $("in-custom-tpl").value = STATE.cfg.custom_template || "";

  $("ch-list").innerHTML = chs.length
    ? chs.map((c, i) => '<div class="item"><span class="item-title">' + esc(c) + '</span><button class="btn red" style="padding:5px 9px;font-size:11px;" onclick="delCh(' + i + ')">Remove</button></div>').join("")
    : '<div class="item-sub">No channels added yet.</div>';

  $("saved-list").innerHTML = STATE.saved.length
    ? STATE.saved.map((p, i) => '<div class="item"><div><div class="item-title">' + mIcon(p.media) + " " + esc(p.title) + '</div></div><div style="display:flex;gap:5px;"><button class="btn" style="padding:6px 9px;font-size:11px;" onclick="loadSaved(' + i + ')">Edit</button><button class="btn green" style="padding:6px 9px;font-size:11px;" onclick="pubSaved(' + i + ')">Post</button><button class="btn red" style="padding:6px 9px;font-size:11px;" onclick="delSaved(' + i + ')">✕</button></div></div>').join("")
    : '<div class="item-sub">No saved posts yet.</div>';

  $("sched-list").innerHTML = STATE.scheduled.length
    ? STATE.scheduled.map((x) => '<div class="item"><div><div class="item-title">' + mIcon(x.media) + " " + esc(x.title) + '</div><div class="item-sub">' + esc(x.channel_id) + " • " + new Date(x.run_at).toLocaleString() + '</div></div><button class="btn red" style="padding:6px 9px;font-size:11px;" onclick="delSched(\\'' + x.id + '\\')">Cancel</button></div>').join("")
    : '<div class="item-sub">No scheduled posts.</div>';

  buildPreview();
}

async function loadState() {
  const res = await api("/api/state");
  if (!res.ok) return toast(res.error || "Failed to load");
  STATE = res;
  renderAll();
}

window.delCh = async (i) => {
  const next = [...STATE.cfg.channels]; next.splice(i, 1);
  const r = await api("/api/settings", { channels: next });
  if (r.ok) { STATE.cfg = r.cfg; renderAll(); toast("Channel removed"); }
};
window.loadSaved = (i) => {
  const p = STATE.saved[i]; if (!p) return;
  manualEdit = true;
  loadedMedia = p.media || (p.photo_id ? { type: "photo", file_id: p.photo_id, label: "Photo" } : null);
  useForwardedMedia = true;
  $("in-preview").value = p.html_text || "";
  renderMediaBox();
  document.querySelector('[data-tab="compose"]').click();
  toast("Loaded into editor!");
};
window.pubSaved = async (i) => {
  const p = STATE.saved[i]; if (!p) return;
  const r = await api("/api/publish", { channel_id: $("sel-ch").value, html_text: p.html_text, media: p.media, photo_id: p.photo_id, buttons: p.buttons || [] });
  toast(r.ok ? "🚀 Published (No Sender)!" : "❌ " + r.error);
};
window.delSaved = async (i) => {
  const r = await api("/api/saved/delete", { index: i });
  if (r.ok) { STATE.saved = r.saved; renderAll(); toast("Deleted"); }
};
window.delSched = async (id) => {
  const r = await api("/api/schedule/delete", { id });
  if (r.ok) { STATE.scheduled = STATE.scheduled.filter((x) => x.id !== id); renderAll(); toast("Schedule cancelled"); }
};

document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tab,.panel").forEach((el) => el.classList.remove("active"));
  b.classList.add("active");
  $("p-" + b.dataset.tab).classList.add("active");
}));

["in-ch", "in-lec", "in-yt", "in-sl", "sel-tpl"].forEach((id) => {
  $(id).addEventListener("input", () => { manualEdit = false; buildPreview(); });
  $(id).addEventListener("change", () => { manualEdit = false; buildPreview(); });
});
$("in-preview").addEventListener("input", () => { manualEdit = true; });

$("btn-copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("in-preview").value || "").catch(() => {});
  toast("📋 Copied!");
});

$("btn-pub").addEventListener("click", async () => {
  const r = await api("/api/publish", {
    channel_id: $("sel-ch").value,
    html_text: $("in-preview").value,
    media: activeMedia(),
    media_url: $("in-media-url").value.trim(),
    buttons: buildButtons(),
  });
  toast(r.ok ? "🚀 Published (No Sender) to " + r.channel_id : "❌ " + r.error);
});

$("btn-save").addEventListener("click", async () => {
  const title = prompt("Post Title:", $("in-ch").value.trim() || activeMedia()?.label || "Saved Post");
  if (!title) return;
  const r = await api("/api/saved/add", {
    title,
    html_text: $("in-preview").value,
    media: activeMedia(),
    media_url: $("in-media-url").value.trim(),
    buttons: buildButtons(),
  });
  if (r.ok) { STATE.saved = r.saved; renderAll(); toast("💾 Saved!"); }
});

$("btn-sched").addEventListener("click", async () => {
  const dt = $("in-sched").value;
  if (!dt) return toast("⏰ Select date & time first");
  const r = await api("/api/schedule", {
    channel_id: $("sel-ch").value,
    title: $("in-ch").value.trim() || activeMedia()?.label || $("sel-ch").value,
    html_text: $("in-preview").value,
    media: activeMedia(),
    media_url: $("in-media-url").value.trim(),
    buttons: buildButtons(),
    run_at: new Date(dt).toISOString(),
  });
  if (r.ok) { STATE.scheduled.push(r.item); renderAll(); toast("⏰ Scheduled!"); }
  else toast("❌ " + r.error);
});

$("btn-add-ch").addEventListener("click", async () => {
  const val = $("in-new-ch").value.trim();
  if (!val) return;
  const r = await api("/api/settings", { channel_id: val });
  if (r.ok) { STATE.cfg = r.cfg; $("in-new-ch").value = ""; renderAll(); toast("✅ Channel added!"); }
});

$("btn-save-cfg").addEventListener("click", async () => {
  const r = await api("/api/settings", { footer: $("in-footer").value, custom_template: $("in-custom-tpl").value });
  if (r.ok) { STATE.cfg = r.cfg; renderAll(); toast("✅ Settings saved!"); }
});

loadState();
</script>
</body>
</html>`;

// ============================================================================
// Worker Entrypoint (HTTP + Scheduled Cron)
// ============================================================================
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return new Response("OK - Telegram Post Maker Pro + Mini App (Video & No-Sender Forward) Running!");
    }

    if (req.method === "GET" && url.pathname === "/app") {
      return new Response(MINI_APP_HTML, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (req.method === "GET" && url.pathname === "/setup") {
      if (!env.BOT_TOKEN) return new Response("Error: BOT_TOKEN missing", { status: 500 });
      try {
        await tg(env, "setWebhook", { url: `${url.origin}/webhook`, drop_pending_updates: true });
        await tg(env, "setChatMenuButton", {
          menu_button: {
            type: "web_app",
            text: "📱 Post App",
            web_app: { url: `${url.origin}/app` },
          },
        }).catch(() => {});
        return new Response(
          `✅ Success!\nWebhook: ${url.origin}/webhook\nMini App: ${url.origin}/app\n\nOpen Telegram and send /start!`,
          { headers: { "Content-Type": "text/plain; charset=utf-8" } }
        );
      } catch (e) {
        return new Response(`❌ ${e.message}`, { status: 500 });
      }
    }

    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      return handleApi(req, env, url.pathname);
    }

    if (req.method === "POST" && url.pathname === "/webhook") {
      try {
        const u = await req.json();
        if (u.message) ctx.waitUntil(onMsg(env, u.message, url.origin));
        else if (u.callback_query) ctx.waitUntil(onCb(env, u.callback_query, url.origin));
      } catch (e) {
        console.error(e);
      }
      return new Response("OK");
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_event, env, _ctx) {
    const all = await getScheduledAll(env);
    if (!all.length) return;
    const now = Date.now();
    const remaining = [];
    for (const item of all) {
      if (item.run_at <= now) {
        try {
          const media = item.media || (item.photo_id ? { type: "photo", file_id: item.photo_id } : null);
          await sendPost(env, item.channel_id, item.html_text, media, buildPostButtonsMarkup(item.buttons));
          await sendTxt(env, item.uid, `⏰✅ <b>Scheduled post published (No Sender)!</b>\n📢 <code>${esc(item.channel_id)}</code>`).catch(() => {});
        } catch (e) {
          await sendTxt(env, item.uid, `⏰❌ <b>Scheduled post failed:</b> <code>${esc(e.message)}</code>`).catch(() => {});
        }
      } else {
        remaining.push(item);
      }
    }
    if (remaining.length !== all.length) {
      await saveScheduledAll(env, remaining);
    }
  },
};
