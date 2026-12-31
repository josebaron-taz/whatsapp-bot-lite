// npm run check-ai : tests each AI key in .env without touching WhatsApp.
require("dotenv").config({ path: require("path").join(__dirname, ".env"), quiet: true, override: true });
const { providersFromEnv, askProvider } = require("./ai");

(async () => {
  const providers = providersFromEnv();
  if (!providers.length) {
    console.error("No keys in .env yet.");
    process.exit(1);
  }
  const messages = [{ role: "user", content: "Say hello in one short sentence." }];
  const results = await Promise.all(
    providers.map((p) =>
      askProvider(p, messages).then(
        (text) => (console.log(`${p.name} OK: ${text}`), true),
        (err) => (console.error(`${p.name} FAILED: ${err.message}`), false)
      )
    )
  );
  process.exitCode = results.every(Boolean) ? 0 : 1;
})();
