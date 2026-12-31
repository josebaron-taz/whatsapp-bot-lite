// All of the bot's decisions live here. index.js connects it to WhatsApp.

const STOP_WORDS = new Set(["stop", "/stop", "stop bot", "bot stop", "@bot stop"]);
const OFF_WORDS = new Set(["/off", "/pause"]); // until switched on again
const RESUME_WORDS = new Set(["/on", "/resume", "/start"]);
const HISTORY_LIMIT = 16;

// store keeps what is switched off across restarts: { load(), save(state) }
function createBot({ client, ask, search, config, log = console, store }) {
  const history = new Map(); // chat -> [{role, content}]
  const pending = new Map(); // chat -> {texts, chatId, due, timer}
  const stopped = new Map(); // chat -> {until, byOwner}
  const idCache = new Map(); // raw WhatsApp id -> phone id
  const seen = new Set(); // ids of messages already handled
  const botTexts = []; // texts the bot is sending, to tell them from yours
  let stoppedUntil = 0; // whole bot; Infinity = until /resume
  let lastOwnerActivity = 0;

  const saved = store?.load() || {};
  if (saved.off) {
    stoppedUntil = Infinity;
    log.log("The bot is switched OFF. Send /on in your own chat to switch it on.");
  }
  for (const key of saved.offChats || []) stopped.set(key, { until: Infinity, byOwner: true });

  function saveOff() {
    store?.save({
      off: stoppedUntil === Infinity,
      offChats: [...stopped].filter(([, s]) => s.until === Infinity).map(([key]) => key),
    });
  }
  let selfKey = null;

  const minutes = Math.round(config.stopMs / 60000);
  const squash = (s) => s.replace(/\s+/g, " ").trim();

  // WhatsApp may identify the same person as number@c.us or as a hidden
  // something@lid. Turn both into the phone form so they are one chat.
  async function chatKey(id) {
    if (!id.endsWith("@lid")) return id;
    if (idCache.has(id)) return idCache.get(id);
    try {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("lookup timed out")), config.lookupMs ?? 8000);
      });
      const lookup = client.getContactLidAndPhone([id]);
      const [ids] = await Promise.race([lookup, timeout]).finally(() => clearTimeout(timer));
      if (ids?.pn) {
        idCache.set(id, ids.pn);
        return ids.pn;
      }
    } catch (err) {
      log.error(`Could not look up ${id}: ${err.message}`);
    }
    return id;
  }

  const isPersonalChat = (id) =>
    typeof id === "string" && (id.endsWith("@c.us") || id.endsWith("@lid"));

  // The chat a message really belongs to. A status or group message can carry
  // the poster's personal id in "from", so the message's own chat id is checked too.
  // Returns why a message must be skipped, or null if it is a personal text.
  function skipReason(msg) {
    if (msg.isStatus) return "status post";
    if (msg.broadcast) return "broadcast";
    const remote = msg.id?.remote?._serialized ?? msg.id?.remote;
    for (const id of [msg.from, remote]) {
      if (id === undefined && id !== msg.from) continue;
      if (!isPersonalChat(id)) return `not a personal chat (${String(id).split("@")[1] || "unknown"})`;
    }
    if (msg.type !== "chat") return `not text (${msg.type})`;
    if (!(msg.body || "").trim()) return "empty";
    // Old messages delivered late, e.g. after a restart.
    if (msg.timestamp && Date.now() / 1000 - msg.timestamp > 600) return "older than 10 minutes";
    return null;
  }

  // Last line of defence: the bot can only ever write to a personal chat.
  async function send(chatId, text) {
    if (!isPersonalChat(chatId)) throw new Error(`refusing to send to ${chatId}`);
    const entry = squash(text);
    botTexts.push(entry);
    if (botTexts.length > 50) botTexts.shift();
    try {
      const sent = await client.sendMessage(chatId, text);
      if (!sent) throw new Error("WhatsApp did not send it");
    } catch (err) {
      const i = botTexts.indexOf(entry);
      if (i !== -1) botTexts.splice(i, 1);
      throw err;
    }
  }

  function remember(key, role, content) {
    const items = history.get(key) || [];
    items.push({ role, content });
    history.set(key, items.slice(-HISTORY_LIMIT));
  }

  function cancel(key) {
    const p = pending.get(key);
    if (!p) return false;
    clearTimeout(p.timer);
    pending.delete(key);
    return true;
  }

  function cancelAll() {
    for (const key of [...pending.keys()]) cancel(key);
  }

  function isStopped(key) {
    const now = Date.now();
    if (now < stoppedUntil) return true;
    const s = stopped.get(key);
    if (!s) return false;
    if (now < s.until) return true;
    stopped.delete(key);
    return false;
  }

  function stopChat(key, byOwner) {
    stopped.set(key, { until: Date.now() + config.stopMs, byOwner });
    cancel(key);
    log.log(`Stopped in ${key} for ${minutes} minutes`);
  }

  // Commands that control the whole bot. Returns the confirmation, or null.
  function globalCommand(cmd) {
    if (STOP_WORDS.has(cmd)) {
      if (stoppedUntil === Infinity) return "Bot is already OFF. Send /on to switch it on.";
      stoppedUntil = Date.now() + config.stopMs;
      cancelAll();
      return `Bot stopped everywhere for ${minutes} minutes. Send /on to start it sooner.`;
    }
    if (OFF_WORDS.has(cmd)) {
      stoppedUntil = Infinity;
      cancelAll();
      saveOff();
      return "Bot is OFF. It will not reply to anyone until you send /on.";
    }
    if (RESUME_WORDS.has(cmd)) {
      stoppedUntil = 0;
      stopped.clear();
      saveOff();
      return "Bot is ON for everyone.";
    }
    if (cmd === "/clear") {
      history.clear();
      return "Memory cleared for all chats.";
    }
    if (cmd === "/test") {
      if (stoppedUntil === Infinity) return "Bot is connected but OFF. Send /on to switch it on.";
      return Date.now() < stoppedUntil ? `Bot is stopped for up to ${minutes} minutes.` : "Bot is ON.";
    }
    return null;
  }

  // Messages sent from your own WhatsApp (phone, desktop or this bot).
  async function onOwnMessage(msg) {
    const text = (msg.body || "").trim();
    const i = botTexts.indexOf(squash(text));
    if (i !== -1) {
      botTexts.splice(i, 1);
      return;
    }
    if (!isPersonalChat(msg.to)) return;
    // Late copies of old messages say nothing about you being online now.
    if (msg.timestamp && Date.now() / 1000 - msg.timestamp > 600) return;

    const key = await chatKey(msg.to);
    const cmd = text.toLowerCase();
    if (!selfKey) selfKey = await chatKey(client.info.wid._serialized);

    // "Message yourself" chat: controls the whole bot.
    if (key === selfKey) {
      const answer = globalCommand(cmd);
      if (answer) {
        log.log(answer);
        await send(msg.to, answer);
      }
      return;
    }

    // Inside someone's chat: controls that chat only.
    const chatOff = stopped.get(key)?.until === Infinity;
    if (STOP_WORDS.has(cmd)) return chatOff ? undefined : stopChat(key, true);
    if (OFF_WORDS.has(cmd)) {
      cancel(key);
      stopped.set(key, { until: Infinity, byOwner: true });
      saveOff();
      log.log(`Switched off in ${key} until /on`);
      return;
    }
    if (RESUME_WORDS.has(cmd)) {
      stopped.delete(key);
      saveOff();
      log.log(`Resumed in ${key}`);
      return;
    }

    // A normal message from you: you are handling this chat yourself, so stay
    // out of it until you have been quiet there for the stop time.
    lastOwnerActivity = Date.now();
    cancel(key);
    if (!chatOff) {
      stopped.set(key, { until: Date.now() + config.stopMs, byOwner: true });
      log.log(`You are chatting with ${key}, bot stays out for ${minutes} minutes`);
    }
    if (text) remember(key, "assistant", text);
  }

  async function onIncoming(msg) {
    // Personal text only: no groups, status, channels, media or calls.
    const reason = skipReason(msg);
    if (reason) return log.log(`Skipped a message: ${reason}`);
    const text = msg.body.trim();

    const key = await chatKey(msg.from);
    if (config.ignore.has(key)) return log.log(`Skipped ${key}: in IGNORE_NUMBERS`);
    const cmd = text.toLowerCase();

    if (config.ownerId && key === config.ownerId) {
      const answer = globalCommand(cmd);
      if (answer) {
        log.log(answer);
        return send(msg.from, answer);
      }
    } else if (STOP_WORDS.has(cmd)) {
      if (isStopped(key)) return;
      stopChat(key, false);
      return send(msg.from, `Okay, I will stop replying for ${minutes} minutes.`);
    } else if (RESUME_WORDS.has(cmd)) {
      // They can undo their own stop, but not yours.
      if (stopped.get(key)?.byOwner === false) stopped.delete(key);
      if (isStopped(key)) return;
      return send(msg.from, "I am back.");
    } else if (cmd === "/clear") {
      if (isStopped(key)) return;
      history.delete(key);
      return send(msg.from, "Memory cleared.");
    }

    if (isStopped(key)) {
      // Keep both sides of your conversation, so the bot can follow it later.
      if (stopped.get(key)?.byOwner) remember(key, "user", text);
      return log.log(`Skipped ${key}: bot is stopped`);
    }
    schedule(key, msg.from, text);
  }

  // Wait a little, collecting everything they send into one reply.
  function schedule(key, chatId, text) {
    const now = Date.now();
    const old = pending.get(key);
    if (old) clearTimeout(old.timer);

    const online = config.onlineMs > 0 && now - lastOwnerActivity < config.onlineMs;
    const due = online ? old?.due ?? now + config.onlineMs : now + config.replyMs;

    const p = { texts: [...(old?.texts || []), text], chatId, due };
    p.timer = setTimeout(() => {
      reply(key, p).catch((err) => log.error(`Reply to ${key} failed: ${err.message}`));
    }, Math.max(due - now, 0));
    pending.set(key, p);
    log.log(`Message from ${key}, replying in ${Math.round((due - now) / 1000)}s`);
  }

  async function reply(key, p) {
    const question = p.texts.join("\n");
    let answer = null;
    const asked = Date.now();
    try {
      answer = await think(key, question);
    } finally {
      // Replaced or cancelled while the AI was thinking: drop this answer.
      if (pending.get(key) !== p) return;
      pending.delete(key);
    }
    remember(key, "user", question);
    if (!answer) {
      log.error(`No AI provider answered, nothing sent to ${key}`);
      return;
    }
    const answered = Date.now();
    await send(p.chatId, answer);
    remember(key, "assistant", answer);
    const secs = (ms) => (ms / 1000).toFixed(1);
    log.log(`Replied to ${key} (AI ${secs(answered - asked)}s, sending ${secs(Date.now() - answered)}s)`);
  }

  // Ask the AI. It can answer "SEARCH: ..." when it needs current information.
  async function think(key, question) {
    const chat = [...(history.get(key) || []), { role: "user", content: question }];
    const prompt = (extra) => [{ role: "system", content: `${systemPrompt()} ${extra}` }, ...chat];

    if (search) {
      const first = await ask(
        prompt(
          "You cannot see live information yourself, but you can search the web. If a good answer needs current facts " +
            "(news, prices, exchange rates, weather, sports, who holds a title or office now, anything recent or that may have changed), " +
            "reply with only one line: SEARCH: followed by a short search query without any private details. Otherwise just answer."
        )
      );
      const query = first?.match(/^\W*SEARCH:\s*(.+)/im)?.[1];
      if (!query) return first;
      log.log(`Searching the web for ${key}`);
      const found = await search(
        prompt(
          `Search the web for: ${query}. Then answer in at most 80 words, from what you found, with dates for news. ` +
            "Use plain sentences or a short list with dashes. No tables, no links."
        )
      );
      if (found) return found;
    }
    return ask(prompt("You cannot see live information. If the answer needs it, say you cannot check that right now."));
  }

  function systemPrompt() {
    const now = new Date().toLocaleString("en-GB", {
      timeZone: config.timezone,
      dateStyle: "full",
      timeStyle: "short",
    });
    return [
      `You are the AI assistant answering WhatsApp messages for ${config.ownerName}, who is not available right now.`,
      "Reply in the language the person used. Keep it short, friendly and natural, in plain text.",
      `When a message is only a greeting (hello, hi, hey, good morning, how are you), greet them back and tell them ${config.ownerName} isn't available right now, then offer to help, for example: "Hello! ${config.ownerName} isn't available right now. How can I help you?" If the message also contains a question or request, never send that line; respond to the question or request.`,
      `When they ask for ${config.ownerName} or about ${config.ownerName}'s plans, respond to what they actually asked: say ${config.ownerName} isn't available right now and will have to answer that.`,
      `When they ask a general question, just answer it directly and helpfully, without mentioning ${config.ownerName}.`,
      `${config.ownerName} will see this chat, so do not keep offering to pass things on.`,
      `If asked, say honestly that you are ${config.ownerName}'s AI assistant.`,
      `Never invent facts about ${config.ownerName}, and never agree to payments, meetings or promises. Say only ${config.ownerName} can decide those. Refer to ${config.ownerName} by name, not as he or she.`,
      `It is now ${now}.`,
    ].join(" ");
  }

  function alreadySeen(msg) {
    const id = msg.id?._serialized;
    if (!id) return false;
    if (seen.has(id)) return true;
    seen.add(id);
    if (seen.size > 2000) seen.delete(seen.values().next().value);
    return false;
  }

  async function handle(msg) {
    if (alreadySeen(msg)) return;
    try {
      await (msg.fromMe ? onOwnMessage(msg) : onIncoming(msg));
    } catch (err) {
      log.error(`Could not handle a message: ${err.message}`);
    }
  }

  return { handle, cancelAll };
}

module.exports = { createBot };
