function number(value, fallback) {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`"${value}" is not a valid number in .env`);
  return n;
}

const toId = (value) => {
  const digits = (value || "").replace(/\D/g, "");
  return digits ? `${digits}@c.us` : null;
};

function loadConfig(env = process.env) {
  return {
    ownerName: env.OWNER_NAME || "the owner",
    ownerId: toId(env.OWNER_NUMBER),
    ignore: new Set((env.IGNORE_NUMBERS || "").split(",").map(toId).filter(Boolean)),
    timezone: env.TIMEZONE || "Africa/Accra",
    replyMs: number(env.REPLY_DELAY_SECONDS, 1) * 1000,
    onlineMs: number(env.ONLINE_WAIT_MINUTES, 10) * 60000,
    stopMs: number(env.STOP_MINUTES, 10) * 60000,
  };
}

module.exports = { loadConfig };
