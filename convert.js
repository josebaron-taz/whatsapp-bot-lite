// Translates between Baileys' message format and the simple one bot.js uses.
// Baileys writes phone ids as number@s.whatsapp.net, bot.js as number@c.us.

const toBotId = (jid) =>
  (jid || "").replace(/:\d+(?=@)/, "").replace(/@s\.whatsapp\.net$/, "@c.us");
const toBaileysId = (id) => id.replace(/@c\.us$/, "@s.whatsapp.net");

// Returns null for things that are not a message to act on.
function toBotMessage(m, { normalizeMessageContent, getContentType }) {
  const chat = toBotId(m.key?.remoteJid);
  const content = normalizeMessageContent(m.message);
  if (!chat || !content) return null; // still locked, deleted, or a system notice
  const type = getContentType(content);
  if (!type || type === "protocolMessage" || type === "reactionMessage") return null;

  const text = content.conversation || content.extendedTextMessage?.text;
  const fromMe = Boolean(m.key.fromMe);
  return {
    id: { _serialized: `${chat}_${m.key.id}`, remote: chat },
    fromMe,
    from: fromMe ? "me" : chat,
    to: fromMe ? chat : "me",
    type: text ? "chat" : type,
    body: text || "",
    timestamp: Number(m.messageTimestamp) || undefined,
    isStatus: chat === "status@broadcast",
    broadcast: Boolean(m.broadcast),
  };
}

module.exports = { toBotId, toBaileysId, toBotMessage };
