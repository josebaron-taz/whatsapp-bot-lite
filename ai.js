// Talks to free AI providers through their OpenAI-compatible endpoints.
// Providers are tried in order; the next one is used if one fails.

function providersFromEnv(env = process.env) {
  return [
    {
      name: "Gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    },
    {
      name: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || "openai/gpt-oss-120b",
    },
  ].filter((p) => p.key);
}

async function askProvider(provider, messages, fetchFn = fetch, { extra = {}, timeoutMs = 15000 } = {}) {
  const res = await fetchFn(provider.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${provider.key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: provider.model,
      messages,
      // Thinking tokens count towards max_tokens, so leave room for them.
      reasoning_effort: "low",
      max_tokens: 1500,
      ...extra,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`HTTP ${res.status} ${detail}`);
  }
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("empty reply");
  return text;
}

// Asks the first provider. If it fails, or has not answered after hedgeMs, the
// next one is asked too, and whichever answers first wins.
function createAI(providers, { fetchFn = fetch, log = console, hedgeMs = 2000 } = {}) {
  return function ask(messages) {
    return new Promise((resolve) => {
      let started = 0;
      let failed = 0;
      let done = false;
      let timer;

      const finish = (answer) => {
        done = true;
        clearTimeout(timer);
        resolve(answer);
      };
      const startNext = () => {
        clearTimeout(timer);
        if (done || started >= providers.length) return;
        const provider = providers[started++];
        timer = setTimeout(startNext, hedgeMs);
        askProvider(provider, messages, fetchFn).then(
          (answer) => done || finish(answer),
          (err) => {
            if (done) return;
            log.error(`AI error from ${provider.name}: ${err.message}`);
            if (++failed === providers.length) finish(null); // nobody answered
            else startNext();
          }
        );
      };
      if (providers.length) startNext();
      else resolve(null);
    });
  };
}

// Live web search, built into Groq's GPT-OSS models. Returns null without a Groq
// key. Each model has its own free limit, so the second one is a real backup.
function createSearch(env = process.env, { fetchFn = fetch, log = console } = {}) {
  const groq = providersFromEnv(env).find((p) => p.name === "Groq");
  if (!groq) return null;
  return async function search(messages) {
    for (const model of ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]) {
      try {
        const text = await askProvider({ ...groq, model }, messages, fetchFn, {
          extra: { tools: [{ type: "browser_search" }], tool_choice: "required", max_tokens: 2500 },
          timeoutMs: 20000,
        });
        return tidy(text);
      } catch (err) {
        log.error(`Web search error (${model}): ${err.message}`);
      }
    }
    return null;
  };
}

// Search answers come with source marks and web formatting WhatsApp cannot show.
function tidy(text) {
  return text
    .replace(/\s*【[^】]*】/g, "")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/^#+\s*/gm, "")
    .trim();
}

module.exports = { providersFromEnv, askProvider, createAI, createSearch, tidy };
