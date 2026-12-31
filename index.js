const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true, override: true });
const pino = require("pino");
const qrcode = require("qrcode-terminal");
const { providersFromEnv, createAI, createSearch } = require("./ai");
const { createBot } = require("./bot");
const { loadConfig } = require("./config");
const { toBotId, toBaileysId, toBotMessage } = require("./convert");

const SESSION = path.join(__dirname, "session");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const providers = providersFromEnv();
if (!providers.length) {
  console.error("Add GEMINI_API_KEY or GROQ_API_KEY to .env first.");
  process.exit(1);
}
console.log(`AI: ${providers.map((p) => `${p.name} (${p.model})`).join(", then ")}`);

let baileys;
let sock = null;
let open = false;
let closing = false;
let retries = 0;
const phoneOf = new Map(); // hidden @lid id -> phone id
const sentMessages = new Map(); // WhatsApp may ask us to repeat a sent message

function keep(map, key, value, limit) {
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

// The few WhatsApp actions bot.js needs.
const client = {
  info: { wid: { _serialized: "" } },
  async sendMessage(chatId, text) {
    for (let i = 0; i < 60 && !open; i++) await sleep(500); // short reconnects
    if (!open) throw new Error("not connected to WhatsApp");
    const sent = await sock.sendMessage(toBaileysId(chatId), { text });
    if (sent?.key?.id) keep(sentMessages, sent.key.id, sent.message, 200);
    return sent;
  },
  async getContactLidAndPhone([lid]) {
    const pn = phoneOf.get(lid) || toBotId(await sock.signalRepository.lidMapping.getPNForLID(lid));
    return [{ lid, pn: pn || undefined }];
  },
};
const search = createSearch();
console.log(`Web search: ${search ? "on" : "off (needs GROQ_API_KEY)"}`);

// Remembers what you switched off, so a restart does not switch it back on.
const STATE = path.join(__dirname, "state.json");
const store = {
  load() {
    if (!fs.existsSync(STATE)) return {};
    try {
      return JSON.parse(fs.readFileSync(STATE, "utf8"));
    } catch (err) {
      console.error(`state.json is unreadable (${err.message}), staying OFF to be safe.`);
      return { off: true };
    }
  },
  save(state) {
    fs.writeFileSync(`${STATE}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${STATE}.tmp`, STATE);
  },
};
const bot = createBot({ client, ask: createAI(providers), search, config: loadConfig(), store });

function onMessages({ messages }) {
  for (const m of messages) {
    const chat = toBotId(m.key?.remoteJid);
    const alt = toBotId(m.key?.remoteJidAlt);
    if (chat.endsWith("@lid") && alt.endsWith("@c.us")) keep(phoneOf, chat, alt, 5000);

    const msg = toBotMessage(m, baileys);
    if (msg) bot.handle(msg);
    else if (!m.message && !m.key?.fromMe && /@(c\.us|lid)$/.test(chat)) {
      console.log("A personal message arrived locked, waiting for WhatsApp to unlock it...");
    }
  }
}

async function connect() {
  const { makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore, DisconnectReason } = baileys;
  fs.mkdirSync(SESSION, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await useMultiFileAuthState(SESSION);
  const logger = pino({ level: "silent" });

  sock = makeWASocket({
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    logger,
    markOnlineOnConnect: false, // keep notifications coming to your phone
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false, // old chats are not needed, saves memory
    getMessage: async (key) => sentMessages.get(key.id),
  });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("messages.upsert", onMessages);
  sock.ev.on("connection.update", ({ connection, qr, lastDisconnect }) => {
    if (closing) return;
    if (qr) {
      console.log("Scan with WhatsApp > Linked devices > Link a device:");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      open = true;
      retries = 0;
      const me = toBotId(sock.user.id);
      client.info.wid._serialized = me;
      if (sock.user.lid) phoneOf.set(toBotId(sock.user.lid), me);
      console.log(`Linked to WhatsApp number: ${me.split("@")[0]}`);
      console.log("WhatsApp connected. Bot is running.");
    }
    if (connection === "close") {
      open = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(SESSION, { recursive: true, force: true });
        return shutdown(1, "WhatsApp logged this bot out. Start it again and scan a new QR code.");
      }
      let wait = Math.min(2 ** retries++, 30) * 1000;
      if (code === DisconnectReason.restartRequired) wait = 0; // normal right after scanning
      if (code === DisconnectReason.connectionReplaced) {
        wait = 60000;
        console.error("Another copy of this bot is using the same login. Stop one of them.");
      }
      if (wait) console.log(`Connection closed (${code ?? "unknown"}), reconnecting in ${wait / 1000}s...`);
      setTimeout(() => {
        if (!closing) connect().catch((err) => shutdown(1, `Could not reconnect: ${err.message}`));
      }, wait);
    }
  });
}

async function shutdown(code, why) {
  if (closing) return;
  closing = true;
  console.log(why);
  bot.cancelAll();
  await sleep(300); // let the login files finish saving
  try {
    sock?.end();
  } catch {}
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0, "Stopping..."));
process.on("SIGTERM", () => shutdown(0, "Stopping..."));

(async () => {
  console.log("Starting...");
  baileys = await import("baileys");
  await connect();
})().catch((err) => shutdown(1, `Could not start: ${err.message}`));
