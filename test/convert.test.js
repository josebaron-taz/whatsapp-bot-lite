// Real Baileys message shapes, run through the real converter and bot.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createBot } = require("../bot");
const { toBotMessage, toBotId, toBaileysId } = require("../convert");

const ANN = "200@s.whatsapp.net", LID = "555@lid", GROUP = "120363@g.us", STATUS = "status@broadcast";
const hi = { conversation: "hi" };

async function repliesTo(key, message = hi, extra = {}) {
  const lib = await import("baileys");
  const sent = [];
  const client = {
    info: { wid: { _serialized: "100@c.us" } },
    getContactLidAndPhone: async () => [{ pn: "200@c.us" }],
    sendMessage: async (to) => (sent.push(toBaileysId(to)), {}),
  };
  const bot = createBot({
    client, ask: async () => "reply", log: { log() {}, error() {} },
    config: { ownerName: "B", ownerId: null, ignore: new Set(), timezone: "Africa/Accra", replyMs: 5, onlineMs: 0, stopMs: 1000 },
  });
  const msg = toBotMessage({ key: { id: "X", fromMe: false, ...key }, message, messageTimestamp: Math.floor(Date.now() / 1000), ...extra }, lib);
  if (msg) await bot.handle(msg);
  await new Promise((r) => setTimeout(r, 30));
  return sent;
}

test("ids convert both ways and drop the device number", () => {
  assert.equal(toBotId("200:7@s.whatsapp.net"), "200@c.us");
  assert.equal(toBotId("555:3@lid"), "555@lid");
  assert.equal(toBaileysId("200@c.us"), ANN);
});

test("personal texts are answered in the same chat", async () => {
  assert.deepEqual(await repliesTo({ remoteJid: ANN }), [ANN]);
  assert.deepEqual(await repliesTo({ remoteJid: LID }), [LID]);
  assert.deepEqual(await repliesTo({ remoteJid: ANN }, { extendedTextMessage: { text: "hi" } }), [ANN]);
  assert.deepEqual(await repliesTo({ remoteJid: ANN }, { ephemeralMessage: { message: { extendedTextMessage: { text: "hi" } } } }), [ANN]);
});

const silent = {
  status: [{ remoteJid: STATUS, participant: ANN }],
  "status by lid": [{ remoteJid: STATUS, participant: LID }, { extendedTextMessage: { text: "hi" } }],
  group: [{ remoteJid: GROUP, participant: ANN }],
  "stop in a group": [{ remoteJid: GROUP, participant: ANN }, { conversation: "stop" }],
  "own status": [{ remoteJid: STATUS, fromMe: true }],
  "own group text": [{ remoteJid: GROUP, fromMe: true }, { conversation: "stop" }],
  channel: [{ remoteJid: "1@newsletter" }],
  "broadcast list": [{ remoteJid: ANN }, hi, { broadcast: true }],
  image: [{ remoteJid: ANN }, { imageMessage: { caption: "hi" } }],
  reaction: [{ remoteJid: ANN }, { reactionMessage: { text: "x" } }],
  "deleted message notice": [{ remoteJid: ANN }, { protocolMessage: { type: 0 } }],
  "locked message": [{ remoteJid: ANN }, null],
  "old message": [{ remoteJid: ANN }, hi, { messageTimestamp: 1000 }],
};
for (const [name, args] of Object.entries(silent)) {
  test(`no reply: ${name}`, async () => assert.deepEqual(await repliesTo(...args), []));
}
