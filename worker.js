const DEF_FOOTER = "🔴 AS YOU KNOW, SO YOU READ";
const DEF_TPL = "🔥 <b>NEW CLASS UPLOADED</b>\n\n📘 <b>Chapter:</b> {chapter}\n🎯 <b>Lecture:</b> {lecture}\n\n▶️ <b>YouTube:</b> {youtube}\n📄 <b>Slide PDF:</b> {slide}\n\n{footer}";
const TPLS = ["Classic", "Modern", "Minimal", "Custom"];
const B = {
  create: "📝 Create New Post", direct: "⚡ Direct Custom Post", saved: "📂 Saved Posts",
  ch: "📢 Set Channel", foot: "✍️ Set Footer", chgTpl: "🎨 Change Template", ownTpl: "🧩 Set Own Template",
  skImg: "⏭ Skip Image", skCh: "⏭ Skip Chapter", skLec: "⏭ Skip Lecture", skYt: "⏭ Skip YouTube", skSl: "⏭ Skip Slide",
  cancel: "❌ Cancel", rstFoot: "🔄 Reset Default Footer", empFoot: "🗑 Leave Footer Empty", rstTpl: "🔄 Reset Sample Template",
};
const MEM = new Map();

async function kvGet(env, k, fb = null) {
  try { return env.BOT_KV ? (await env.BOT_KV.get(k, "json")) ?? fb : MEM.has(k) ? MEM.get(k) : fb; }
  catch { return fb; }
}
async function kvPut(env, k, v) { env.BOT_KV ? await env.BOT_KV.put(k, JSON.stringify(v)) : MEM.set(k, v); }
async function getCfg(env, uid) {
  const s = await kvGet(env, `cfg:${uid}`, {});
  return { channel_id: s.channel_id ?? (env.CHANNEL_ID || "").trim(), footer: s.footer ?? DEF_FOOTER, template: s.template ?? TPLS[0], custom_template: s.custom_template ?? DEF_TPL };
}
async function setCfg(env, uid, k, v) { const c = await getCfg(env, uid); c[k] = v; await kvPut(env, `cfg:${uid}`, c); return c; }
const getSess = (env, uid) => kvGet(env, `sess:${uid}`, { state: null, guided: {}, draft: null });
const putSess = (env, uid, s) => kvPut(env, `sess:${uid}`, s);
const getPosts = async (env, uid) => { const p = await kvGet(env, `posts:${uid}`, []); return Array.isArray(p) ? p : []; };

const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function entTag(e) {
  const m = { bold: ["<b>", "</b>"], italic: ["<i>", "</i>"], underline: ["<u>", "</u>"], strikethrough: ["<s>", "</s>"], spoiler: ["<tg-spoiler>", "</tg-spoiler>"], code: ["<code>", "</code>"], blockquote: ["<blockquote>", "</blockquote>"], expandable_blockquote: ["<blockquote expandable>", "</blockquote>"] };
  if (m[e.type]) return m[e.type];
  if (e.type === "pre") return e.language ? [`<pre><code class="language-${esc(e.language)}">`, "</code></pre>"] : ["<pre>", "</pre>"];
  if (e.type === "text_link") return [`<a href="${esc(e.url || "")}">`, "</a>"];
  if (e.type === "custom_emoji") return [`<tg-emoji emoji-id="${esc(e.custom_emoji_id || "")}">`, "</tg-emoji>"];
  return null;
}
function toHtml(text, ents) {
  if (!text) return "";
  if (!Array.isArray(ents) || !ents.length) return esc(text);
  const ev = [];
  ents.forEach((e, i) => {
    const t = entTag(e);
    if (!t) return;
    ev.push({ p: e.offset, o: 1, t: t[0], l: e.length, i }, { p: e.offset + e.length, o: 0, t: t[1], l: e.length, i });
  });
  ev.sort((a, b) => a.p - b.p || a.o - b.o || (a.o ? b.l - a.l || a.i - b.i : a.l - b.l || b.i - a.i));
  let out = "", cur = 0;
  for (const x of ev) { if (x.p > cur) { out += esc(text.slice(cur, x.p)); cur = x.p; } out += x.t; }
  return out + (cur < text.length ? esc(text.slice(cur)) : "");
}
const msgHtml = (m) => typeof m.text === "string" ? toHtml(m.text, m.entities) : typeof m.caption === "string" ? toHtml(m.caption, m.caption_entities) : "";
const normUrl = (r = "") => { const u = r.trim(); if (!u) return null; if (/^https?:\/\//.test(u)) return u; return u.includes(".") && !u.includes(" ") ? `https://${u}` : null; };
const link = (u) => `<a href="${esc(u)}">Click Here</a>`;
function normCh(r = "") {
  const v = r.trim();
  if (!v) return null;
  if (v.startsWith("@") && v.length > 1 && !v.includes(" ")) return v;
  if (/^-?\d+$/.test(v)) return v;
  if (v.includes("t.me/")) { const h = v.replace(/\/+$/, "").split("/").pop(); return h && !h.startsWith("+") ? `@${h}` : null; }
  return null;
}

function renderCustom(tpl, d, foot) {
  const vals = { "{chapter}": d.chapter || "", "{lecture}": d.lecture || "", "{youtube}": d.youtube ? link(d.youtube) : "", "{slide}": d.slide ? link(d.slide) : "", "{footer}": foot || "" };
  const rows = [];
  for (let line of tpl.split("\n")) {
    let skip = false;
    for (const [k, v] of Object.entries(vals)) {
      if (line.includes(k)) { if (!v) { skip = true; break; } line = line.split(k).join(v); }
    }
    if (!skip) rows.push(line);
  }
  const clean = [];
  for (const l of rows) { if (!l.trim() && (!clean.length || !clean[clean.length - 1].trim())) continue; clean.push(l); }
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
    if (foot) { if (L.length) L.push(""); L.push(foot.includes("<") ? foot : `<blockquote>${foot}</blockquote>`); }
  } else if (tpl === "Minimal") {
    if (d.chapter) L.push(`• <b>Chapter:</b> ${d.chapter}`);
    if (d.lecture) L.push(`• <b>Lecture:</b> ${d.lecture}`);
    if (d.youtube) L.push(`• <b>Video:</b> ${link(d.youtube)}`);
    if (d.slide) L.push(`• <b>Slide:</b> ${link(d.slide)}`);
    if (foot) { if (L.length) L.push(""); L.push(foot); }
  } else {
    if (d.chapter) L.push(`📖 <b>Chapter:</b> ${d.chapter}`);
    if (d.lecture) L.push(`📝 <b>Lecture:</b> ${d.lecture}`);
    if (d.chapter || d.lecture) L.push("━━━━━━━━━━━━━━");
    if (d.youtube) L.push(`▶️ <b>Video Class:</b> ${link(d.youtube)}`);
    if (d.slide) L.push(`📂 <b>Lecture Slide:</b> ${link(d.slide)}`);
    if (foot) { L.push("━━━━━━━━━━━━━━", foot); }
  }
  return L.join("\n").trim() || "<i>(Empty Post)</i>";
}

const kbMain = () => ({
  keyboard: [
    [{ text: B.create, style: "success" }, { text: B.direct, style: "primary" }],
    [{ text: B.saved, style: "primary" }, { text: B.ch }],
    [{ text: B.foot }, { text: B.chgTpl }],
    [{ text: B.ownTpl, style: "primary" }],
  ],
  resize_keyboard: true,
});
const kbStep = (sk) => ({ keyboard: [[{ text: sk, style: "primary" }, { text: B.cancel, style: "danger" }]], resize_keyboard: true, one_time_keyboard: true });
const kbCancel = () => ({ keyboard: [[{ text: B.cancel, style: "danger" }]], resize_keyboard: true, one_time_keyboard: true });
const kbFoot = () => ({ keyboard: [[{ text: B.rstFoot, style: "primary" }, { text: B.empFoot, style: "danger" }], [{ text: B.cancel, style: "danger" }]], resize_keyboard: true, one_time_keyboard: true });
const kbTpl = () => ({ keyboard: [[{ text: B.rstTpl, style: "primary" }, { text: B.cancel, style: "danger" }]], resize_keyboard: true, one_time_keyboard: true });
const kbPrev = (sw = true) => ({
  inline_keyboard: [
    [{ text: "💾 Save Post", callback_data: "post:save", style: "primary" }, { text: "🚀 Direct Publish", callback_data: "post:pub", style: "success" }],
    sw ? [{ text: "🔄 Switch Template", callback_data: "post:sw", style: "primary" }, { text: "❌ Cancel", callback_data: "post:x", style: "danger" }] : [{ text: "❌ Cancel", callback_data: "post:x", style: "danger" }],
  ],
});
const kbSaved = (posts) => ({ inline_keyboard: posts.map((p, i) => [{ text: `${p.photo_id ? "🖼" : "📝"} ${p.title || `Post #${i + 1}`}`, callback_data: `saved:v:${i}`, style: "primary" }]) });

async function tg(env, method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || method);
  return d.result;
}
const sendTxt = (env, cid, txt, rm) => tg(env, "sendMessage", { chat_id: cid, text: txt, parse_mode: "HTML", ...(rm ? { reply_markup: rm } : {}) });
const sendPost = (env, cid, txt, pid, rm) => pid ? tg(env, "sendPhoto", { chat_id: cid, photo: pid, caption: txt, parse_mode: "HTML", ...(rm ? { reply_markup: rm } : {}) }) : sendTxt(env, cid, txt, rm);

async function onMsg(env, msg) {
  const cid = msg.chat.id, uid = msg.from.id, txt = (msg.text || "").trim(), s = await getSess(env, uid);

  if (txt === "/start") {
    s.state = null; s.guided = {}; await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    await sendTxt(env, cid, `👋 <b>Welcome, ${esc(msg.from.first_name || "Friend")}!</b>\n\n📢 <b>Channel:</b> <code>${c.channel_id ? esc(c.channel_id) : "Not set"}</code>\n🎨 <b>Template:</b> <b>${esc(c.template)}</b>\n✍️ <b>Footer:</b> ${c.footer || "<i>Empty</i>"}`, kbMain());
    return;
  }
  if (txt === B.cancel || txt === "/cancel") { s.state = null; s.guided = {}; await putSess(env, uid, s); return sendTxt(env, cid, "❌ Cancelled.", kbMain()); }
  if (txt === B.create) { s.state = "IMG"; s.guided = {}; await putSess(env, uid, s); return sendTxt(env, cid, "🖼 <b>Step 1/5: Photo</b>\nSend a photo or tap <b>⏭ Skip Image</b>.", kbStep(B.skImg)); }
  if (txt === B.direct) { s.state = "DIR"; await putSess(env, uid, s); return sendTxt(env, cid, "⚡ <b>Direct Custom Post</b>\nSend text or photo+caption (Premium emojis preserved).", kbCancel()); }
  if (txt === B.saved) {
    s.state = null; await putSess(env, uid, s);
    const p = await getPosts(env, uid);
    return p.length ? sendTxt(env, cid, `📂 <b>Saved Posts (${p.length})</b>`, kbSaved(p)) : sendTxt(env, cid, "📂 No saved posts yet.", kbMain());
  }
  if (txt === B.ch) {
    s.state = "CH"; await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    return sendTxt(env, cid, `📢 <b>Set Channel</b>\nCurrent: <code>${c.channel_id ? esc(c.channel_id) : "Not set"}</code>\nSend <code>@username</code> or ID (<code>-100...</code>).`, kbCancel());
  }
  if (txt === B.foot) {
    s.state = "FOOT"; await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    return sendTxt(env, cid, `✍️ <b>Set Footer</b>\nCurrent: ${c.footer || "<i>Empty</i>"}\nSend new footer text:`, kbFoot());
  }
  if (txt === B.chgTpl) {
    const c = await getCfg(env, uid);
    const nxt = TPLS[(TPLS.indexOf(c.template) + 1 + TPLS.length) % TPLS.length];
    await setCfg(env, uid, "template", nxt);
    return sendTxt(env, cid, `🎨 Template: <b>${esc(nxt)}</b>`, kbMain());
  }
  if (txt === B.ownTpl) {
    s.state = "TPL"; await putSess(env, uid, s);
    const c = await getCfg(env, uid);
    return sendTxt(env, cid, `🧩 <b>Set Own Template</b>\nTags: <code>{chapter}</code> <code>{lecture}</code> <code>{youtube}</code> <code>{slide}</code> <code>{footer}</code>\n\n<b>Current:</b>\n${c.custom_template}`, kbTpl());
  }

  if (s.state === "IMG") {
    if (msg.photo?.length) s.guided.photo_id = msg.photo[msg.photo.length - 1].file_id;
    else if (txt === B.skImg) s.guided.photo_id = null;
    else return sendTxt(env, cid, "⚠️ Send a Photo or tap <b>⏭ Skip Image</b>.", kbStep(B.skImg));
    s.state = "CHP"; await putSess(env, uid, s);
    return sendTxt(env, cid, "📖 <b>Step 2/5: Chapter</b>\nSend chapter name/number or skip.", kbStep(B.skCh));
  }
  if (s.state === "CHP") {
    s.guided.chapter = txt === B.skCh ? null : msgHtml(msg);
    s.state = "LEC"; await putSess(env, uid, s);
    return sendTxt(env, cid, "📝 <b>Step 3/5: Lecture</b>\nSend lecture name/number or skip.", kbStep(B.skLec));
  }
  if (s.state === "LEC") {
    s.guided.lecture = txt === B.skLec ? null : msgHtml(msg);
    s.state = "YT"; await putSess(env, uid, s);
    return sendTxt(env, cid, "🎬 <b>Step 4/5: YouTube Link</b>\nPaste URL or skip.", kbStep(B.skYt));
  }
  if (s.state === "YT") {
    if (txt === B.skYt) s.guided.youtube = null;
    else { const u = normUrl(txt); if (!u) return sendTxt(env, cid, "⚠️ Invalid URL.", kbStep(B.skYt)); s.guided.youtube = u; }
    s.state = "SL"; await putSess(env, uid, s);
    return sendTxt(env, cid, "📑 <b>Step 5/5: Drive / Slide Link</b>\nPaste URL or skip.", kbStep(B.skSl));
  }
  if (s.state === "SL") {
    if (txt === B.skSl) s.guided.slide = null;
    else { const u = normUrl(txt); if (!u) return sendTxt(env, cid, "⚠️ Invalid URL.", kbStep(B.skSl)); s.guided.slide = u; }
    const c = await getCfg(env, uid);
    const out = renderPost(s.guided, c.template, c.footer, c.custom_template);
    s.state = null; s.draft = { html_text: out, photo_id: s.guided.photo_id || null, is_guided: true, fields: { ...s.guided } };
    await putSess(env, uid, s);
    await sendTxt(env, cid, `👀 <b>Preview</b> (${esc(c.template)})`, kbMain());
    return sendPost(env, cid, out, s.draft.photo_id, kbPrev(true)).catch((e) => sendTxt(env, cid, `⚠️ ${esc(e.message)}`, kbMain()));
  }
  if (s.state === "DIR") {
    const pid = msg.photo?.length ? msg.photo[msg.photo.length - 1].file_id : null, h = msgHtml(msg);
    if (!h && !pid) return sendTxt(env, cid, "⚠️ Send text or photo.", kbCancel());
    s.state = null; s.draft = { html_text: h, photo_id: pid, is_guided: false, fields: null };
    await putSess(env, uid, s);
    await sendTxt(env, cid, "👀 <b>Preview</b>", kbMain());
    return sendPost(env, cid, h, pid, kbPrev(false));
  }
  if (s.state === "CH") {
    const t = normCh(txt);
    if (!t) return sendTxt(env, cid, "⚠️ Invalid channel. Use <code>@username</code> or <code>-100...</code>.", kbCancel());
    await setCfg(env, uid, "channel_id", t); s.state = null; await putSess(env, uid, s);
    return sendTxt(env, cid, `✅ Channel set to <code>${esc(t)}</code>.`, kbMain());
  }
  if (s.state === "FOOT") {
    const f = txt === B.rstFoot ? DEF_FOOTER : txt === B.empFoot ? "" : msgHtml(msg);
    await setCfg(env, uid, "footer", f); s.state = null; await putSess(env, uid, s);
    return sendTxt(env, cid, `✅ Footer updated:\n${f || "<i>Empty</i>"}`, kbMain());
  }
  if (s.state === "TPL") {
    const t = txt === B.rstTpl ? DEF_TPL : msgHtml(msg);
    await setCfg(env, uid, "custom_template", t);
    const c = await setCfg(env, uid, "template", "Custom");
    s.state = null; await putSess(env, uid, s);
    const pv = renderCustom(t, { chapter: "Ch-03", lecture: "Lec-02", youtube: "https://youtu.be/x", slide: "https://drive.google.com/x" }, c.footer);
    return sendTxt(env, cid, `✅ <b>Custom Template Active!</b>\n\n${pv}`, kbMain());
  }
  if (s.state === "SAVE") {
    if (!txt || !s.draft) { s.state = null; await putSess(env, uid, s); return sendTxt(env, cid, "⚠️ Cancelled.", kbMain()); }
    const posts = await getPosts(env, uid);
    posts.push({ title: txt.slice(0, 80), html_text: s.draft.html_text, photo_id: s.draft.photo_id });
    await kvPut(env, `posts:${uid}`, posts); s.state = null; await putSess(env, uid, s);
    return sendTxt(env, cid, `✅ Saved as <b>${esc(txt.slice(0, 80))}</b>!`, kbMain());
  }
  return sendTxt(env, cid, "👇 Choose an option below or send /start.", kbMain());
}

async function onCb(env, cq) {
  const data = cq.data || "", uid = cq.from.id, cid = cq.message.chat.id, mid = cq.message.message_id;
  await tg(env, "answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {});

  if (data.startsWith("post:")) {
    const s = await getSess(env, uid), d = s.draft;
    if (data === "post:x") { s.draft = null; s.state = null; await putSess(env, uid, s); await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {}); return sendTxt(env, cid, "❌ Discarded.", kbMain()); }
    if (!d) return sendTxt(env, cid, "⚠️ Draft expired.", kbMain());
    if (data === "post:sw" && d.is_guided && d.fields) {
      const c = await getCfg(env, uid), nxt = TPLS[(TPLS.indexOf(c.template) + 1 + TPLS.length) % TPLS.length];
      await setCfg(env, uid, "template", nxt);
      d.html_text = renderPost(d.fields, nxt, c.footer, c.custom_template);
      await putSess(env, uid, s);
      const m = d.photo_id ? "editMessageCaption" : "editMessageText";
      return tg(env, m, { chat_id: cid, message_id: mid, [d.photo_id ? "caption" : "text"]: d.html_text, parse_mode: "HTML", reply_markup: kbPrev(true) }).catch(() => {});
    }
    if (data === "post:pub") {
      const c = await getCfg(env, uid);
      if (!c.channel_id) return sendTxt(env, cid, "⚠️ Set Channel first!", kbMain());
      try {
        await sendPost(env, c.channel_id, d.html_text, d.photo_id);
        await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {});
        return sendTxt(env, cid, `🚀 Published to <code>${esc(c.channel_id)}</code>!`, kbMain());
      } catch (e) { return sendTxt(env, cid, `❌ Failed: <code>${esc(e.message)}</code>`, kbMain()); }
    }
    if (data === "post:save") { s.state = "SAVE"; await putSess(env, uid, s); return sendTxt(env, cid, "💾 Send a short title for this post:", kbCancel()); }
  }

  if (data.startsWith("saved:")) {
    const [, act, idxStr] = data.split(":"), posts = await getPosts(env, uid);
    if (act === "b") return posts.length ? sendTxt(env, cid, `📂 <b>Saved (${posts.length})</b>`, kbSaved(posts)) : sendTxt(env, cid, "📂 Empty.", kbMain());
    const i = Number(idxStr), p = posts[i];
    if (!p) return sendTxt(env, cid, "⚠️ Post not found.");
    if (act === "v") return sendPost(env, cid, p.html_text, p.photo_id, { inline_keyboard: [[{ text: "🚀 Publish", callback_data: `saved:p:${i}`, style: "success" }, { text: "🗑 Delete", callback_data: `saved:d:${i}`, style: "danger" }], [{ text: "🔙 Back", callback_data: "saved:b", style: "primary" }]] });
    if (act === "p") {
      const c = await getCfg(env, uid);
      if (!c.channel_id) return sendTxt(env, cid, "⚠️ Set Channel first!", kbMain());
      return sendPost(env, c.channel_id, p.html_text, p.photo_id).then(() => sendTxt(env, cid, `🚀 Published <b>${esc(p.title)}</b>!`, kbMain())).catch((e) => sendTxt(env, cid, `❌ ${esc(e.message)}`, kbMain()));
    }
    if (act === "d") {
      posts.splice(i, 1); await kvPut(env, `posts:${uid}`, posts);
      await tg(env, "editMessageReplyMarkup", { chat_id: cid, message_id: mid }).catch(() => {});
      return posts.length ? sendTxt(env, cid, `🗑 Deleted <b>${esc(p.title)}</b>.`, kbSaved(posts)) : sendTxt(env, cid, `🗑 Deleted <b>${esc(p.title)}</b>.`, kbMain());
    }
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) return new Response("OK - Telegram Post Maker Bot Running!");
    if (req.method === "GET" && url.pathname === "/setup") {
      if (!env.BOT_TOKEN) return new Response("Error: BOT_TOKEN missing", { status: 500 });
      try { await tg(env, "setWebhook", { url: `${url.origin}/webhook`, drop_pending_updates: true }); return new Response(`✅ Webhook connected: ${url.origin}/webhook`); }
      catch (e) { return new Response(`❌ ${e.message}`, { status: 500 }); }
    }
    if (req.method === "POST" && url.pathname === "/webhook") {
      try {
        const u = await req.json();
        if (u.message) ctx.waitUntil(onMsg(env, u.message));
        else if (u.callback_query) ctx.waitUntil(onCb(env, u.callback_query));
      } catch (e) { console.error(e); }
      return new Response("OK");
    }
    return new Response("Not Found", { status: 404 });
  },
};
  
