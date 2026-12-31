const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createBot } = require("../bot");
const { createAI, createSearch, providersFromEnv, tidy } = require("../ai");
const { loadConfig } = require("../config");

const ME = "100@c.us", ANN = "200@c.us", BOB = "300@c.us", OWNER = "900@c.us";
const quiet = { log() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(overrides = {}, ask, store, search) {
  const sent = [], asked = [];
  let bot;
  const client = {
    info: { wid: { _serialized: ME } },
    getContactLidAndPhone: async ([id]) => id === "hang@lid" ? new Promise(() => {}) : [{ lid: id, pn: id === "ann@lid" ? ANN : undefined }],
    // Like WhatsApp, echo the bot's own message back as message_create.
    sendMessage: async (to, body) => {
      sent.push([to, body]);
      await bot.handle({ fromMe: true, to, body });
      return {};
    },
  };
  const config = {
    ownerName: "Sam", ownerId: OWNER, ignore: new Set(), timezone: "Africa/Accra",
    replyMs: 20, onlineMs: 0, stopMs: 200, ...overrides,
  };
  bot = createBot({
    client, config, log: quiet, store, search,
    ask: ask || (async (m) => { asked.push(m); return `re: ${m.at(-1).content}`; }),
  });
  const from = (id, body, extra = {}) =>
    bot.handle({ fromMe: false, from: id, to: ME, type: "chat", body, ...extra });
  const mine = (to, body) => bot.handle({ fromMe: true, to, body });
  return { sent, asked, from, mine };
}

test("replies to a personal text", async () => {
  const b = setup();
  await b.from(ANN, "hi");
  await sleep(50);
  assert.deepEqual(b.sent, [[ANN, "re: hi"]]);
});

test("ignores groups, status, channels, media, ignored and old messages", async () => {
  const b = setup({ ignore: new Set([BOB]) });
  await b.from("1@g.us", "x");
  await b.from("status@broadcast", "x");
  await b.from("1@newsletter", "x");
  await b.from(ANN, "caption", { type: "image" });
  await b.from(BOB, "x");
  await b.from(ANN, "x", { timestamp: Date.now() / 1000 - 3600 });
  await sleep(50);
  assert.deepEqual(b.sent, []);
});

test("quick messages become one reply, and history is kept", async () => {
  const b = setup();
  await b.from(ANN, "one");
  await b.from(ANN, "two");
  await sleep(50);
  assert.deepEqual(b.sent, [[ANN, "re: one\ntwo"]]);
  await b.from(ANN, "three");
  await sleep(50);
  assert.deepEqual(b.asked[1].slice(1).map((m) => m.role), ["user", "assistant", "user"]);
});

test("contact says stop: silent there, others still served, then restarts", async () => {
  const b = setup();
  await b.from(ANN, "Stop");
  assert.match(b.sent[0][1], /stop replying/);
  await b.from(ANN, "hello?");
  await b.from(BOB, "hi");
  await sleep(50);
  assert.deepEqual(b.sent.slice(1), [[BOB, "re: hi"]]);
  await sleep(200);
  await b.from(ANN, "back?");
  await sleep(50);
  assert.deepEqual(b.sent.at(-1), [ANN, "re: back?"]);
});

test("you stop one chat silently, across lid and phone ids; contact cannot undo", async () => {
  const b = setup();
  await b.from("ann@lid", "hi");
  await b.mine(ANN, "/stop");
  await b.from("ann@lid", "/resume");
  await b.from("ann@lid", "hello?");
  await sleep(50);
  assert.deepEqual(b.sent, []);
  await b.mine("ann@lid", "/resume");
  await b.from(ANN, "now?");
  await sleep(50);
  assert.deepEqual(b.sent, [[ANN, "re: now?"]]);
});

test("stop in your own chat stops everything for the stop time", async () => {
  const b = setup();
  await b.from(ANN, "hi");
  await b.mine(ME, "stop");
  await b.from(BOB, "hi");
  await sleep(50);
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0][0], ME);
  await sleep(200);
  await b.from(BOB, "hi");
  await sleep(50);
  assert.deepEqual(b.sent.at(-1), [BOB, "re: hi"]);
});

test("owner number: /pause lasts until /resume", async () => {
  const b = setup();
  await b.from(OWNER, "/pause");
  await sleep(250);
  await b.from(ANN, "hi");
  await sleep(50);
  assert.equal(b.sent.length, 1);
  await b.from(OWNER, "/resume");
  await b.from(ANN, "hi");
  await sleep(50);
  assert.deepEqual(b.sent.at(-1), [ANN, "re: hi"]);
});

test("your manual reply cancels the bot, even while the AI is thinking", async () => {
  const b = setup({}, async () => { await sleep(60); return "late"; });
  await b.from(ANN, "hi");
  await sleep(40);
  await b.mine(ANN, "I am here");
  await sleep(80);
  assert.deepEqual(b.sent, []);
});

test("online: waits the long delay; the bot's own replies do not count as you", async () => {
  const b = setup({ onlineMs: 150 });
  await b.from(ANN, "a");
  await sleep(50);
  assert.equal(b.sent.length, 1);
  await b.from(ANN, "b");
  await sleep(50);
  assert.equal(b.sent.length, 2);
  await b.mine(BOB, "hey");
  await b.from(ANN, "c");
  await sleep(60);
  assert.equal(b.sent.length, 2);
  await sleep(140);
  assert.deepEqual(b.sent.at(-1), [ANN, "re: c"]);
});

test("a hanging contact lookup does not block the reply", async () => {
  const b = setup({ lookupMs: 20 });
  await b.from("hang@lid", "hi");
  await sleep(50);
  assert.deepEqual(b.sent, [["hang@lid", "re: hi"]]);
});

test("the same message seen twice gets one reply", async () => {
  const b = setup();
  const id = { _serialized: "A", remote: ANN };
  await b.from(ANN, "hi", { id });
  await b.from(ANN, "hi", { id });
  await sleep(50);
  assert.deepEqual(b.sent, [[ANN, "re: hi"]]);
});

test("chatting yourself keeps the bot out until you are quiet for the stop time", async () => {
  const b = setup();
  await b.mine(ANN, "hey Ann");
  await sleep(130);
  await b.mine(ANN, "still here"); // restarts the 200 ms stop time
  await sleep(130);
  await b.from(ANN, "ok"); // 260 ms after the first message, 130 after the second
  await b.from(BOB, "hi");
  await sleep(40);
  assert.deepEqual(b.sent, [[BOB, "re: hi"]]);
  await sleep(80);
  await b.from(ANN, "anyone?");
  await sleep(50);
  assert.deepEqual(b.sent.at(-1), [ANN, "re: anyone?"]);
  assert.deepEqual(b.asked.at(-1).slice(1).map((m) => m.content), ["hey Ann", "still here", "ok", "anyone?"]);
});

test("the bot's own replies never silence it, and /resume brings it back early", async () => {
  const b = setup();
  for (const t of ["a", "b", "c"]) {
    await b.from(ANN, t);
    await sleep(40);
  }
  assert.equal(b.sent.length, 3);
  await b.mine(ANN, "me now");
  await b.mine(ANN, "/resume");
  await b.from(ANN, "d");
  await sleep(40);
  assert.deepEqual(b.sent.at(-1), [ANN, "re: d"]);
});

test("/off survives restarts, stop cannot shorten it, /on ends it", async () => {
  let disk = {};
  const store = { load: () => JSON.parse(JSON.stringify(disk)), save: (s) => (disk = s) };
  await setup({}, undefined, store).mine(ME, "/off");
  const b = setup({}, undefined, store); // restart
  await b.mine(ME, "stop");
  await sleep(250); // longer than the stop time
  await b.from(ANN, "hi");
  await sleep(50);
  assert.deepEqual(b.sent.map(([to]) => to), [ME]);
  await b.mine(ME, "/on");
  const c = setup({}, undefined, store); // restart again
  await c.from(ANN, "hi");
  await sleep(50);
  assert.deepEqual(c.sent, [[ANN, "re: hi"]]);
});

test("/off in one chat lasts through your own messages and restarts, others are served", async () => {
  let disk = {};
  const store = { load: () => JSON.parse(JSON.stringify(disk)), save: (s) => (disk = s) };
  await setup({}, undefined, store).mine(ANN, "/off");
  const b = setup({}, undefined, store);
  await b.mine(ANN, "hey");
  await sleep(250);
  await b.from(ANN, "/on"); // a contact cannot undo it
  await b.from(ANN, "hi");
  await b.from(BOB, "hi");
  await sleep(50);
  assert.deepEqual(b.sent, [[BOB, "re: hi"]]);
  await b.mine(ANN, "/on");
  await b.from(ANN, "hi");
  await sleep(50);
  assert.deepEqual(b.sent.at(-1), [ANN, "re: hi"]);
});

test("searches only when the AI asks to, and copes when search fails", async () => {
  const ask = async (m) => {
    const q = m.at(-1).content;
    if (q === "hi") return "hello";
    return m[0].content.includes("SEARCH:") ? "SEARCH: cyber news" : "cannot check now";
  };
  const queries = [];
  const good = setup({}, ask, undefined, async (m) => (queries.push(m[0].content), "today: news"));
  await good.from(ANN, "hi");
  await sleep(40);
  await good.from(ANN, "latest news?");
  await sleep(40);
  assert.deepEqual(good.sent.map(([, t]) => t), ["hello", "today: news"]);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /cyber news/);

  const bad = setup({}, ask, undefined, async () => null);
  await bad.from(ANN, "latest news?");
  await sleep(40);
  assert.deepEqual(bad.sent, [[ANN, "cannot check now"]]);
});

test("search: needs a Groq key, uses the second model as backup, tidies text", async () => {
  assert.equal(createSearch({ GEMINI_API_KEY: "a" }), null);
  const models = [];
  const fetchFn = async (_, o) => {
    const body = JSON.parse(o.body);
    models.push(body.model);
    assert.equal(body.tools[0].type, "browser_search");
    return models.length === 1
      ? new Response("limit", { status: 429 })
      : Response.json({ choices: [{ message: { content: "**Musk**【1†L9】." } }] });
  };
  assert.equal(await createSearch({ GROQ_API_KEY: "b" }, { fetchFn, log: quiet })([]), "*Musk*.");
  assert.equal(models.length, 2);
  assert.equal(tidy("## Hi"), "Hi");
});

test("AI failure sends nothing to the contact", async () => {
  const b = setup({}, async () => null);
  await b.from(ANN, "hi");
  await sleep(50);
  assert.deepEqual(b.sent, []);
});

test("falls back to the second provider", async () => {
  const providers = providersFromEnv({ GEMINI_API_KEY: "a", GROQ_API_KEY: "b" });
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    return url.includes("google")
      ? new Response("limit", { status: 429 })
      : Response.json({ choices: [{ message: { content: " hello " } }] });
  };
  assert.equal(await createAI(providers, { fetchFn, log: quiet })([]), "hello");
  assert.equal(calls.length, 2);
});

test("a slow provider is overtaken; a quick one is used alone", async () => {
  const providers = providersFromEnv({ GEMINI_API_KEY: "a", GROQ_API_KEY: "b" });
  const answer = (t) => Response.json({ choices: [{ message: { content: t } }] });
  const run = async (geminiMs) => {
    let calls = 0;
    const fetchFn = async (url) => {
      calls++;
      if (url.includes("google")) { await sleep(geminiMs); return answer("gemini"); }
      return answer("groq");
    };
    return [await createAI(providers, { fetchFn, log: quiet, hedgeMs: 30 })([]), calls];
  };
  assert.deepEqual(await run(200), ["groq", 2]);
  assert.deepEqual(await run(1), ["gemini", 1]);
});

test("all providers failing gives null", async () => {
  const providers = providersFromEnv({ GEMINI_API_KEY: "a", GROQ_API_KEY: "b" });
  const fetchFn = async () => new Response("x", { status: 500 });
  assert.equal(await createAI(providers, { fetchFn, log: quiet })([]), null);
});

test("config defaults", () => {
  const c = loadConfig({ OWNER_NUMBER: "+233 20", IGNORE_NUMBERS: "1, 2" });
  assert.equal(c.ownerId, "23320@c.us");
  assert.deepEqual([...c.ignore], ["1@c.us", "2@c.us"]);
  assert.deepEqual([c.replyMs, c.onlineMs, c.stopMs], [1000, 600000, 600000]);
  assert.throws(() => loadConfig({ STOP_MINUTES: "abc" }));
});
