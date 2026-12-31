# WhatsApp auto-reply bot

Answers your personal WhatsApp texts for you with a free AI (Gemini, with Groq as backup).
It ignores groups, status posts, channels and media, stays out of chats you are active in,
and can be switched off and on from your phone. No browser needed, so it runs on a small server.

> **Unofficial.** This uses [Baileys](https://github.com/WhiskeySockets/Baileys) and is not made
> or approved by WhatsApp. Automated accounts can be banned. Use it at your own risk, and not for spam.
>
> **Privacy.** Messages the bot answers are sent to the AI provider, and free tiers may use them to
> improve their products. Do not use it for confidential conversations.

## Start it

Needs Node 22.

1. `git clone` this repository, open its folder and run `npm ci`.
2. `cp .env.example .env`, then put a free key from https://aistudio.google.com/apikey in `.env` as
   `GEMINI_API_KEY`. Optional backup: a key from https://console.groq.com/keys as `GROQ_API_KEY`.
   Set `OWNER_NAME` to your name.
3. `npm run check-ai` tests the keys.
4. `npm start`, then scan the QR code: WhatsApp > Linked devices > Link a device.

`session/` holds your WhatsApp login and `.env` holds your keys. Never share or commit either one.

## Live web answers

With a `GROQ_API_KEY`, the bot searches the web when a question needs current information, such as
news, prices or weather. Searches use the free Groq limit quickly; when it runs out, the bot says it
cannot check right now.

## Commands

| Where you type it | Command | What happens |
| --- | --- | --- |
| Your "Message yourself" chat, or from `OWNER_NUMBER` | `stop` | Whole bot stops for 10 minutes |
| same | `/off` | Whole bot is off until `/on`, even after a restart |
| same | `/on` | Bot runs again everywhere |
| same | `/clear`, `/test` | Forget all chats, check the bot is alive |
| Inside someone's chat | `/stop` | Bot stops in that chat for 10 minutes (they can see the message) |
| Inside someone's chat | `/off` | Bot is off in that chat until `/on` |
| Inside someone's chat | `/on` | Bot runs again in that chat |
| The other person sends | `stop` | Bot stops for them for 10 minutes |

If you write to someone yourself, the bot stays out of that chat until you have been
quiet there for 10 minutes (`STOP_MINUTES`). `/on` in that chat brings it back early.

## Timing

- You are away: replies after 1 second plus the time the AI needs.
- Optional: with `ONLINE_WAIT_MINUTES=10`, after you send any message the bot waits 10 minutes
  before answering anyone, in case you answer yourself. `0` turns this off.

Change these, and the people to ignore, in `.env`. Restart the bot afterwards.

## Keep it running on a server

    sudo npm install -g pm2
    pm2 start index.js --name whatsapp-bot-lite
    pm2 save
    pm2 startup

Run it in one place at a time.

Run the tests with `npm test`.
