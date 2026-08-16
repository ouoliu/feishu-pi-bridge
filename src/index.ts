#!/usr/bin/env node
/**
 * feishu-pi-bridge éˆ¥í²” æ¤‹ç‚°åŠŸ éˆ«í²” pi coding agent å¦—ãƒ¦å¸´é£í²¨
 *
 * é€í²¯é¸ä¾Šç´°
 * - ç»‰ä½½äº°é©å­˜å¸´é¥ç‚²í²¤í²
 * - ç¼‡ã‚ˆäº° @bot é¥ç‚²í²¤í²
 * - é—æ›å´±é—å›¨å¯”ç¼í²­é‡å­˜æŸŠ
 * - æµ¼æ°³ç˜½å¯¤å‰ç”»
 */
import { loadConfig, type BridgeConfig } from './config.js';
import { PiAdapter } from './agent/pi-adapter.js';
import { SessionStore } from './session/store.js';
import { initialState, reduce, finalizeIfRunning } from './card/run-state.js';
import { renderCard } from './card/run-renderer.js';
import type { AgentRun } from './agent/types.js';
import * as Lark from '@larksuiteoapi/node-sdk';

let cfg: BridgeConfig;
let token = '';
let tokenExp = 0;
let currentRun: AgentRun | null = null;

const adapter = new PiAdapter();
const sessions = new SessionStore();

/** å§£å¿é‡œ chat éˆí²€é‚ç‰ˆç§·é­í²¯ ID */
const chatLastMsg = new Map<string, string>();
/** éˆí²€æ©æˆí²¤å‹­æ‚Šæ©å›©æ®‘ message_idé”›å ¥æ§»å§í²¢ WS + polling é–²å¶…í²¤å¶…í²¤å‹­æ‚Šé”›í²‰ */
const processedMsgIds = new Set<string>();

// éˆ¹í²€éˆ¹í²€éˆ¹í²€ æ¤‹ç‚°åŠŸ API éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€

async function getToken(): Promise<string> {
  if (token && Date.now() < tokenExp - 300000) return token;
  const r = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
  });
  const d = await r.json() as { code: number; tenant_access_token: string; expire: number };
  token = d.tenant_access_token;
  tokenExp = Date.now() + d.expire * 1000;
  return token;
}

async function addReaction(messageId: string, emoji = 'MUSCLE'): Promise<void> {
  const t = await getToken();
  await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${messageId}/reactions`, {
    method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reaction_type: { emoji_type: emoji } }),
  }).catch(() => {});
}

/** é™æˆ¦í²€ä½¸å´±é—å›§åŸŒé¸å›§ç•¾ chat */
async function sendCard(chatId: string, cardJson: string): Promise<string> {
  const t = await getToken();
  const r = await fetch('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
    method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ receive_id: chatId, msg_type: 'interactive', content: cardJson }),
  });
  const d = await r.json() as { code: number; data?: { message_id?: string } };
  if (d.code !== 0) { console.error(`  éˆ¿ç‹…ç¬ é—ï¼„å¢–æ¾¶è¾«è§¦: code=${d.code}`); return ''; }
  return d.data?.message_id ?? '';
}

/** æ¶“å©ç´¶é¥å‰§å¢–é’ä¼´í²£ç‚°åŠŸé”›å²ƒç¹‘é¥í² img_key */
async function uploadImage(filePath: string): Promise<string | null> {
  try {
    const t = await getToken();
    const { readFileSync } = await import('node:fs');
    const blob = new Blob([readFileSync(filePath)]);
    const form = new FormData();
    form.append('image_type', 'message');
    form.append('image', blob, 'image.png');
    const r = await fetch('https://open.feishu.cn/open-apis/im/v1/images', {
      method: 'POST', headers: { Authorization: `Bearer ${t}` },
      body: form,
    });
    const d = await r.json() as { code: number; data?: { image_key?: string } };
    if (d.code === 0 && d.data?.image_key) {
      console.error(`  é¦ƒæŸ¤é””í² é¥å‰§å¢–å®¸è¹­ç¬‚æµ¼í² : ${d.data.image_key.slice(0, 20)}éˆ¥í²¦`);
      return d.data.image_key;
    }
    console.error(`  éˆ¿ç‹…ç¬ é¥å‰§å¢–æ¶“å©ç´¶æ¾¶è¾«è§¦: code=${d.code}`);
  } catch (e) { console.error(`  éˆ¿ç‹…ç¬ é¥å‰§å¢–æ¶“å©ç´¶é–¿æ¬’í²¯í²¯:`, (e as Error).message); }
  return null;
}

async function updateCard(messageId: string, cardJson: string): Promise<void> {
  if (!messageId) return;
  const t = await getToken();
  await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${messageId}`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ msg_type: 'interactive', content: cardJson }),
  }).catch(() => {});
}

/** ç‘™ï½†ç€½å¨‘å Ÿä¼…é‚å›¨æ¹° */
function parseText(body: { content?: string }): string {
  let text = body?.content ?? '';
  try { text = JSON.parse(text).text || text; } catch {}
  return text;
}

/** æµ åº¡æµ˜é—å›¨ç§·é­í²¯æ¶“í²­é»æ„¬å½‡ image_key */
function parseImageKey(body: { content?: string }): string | null {
  try { return JSON.parse(body?.content ?? '').image_key ?? null; }
  catch { return null; }
}

/** æ¶“å¬­æµ‡æ¤‹ç‚°åŠŸé¥å‰§å¢–é’ç‰ˆæ¹°é¦í²° */
async function downloadImage(messageId: string, imageKey: string): Promise<string | null> {
  try {
    const t = await getToken();
    const r = await fetch(
      `https://open.feishu.cn/open-apis/im/v1/messages/${messageId}/resources/${imageKey}?type=image`,
      { headers: { Authorization: `Bearer ${t}` } }
    );
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    const { join } = await import('node:path');
    const path = join('/tmp', `feishu-img-${Date.now()}.png`);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path, buf);
    console.error(`  é¦ƒæŸ¤é””í² é¥å‰§å¢–å®¸è¹­ç¬…æí²½: ${path} (${buf.length} bytes)`);
    return path;
  } catch (e) { console.error(`  éˆ¿ç‹…ç¬ æ¶“å¬­æµ‡é¥å‰§å¢–æ¾¶è¾«è§¦:`, (e as Error).message); return null; }
}

/** å¦«í²€éŒãƒ¦ç§·é­í²¯é„í²¯éšï¹€æ¹ªé§è—‰æ‚•é—æ›å”´ */
function isAllowed(chatId: string, senderOpenId?: string): boolean {
  const wl = cfg.whitelist;
  if (!wl || (wl.chatIds.length === 0 && wl.userIds.length === 0)) {
    return true; // é§è—‰æ‚•é—æ›Ÿæ¹­é–°å¶‡ç–†é”›å±½åé–®ã„¦æ–ç›í²Œ
  }
  let allowed = true;
  if (wl.chatIds.length > 0) {
    allowed = wl.chatIds.includes(chatId);
  }
  if (wl.userIds.length > 0 && senderOpenId) {
    allowed = allowed && wl.userIds.includes(senderOpenId);
  }
  return allowed;
}

/** å¦«í²€éŒãƒ§å…¢é‘±å©ƒç§·é­í²¯é„í²¯éší²¦ @æµœí²† bot */
function isMentionedInGroup(text: string): boolean {
  // æ¤‹ç‚°åŠŸ @ éç…ç´¡: @_user_xxx é´í²– @_all
  if (text.includes('@_all') || text.includes('@all')) return false;
  return text.includes('@');
}

// éˆ¹í²€éˆ¹í²€éˆ¹í²€ å¨‘å Ÿä¼…æ¾¶å‹­æ‚Š éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€

async function handleMessageWithSender(text: string, messageId: string, chatId: string, senderId: string, imagePath?: string | null): Promise<void> {
  console.error(`\né¦ƒæ‘¡ [${chatId.slice(-8)}] ${text.slice(0, 60)}${imagePath ? ' é¦ƒæŸ¤é””í²' : ''}`);

  await addReaction(messageId, 'MUSCLE');
  console.error('  é¦ƒæŒ­ ç›ã„¦å„');

  // é’æ¿†í²§å¬ªå´±é—í²‡
  let cardId = await sendCard(chatId, JSON.stringify({
    schema: '2.0', config: { wide_screen_mode: true },
    body: { elements: [
      { tag: 'markdown', content: 'é¦ƒæŒ­ **å§ï½…æ¹ªé¬æ¿Ší²€å†§è…‘...**' },
      { tag: 'markdown', content: 'ç’‡é£â—¢ç»›í²‰...', text_size: 'notation' },
    ]},
  }));
  console.error('  é¦ƒæ° é—ï¼„å¢–');

  const sessionEntry = sessions.get(chatId);
  const sessionFile = sessionEntry?.sessionFile;
  const prompt = `<bridge_context>\nchat_id: ${chatId}\nchat_type: group\nsender_id: ${senderId}\n</bridge_context>\n\n${text}`;

  // ç’æ¿ç¶æ©æ„¯í²¡å±½å¢ å®¸å‰æ¹é¨å‹«æµ˜é—å›¨æƒæµ è®¹ç´é¢ã„¤ç°¬å¦«í²€å¨´å¬«æŸŠé¢ç†¸åšé¨å‹«æµ˜é—í²‡
  const beforeImages = new Set<string>();
  try {
    const { readdirSync } = await import('node:fs');
    const { extname } = await import('node:path');
    for (const f of readdirSync(cfg.cwd)) {
      if (['.png', '.jpg', '.jpeg', '.gif', '.svg'].includes(extname(f).toLowerCase())) {
        beforeImages.add(f);
      }
    }
  } catch {}

  let state = initialState;
  let updateTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingJson = '';

  const flushCard = async () => {
    if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
    if (!pendingJson || !cardId) return;
    await updateCard(cardId, pendingJson);
    pendingJson = '';
  };
  const scheduleUpdate = (json: string) => {
    pendingJson = json;
    if (!updateTimer) updateTimer = setTimeout(flushCard, 300);
  };

  currentRun = adapter.run({ prompt, cwd: cfg.cwd, sessionId: sessionFile, images: imagePath ? [imagePath] : undefined });

  try {
    for await (const evt of currentRun.events) {
      if (evt.type === 'system' && evt.sessionId) {
        // æ·‡æ¿†ç“¨ session é‚å›¦æ¬¢ç’ºí²¯å¯°å‹¶ç´™æµ í² adapter æ©æ–¿æ´–é¨í²„ sessionId éè·ºç–„é„í²¯é‚å›¦æ¬¢ç’ºí²¯å¯°å‹¶ç´š
        sessions.set(chatId, evt.sessionId, cfg.cwd);
        await sessions.save(); continue;
      }
      if (evt.type === 'usage') continue;
      state = reduce(state, evt);
      const rawCard = renderCard(state) as Record<string, unknown>;
      const el = (rawCard.body as { elements: unknown[] }).elements;
      el.push({ tag: 'hr' });
      el.push({ tag: 'markdown', content: 'é¦ƒí²¤í²– feishu-pi-bridge', text_size: 'notation' });
      scheduleUpdate(JSON.stringify(rawCard));
    }
    // éˆí²€ç¼å ¢å§¸é¬ä¾Šç´°éå Ÿç«»é—„í²¤ pending ç€¹æ°­æ¤‚é£í²¨é”›å±½å•€é™æˆ¦í²€ä½¸ç•¬é´æ„¬å´±é—í²‡
    state = finalizeIfRunning(state);
    if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
    const finalCard = renderCard(state) as Record<string, unknown>;
    const elements = finalCard.body as { elements: unknown[] };

    // å¦«í²€å¨´å¬«æŸŠé¢ç†¸åšé¨å‹«æµ˜é—å›§è‹Ÿæ¶“å©ç´¶é’ä¼´í²£ç‚°åŠŸ
    const newImages: string[] = [];
    try {
      const { readdirSync, statSync } = await import('node:fs');
      const { extname, join } = await import('node:path');
      for (const f of readdirSync(cfg.cwd)) {
        if (!['.png', '.jpg', '.jpeg', '.gif', '.svg'].includes(extname(f).toLowerCase())) continue;
        if (beforeImages.has(f)) continue;
        // é™í²ªæ¾¶å‹­æ‚Š 3 ç»‰æ‘å”´é¨å‹¬æŸŠé‚å›¦æ¬¢
        const age = Date.now() - statSync(join(cfg.cwd, f)).mtimeMs;
        if (age < 60000) newImages.push(join(cfg.cwd, f));
      }
    } catch {}

    // æ¶“å©ç´¶é¥å‰§å¢–éªè·ºå´Ÿé™í²¬é™æˆ¦í²€ä½¸æµ˜é—å›¨ç§·é­í²¯
    const imageKeys: string[] = [];
    for (const imgPath of newImages.slice(0, 3)) { // éˆí²€æ¾¶í²š 3 å¯®í² 
      const key = await uploadImage(imgPath);
      if (key) imageKeys.push(key);
    }

    // é—ï¼„å¢–æ¶”å¬ªæ‚—é—æ› å«­é™æˆæµ˜é—å›¨ç§·é­í²¯é”›å å´±é—å›¦ç¬‰é€í²¯é¸ä½¸å”´å®“å±½æµ˜é—å›·ç´š
    if (imageKeys.length > 0) {
      console.error(`  é¦ƒæŸ¤é””í² é™æˆ¦í²€í² ${imageKeys.length} å¯®çŠ²æµ˜...`);
      const t = await getToken();
      for (const imgKey of imageKeys) {
        await fetch('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
          method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            receive_id: chatId, msg_type: 'image',
            content: JSON.stringify({ image_key: imgKey }),
          }),
        }).catch(() => {});
      }
    }
    elements.elements.push(
      { tag: 'hr' },
      { tag: 'markdown', content: 'é¦ƒí²¤í²– feishu-pi-bridge', text_size: 'notation' }
    );
    // é™æˆæŸŠå¨‘å Ÿä¼…æµ ï½†æµ›é‡å­˜æŸŠéƒÑƒå´±é—å›·ç´™PATCH éƒçŠ³ç¡¶é‡å­˜æŸŠå¨‘å Ÿä¼…é’æ¥„ã€ƒé½æ¨¿í²¦ä¾Šç´š
    await sendCard(chatId, JSON.stringify(finalCard));
    console.error(`  é‰í²… ç€¹å±¾åš${newImages.length > 0 ? ` (${imageKeys.length} å¯®çŠ²æµ˜)` : ''}`);
  } catch (err) {
    console.error(`  é‰‚í²Œ é–¿æ¬’í²¯í²¯:`, (err as Error).message);
    if (cardId) {
      await updateCard(cardId, JSON.stringify({
        schema: '2.0', config: { wide_screen_mode: true },
        body: { elements: [
          { tag: 'markdown', content: 'é‰‚í²Œ **æ¾¶å‹­æ‚Šé‘æ´ªæ•Š**' },
          { tag: 'markdown', content: (err as Error).message, text_size: 'notation' },
          { tag: 'hr' },
          { tag: 'markdown', content: 'é¦ƒí²¤í²– feishu-pi-bridge', text_size: 'notation' },
        ]},
      }));
    }
  } finally { currentRun = null; }
}

async function handleSlash(text: string, chatId: string): Promise<boolean> {
  const cmd = text.trim().toLowerCase();
  const footer = 'é¦ƒí²¤í²– feishu-pi-bridge';
  const card = (title: string, body: string) => JSON.stringify({
    schema: '2.0', config: { wide_screen_mode: true },
    body: { elements: [
      { tag: 'markdown', content: `**${title}**` },
      { tag: 'markdown', content: body },
      { tag: 'hr' },
      { tag: 'markdown', content: footer, text_size: 'notation' },
    ]},
  });

  if (cmd === '/new' || cmd === '/reset') {
    sessions.delete(chatId); await sessions.save();
    await sendCard(chatId, card('é¦ƒæ”§ æµ¼æ°³ç˜½å®¸æŸ¥å™¸ç¼ƒí²®', ''));
    return true;
  }
  if (cmd === '/status') {
    const e = sessions.get(chatId);
    await sendCard(chatId, card('é¦ƒæ³ é˜èˆµí²€í²', e
      ? `æ¶“å©ƒí²¬â€³í²¯ç¡…ç˜½: \`${e.sessionFile.slice(-20)}\`\né©í²®è¤°í²•: \`${e.cwd}\``
      : 'é†å‚›æ£¤å¨²æ˜ç©¬æµ¼æ°³ç˜½'));
    return true;
  }
  if (cmd === '/whitelist') {
    const wl = cfg.whitelist;
    if (!wl || (wl.chatIds.length === 0 && wl.userIds.length === 0)) {
      await sendCard(chatId, card('é¦ƒæµ é§è—‰æ‚•é—æ› å§¸é¬í²', 'é¦ƒæ• **é§è—‰æ‚•é—æ›Ÿæ¹­éší²¯é¢í²¨**\nè¤°æ’³å¢ éµí²€éˆå¤äº°æ¾¶â•æ½é™í²¯ç€µç¡…ç˜½éŠ†í²‚'));
    } else {
      const parts: string[] = [];
      if (wl.chatIds.length > 0) parts.push(`**éä½½í²®å“¥æ®‘ç¼‡ã‚ˆäº°/ç»‰ä½½äº° (${wl.chatIds.length}):**\n${wl.chatIds.map(id => `\`${id}\``).join('\n')}`);
      if (wl.userIds.length > 0) parts.push(`**éä½½í²®å“¥æ®‘é¢ã„¦åŸ› (${wl.userIds.length}):**\n${wl.userIds.map(id => `\`${id}\``).join('\n')}`);
      await sendCard(chatId, card('é¦ƒæµ é§è—‰æ‚•é—æ› å§¸é¬í²', parts.join('\n\n')));
    }
    return true;
  }
  if (cmd === '/help') {
    await sendCard(chatId, card('é›æˆ’æŠ¤é¸å›§å´¡',
      'é©å­˜å¸´é™æˆç§·é­í²¯é¥ç‚²í²¤å³”n`/new` é–²å¶‡ç–†\n`/status` é˜èˆµí²€ä¹—n`/whitelist` éŒãƒ§æ¹…é§è—‰æ‚•é—æ˜n`/help` ç”¯í²®é”í²©'));
    return true;
  }
  return false;
}

// éˆ¹í²€éˆ¹í²€éˆ¹í²€ WebSocket æµœå¬©æ¬¢ç’ãˆ¤æ§„é”›å £Ğ’éæŠ½í²¦æ ¨í²¬ï¼„í²§ä½½äº°é™æˆ å¹‡é”›í²‰ éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€
//
// æ¤‹ç‚°åŠŸé¨í²„ im/v1/chats API æ¶“å¶„ç´°é’æ¥€åš­æ©æ¨»ç—…éˆå¤‰æ¢æµ£æ›Ÿç§·é­í²¯é¨í²„ p2p é‘±å©‚ã‰é”›í²Œ
// éµí²€æµ ãƒ§å‡½ REST æí²®ç’‡í²¢æµ¼æ°¶æ•Šæ©å›©æ•¤é´é£æ®‘æ££æ ¨æ½¯ç»‰ä½½äº°å¨‘å Ÿä¼…éŠ†í²‚
//
// ç‘™ï½…å–…é”›æ°¬æƒé”í²¨ WSClient ç’ãˆ¤æ§„ im.message.receive_v1 æµœå¬©æ¬¢é”›í²Œ
// ç€¹ç‚´æ¤‚éºãƒ¦æ•¹éµí²€éˆå¤‹æº€é£ã„¤æ±‰çší²« @ / ç»‰ä½½äº° / ç¼‡ã‚ˆäº°æ¶“í²­é¨å‹¬æŸŠå¨‘å Ÿä¼…éŠ†í²‚
// REST æí²®ç’‡í²¢æµ£æ»€è´Ÿéæˆç°³é”›å²€æˆ·ç¼í²­é·å¤Šå½‡å®¸èŒ¬ç…¡é‘±å©‚ã‰é–²å²€æ®‘é˜å——å½¶å¨‘å Ÿä¼…éŠ†í²‚

function setupWebSocket(): void {
  const eventDispatcher = new Lark.EventDispatcher({
    encryptKey: (cfg as any).encryptKey || '',
    verificationToken: (cfg as any).verificationToken || '',
  }).register({
    'im.message.receive_v1': async (data: any) => {
      try {
        const msg = data?.message;
        if (!msg) return;
        const chatId: string = msg.chat_id;
        const messageId: string = msg.message_id;
        if (processedMsgIds.has(messageId)) return;
        processedMsgIds.add(messageId);
        const senderOpenId: string | undefined = data?.sender?.sender_id?.open_id;
        const isGroup = msg.chat_type === 'group';
        // é§è—‰æ‚•é—æ›Ÿí²£í²€éŒí²¥
        if (!isAllowed(chatId, senderOpenId ?? '')) {
          console.error(`[WS] é¦ƒæ¯‡ é§è—‰æ‚•é—æ›Ÿå«¤é´í²ª: chat=${chatId.slice(-8)} sender=${senderOpenId?.slice(-8) ?? '?'}`);
          return;
        }
        // ç¼‡ã‚ˆäº°é”›æ°¬å½§æ¾¶å‹­æ‚Š @bot é¨å‹¬ç§·é­í²¯
        if (isGroup && !msg.mentions?.some((m: any) => m.id?.open_id === cfg.appId)) {
          return;
        }
        // é»æ„¬å½‡é‚å›¨æ¹°/é¥å‰§å¢–
        let text = '';
        let imagePath: string | null = null;
        if (msg.message_type === 'text') {
          try { text = JSON.parse(msg.content)?.text || ''; }
          catch { text = msg.content; }
        } else if (msg.message_type === 'image') {
          let imgKey: string | undefined;
          try { imgKey = JSON.parse(msg.content).image_key; } catch {}
          if (imgKey) imagePath = await downloadImage(messageId, imgKey);
        } else if (msg.message_type === 'post') {
          try {
            const parsed = JSON.parse(msg.content);
            const title = parsed?.title || '';
            const blocks: any[] = Array.isArray(parsed?.content) ? parsed.content : [];
            const textParts = blocks.flatMap((b: any) =>
              Array.isArray(b) ? b.filter((p: any) => p?.tag === 'text').map((p: any) => p.text) : []
            ).filter(Boolean);
            text = [title, ...textParts].filter(Boolean).join('\n');
          } catch { text = ''; }
        }
        if (!text && !imagePath) return;
        chatLastMsg.set(chatId, messageId);
        console.error(`[WS] é¦ƒæ‘  ${isGroup ? 'ç¼‡í²¤' : 'ç»‰í²'}é‘±í²Š: ${text?.slice(0, 60) ?? '(é¥å‰§å¢–)'}`);
        if (await handleSlash(text, chatId)) return;
        await handleMessageWithSender(text, messageId, chatId, senderOpenId ?? 'unknown', imagePath);
      } catch (e) {
        console.error('[WS] æµœå¬©æ¬¢æ¾¶å‹­æ‚Šé–¿æ¬’í²¯í²¯:', (e as Error)?.message ?? e);
      }
    },
  });
  const wsClient = new Lark.WSClient({
    appId: cfg.appId,
    appSecret: cfg.appSecret,
    domain: cfg.tenant === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu,
    eventDispatcher,
    loggerLevel: Lark.LoggerLevel.info,
  });
  wsClient.start({ eventDispatcher })
    .then(() => console.error('é‰í²… WebSocket æµœå¬©æ¬¢ç’ãˆ¤æ§„å®¸æ’æƒé”í²¨'))
    .catch((e: Error) => console.error('é‰‚í²Œ WebSocket éší²¯é”ã„¥ã‘ç’ãƒ¯ç´™çå—•ç··ç’§í²– REST æí²®ç’‡í²¢é”›í²‰:', e.message));
}

// éˆ¹í²€éˆ¹í²€éˆ¹í²€ æí²®ç’‡í²¢ éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€éˆ¹í²€

/** é‘¾å³°å½‡ bot é”çŠ²å†é¨å‹¬å¢éˆå¤äº°æ¾¶í²© */
async function fetchChats(): Promise<string[]> {
  const chats: string[] = [];
  try {
    const t = await getToken();
    let pageToken = '';
    for (let i = 0; i < 5; i++) { // éˆí²€æ¾¶æ°­ç…¡ 5 æ¤¤í²µ
      const params = new URLSearchParams({ page_size: '50' });
      if (pageToken) params.set('page_token', pageToken);
      const r = await fetch(`https://open.feishu.cn/open-apis/im/v1/chats?${params}`,
        { headers: { Authorization: `Bearer ${t}` } });
      const d = await r.json() as { code: number; data?: { items?: Array<{ chat_id: string }>; page_token?: string } };
      if (d.code !== 0 || !d.data?.items) break;
      for (const c of d.data.items) chats.push(c.chat_id);
      pageToken = d.data.page_token ?? '';
      if (!pageToken) break;
    }
  } catch {}
  return chats;
}

interface MsgItem {
  message_id: string; chat_type?: string; msg_type?: string;
  sender: { sender_type: string; id?: string }; body?: { content?: string };
}

async function fetchMessages(chatId: string): Promise<MsgItem[]> {
  const t = await getToken();
  const r = await fetch(
    `https://open.feishu.cn/open-apis/im/v1/messages?container_id_type=chat&container_id=${chatId}&page_size=10&sort_type=ByCreateTimeDesc`,
    { headers: { Authorization: `Bearer ${t}` } }
  );
  const d = await r.json() as { code: number; data?: { items?: MsgItem[] } };
  return (d.code === 0 && d.data?.items) ? d.data.items : [];
}

async function main() {
  console.log('éˆºæ–ºæ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™½');
  console.log('éˆºí²‘   feishu-pi-bridge                  éˆºí²‘');
  console.log('éˆºæ°£æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æ™²éˆºæ„¨æš†\n');

  cfg = await loadConfig();
  console.log(`é‰í²… App: ${cfg.appId} (${cfg.tenant})`);

  if (!(await adapter.isAvailable())) {
    console.error('é‰‚í²Œ pi agent æ¶“å¶…å½²é¢í²¨'); process.exit(1);
  }
  console.log(`é‰í²… ${adapter.displayName}`);
  await sessions.load();
  console.log(`é‰í²… æµ¼æ°³ç˜½å®¸æ’å§æçµ—);

  // é§è—‰æ‚•é—æ› å§¸é¬í²
  const wl = cfg.whitelist;
  if (wl && (wl.chatIds.length > 0 || wl.userIds.length > 0)) {
    console.log(`é¦ƒæ•€ é§è—‰æ‚•é—æ›å‡¡éší²¯é¢í²¨:`);
    if (wl.chatIds.length > 0) console.log(`   éä½½í²®å“¥æ®‘é‘±å©‚ã‰: ${wl.chatIds.join(', ')}`);
    if (wl.userIds.length > 0) console.log(`   éä½½í²®å“¥æ®‘é¢ã„¦åŸ›: ${wl.userIds.join(', ')}`);
  } else {
    console.log(`é¦ƒæ• é§è—‰æ‚•é—æ›Ÿæ¹­éší²¯é¢í²¨ (éµí²€éˆå¤äº°æ¾¶â•æ½é™í²¯ç€µç¡…ç˜½)`);
  }

  // é›ã„¦æ¹¡é¬Ñ†ç–†ç’‡ãˆ¡å¢éˆå¤äº°æ¾¶â•‹ç´™é–å‘­æƒˆç¼‡ã‚ˆäº° + session æ¶“í²­ç’æ¿ç¶é¨å‹­í²§ä½½äº°é”›í²‰
  const pollAll = async () => {
    // ç¼‡ã‚ˆäº°é”›æ°«ç²  API é‘¾å³°å½‡
    const groupChats = await fetchChats();
    // ç»‰ä½½äº°é”›æ°«ç²  session ç’æ¿ç¶æ¶“í²­é‘¾å³°å½‡é”›å•m/v1/chats æ¶“å¶ˆç¹‘é¥í² p2p é‘±å©‚ã‰é”›í²‰
    const savedChats = Object.keys(sessions.getAll());
    const chats = [...new Set([...groupChats, ...savedChats])];
    
    if (chats.length === 0) {
      console.error('éˆ¿ç‹…ç¬ Bot å¨Œâ„ƒæ¹é”çŠ²å†æµ è®³ç¶é‘±å©‚ã‰éŠ†å‚í²¯é”‹å¦¸ bot é·å¤ŠåŸŒç¼‡ã‚ˆäº°é´æ «í²§ä½½äº°ç€¹å†¦í²€í²‚');
      return;
    }

    for (const chatId of chats) {
      try {
        const msgs = await fetchMessages(chatId);
        let seenLast = !chatLastMsg.has(chatId);
        const reversed = [...msgs].reverse();

        for (const m of reversed) {
          if (m.sender.sender_type === 'app') continue;
          const text = parseText(m.body ?? {});
          // ç’ºå® ç¹ƒç»¯è¤ç²ºå¨‘å Ÿä¼…é”›å í²¦å‚˜í²€å¯ˆxx é–­í²€ç’‡í²· bot æ©æ¶šå…¢éŠ†å¶ç´š
          if (!text || text.startsWith('{') && text.includes('"template"')) continue;

          if (!seenLast) {
            if (m.message_id === chatLastMsg.get(chatId)) seenLast = true;
            continue;
          }
          if (!chatLastMsg.has(chatId)) {
            chatLastMsg.set(chatId, m.message_id);
            continue;
          }

          chatLastMsg.set(chatId, m.message_id);
          const isGroup = m.chat_type === 'group';
          const senderOpenId = m.sender?.id;

          // é§è—‰æ‚•é—æ›Ÿí²£í²€éŒãƒ¯ç´™éší²« sender æ·‡â„ƒä¼…é”›í²‰
          if (!isAllowed(chatId, senderOpenId)) {
            console.error(`  é¦ƒæ¯‡ é§è—‰æ‚•é—æ›Ÿå«¤é´í²ª: chat=${chatId.slice(-8)} sender=${senderOpenId?.slice(-8) ?? '?'}`);
            continue;
          }

          // ç¼‡ã‚ˆäº°é”›æ°¬å½§é¥ç‚²í²¤í² @bot é¨å‹¬ç§·é­í²¯
          if (isGroup && !isMentionedInGroup(text)) continue;

          // å¦«í²€å¨´å¬ªæµ˜é—å›¨ç§·é­í²¯
          const isImage = m.msg_type === 'image';
          let imagePath: string | null = null;
          if (isImage) {
            const imgKey = parseImageKey(m.body ?? {});
            if (imgKey) imagePath = await downloadImage(m.message_id, imgKey);
          }

          // æ¾§ç‚²å§ sender æ¶“å©ç¬…é‚í²‡
          const senderId = m.sender?.id ?? 'unknown';
          if (await handleSlash(text, chatId)) continue;
          await handleMessageWithSender(text, m.message_id, chatId, senderId, imagePath);
        }
      } catch { /* per-chat error */ }
    }
  };

  // éší²¯é”í²¨ WebSocket æµœå¬©æ¬¢ç’ãˆ¤æ§„é”›å œå¯Œéãƒ¥å½›é”›å±½ç–„éƒèˆµå¸´é€å‰í²§ä½½äº°/ç¼‡ã‚ˆäº°é‚ç‰ˆç§·é­í²¯é”›í²‰
  setupWebSocket();

  // æ££æ ¨í²¬â€³æ¬¢æ©í²Ÿ 3s ç’í²© bot éˆå¤‹æ¤‚é—‚ç£‹å¹é™í²– chats
  setTimeout(() => {
    pollAll();
    setInterval(pollAll, 5000); // å§£í² 5 ç»‰æ•ç–†ç’‡ãˆ¡å¢éˆå¤äº°æ¾¶â•‹ç´™éæˆç°³é”›í²‰
  }, 3000);

  console.log('é¦ƒæ”§ å¯®í²€æ¿®å¬­ç–†ç’‡ãˆ¡å¢éˆå¤äº°æ¾¶í²© (5s)...é”›åœµebSocket æ¶“ç»˜å¸¹é–«ä½¸å‡¡éší²¯é”í²¨é”›å¡¡n');
}

main().catch(e => { console.error('é‰‚í²Œ æ¾¶è¾«è§¦:', e); process.exit(1); });
