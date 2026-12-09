import express from "express";
import pg from "pg";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const app = express();
const PORT = process.env.PORT || 3000;
const root = path.dirname(fileURLToPath(import.meta.url));
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(root, "public")));

const pool = process.env.DATABASE_URL
  ? new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    })
  : null;

const COOKIE = "bfm_session";
const STATE_COOKIE = "bfm_oauth_state";
const SESSION_TTL = 7 * 24 * 60 * 60;
const cookieFlags = "Path=/; HttpOnly; Secure; SameSite=Lax";

function sign(value) {
  return crypto.createHmac("sha256", process.env.APP_SESSION_SECRET || "").update(value).digest("base64url");
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map(x => x.trim()).filter(Boolean).map(x => {
    const i = x.indexOf("=");
    return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))];
  }));
}
function signedValue(value) {
  return value + "." + sign(value);
}
function verifySigned(value) {
  if (!value) return null;
  const i = value.lastIndexOf(".");
  if (i < 1) return null;
  const raw = value.slice(0, i);
  return safeEqual(value.slice(i + 1), sign(raw)) ? raw : null;
}
function issueSession(user) {
  const payload = Buffer.from(JSON.stringify({
    sub: String(user.id),
    discordId: user.discord_id,
    displayName: user.display_name,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL
  })).toString("base64url");
  return payload + "." + sign(payload);
}
function readSession(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i < 1) return null;
  const payload = token.slice(0, i);
  if (!safeEqual(token.slice(i + 1), sign(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.exp > Math.floor(Date.now() / 1000) ? data : null;
  } catch { return null; }
}
function discordConfigured() {
  return Boolean(process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET &&
    process.env.DISCORD_REDIRECT_URI && process.env.APP_SESSION_SECRET);
}

app.get("/health", async (_req, res) => {
  let database = "not_configured";
  if (pool) {
    try { await pool.query("SELECT 1"); database = "connected"; }
    catch { database = "error"; }
  }
  res.status(database === "error" ? 503 : 200).json({ ok: database !== "error", service: "Barracks Friends Market", database });
});

app.get("/api/status", (_req, res) => res.json({
  game: "Barracks Friends Market",
  version: "0.2.0",
  databaseConfigured: Boolean(pool),
  discordLoginConfigured: discordConfigured()
}));

app.get("/auth/discord", (req, res) => {
  if (!discordConfigured()) return res.status(503).send("Discord login is not configured yet.");
  const state = crypto.randomBytes(32).toString("base64url");
  res.setHeader("Set-Cookie", STATE_COOKIE + "=" + encodeURIComponent(signedValue(state)) + "; " + cookieFlags + "; Max-Age=600");
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", process.env.DISCORD_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", process.env.DISCORD_REDIRECT_URI);
  url.searchParams.set("scope", "identify");
  url.searchParams.set("state", state);
  res.redirect(url.toString());
});

app.get("/auth/discord/callback", async (req, res) => {
  if (!discordConfigured() || !pool) return res.status(503).send("Discord login is not configured.");
  const jar = cookies(req);
  const expectedState = verifySigned(jar[STATE_COOKIE]);
  res.setHeader("Set-Cookie", [
    STATE_COOKIE + "=; " + cookieFlags + "; Max-Age=0",
    COOKIE + "=; " + cookieFlags + "; Max-Age=0"
  ]);
  if (req.query.error) return res.status(400).send("Discord authorization was cancelled.");
  if (!req.query.code || !expectedState || !safeEqual(expectedState, req.query.state)) {
    return res.status(400).send("Discord login could not be verified. Please try again.");
  }
  try {
    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(req.query.code),
        redirect_uri: process.env.DISCORD_REDIRECT_URI
      })
    });
    if (!tokenResponse.ok) throw new Error("Discord token exchange failed");
    const token = await tokenResponse.json();
    const userResponse = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: "Bearer " + token.access_token }
    });
    if (!userResponse.ok) throw new Error("Discord identity lookup failed");
    const discordUser = await userResponse.json();
    const avatar = discordUser.avatar
      ? "https://cdn.discordapp.com/avatars/" + discordUser.id + "/" + discordUser.avatar + ".png?size=128"
      : null;
    const displayName = String(discordUser.global_name || discordUser.username || "Barracks Member").slice(0, 80);
    const saved = await pool.query(
      `INSERT INTO game_users (discord_id, display_name, avatar_url)
       VALUES ($1, $2, $3)
       ON CONFLICT (discord_id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         avatar_url = EXCLUDED.avatar_url,
         updated_at = now()
       RETURNING id, discord_id, display_name, avatar_url`,
      [discordUser.id, displayName, avatar]
    );
    const session = issueSession(saved.rows[0]);
    res.setHeader("Set-Cookie", COOKIE + "=" + encodeURIComponent(session) + "; " + cookieFlags + "; Max-Age=" + SESSION_TTL);
    res.redirect("/");
  } catch (error) {
    console.error("Discord OAuth callback failed:", error.message);
    res.status(502).send("Discord login failed. Please try again later.");
  }
});

app.get("/api/me", (req, res) => {
  const session = readSession(req);
  if (!session) return res.status(401).json({ authenticated: false });
  res.json({
    authenticated: true,
    user: { id: session.sub, discordId: session.discordId, displayName: session.displayName }
  });
});

app.post("/auth/logout", (_req, res) => {
  res.setHeader("Set-Cookie", COOKIE + "=; " + cookieFlags + "; Max-Age=0");
  res.json({ ok: true });
});

app.get("/api/marketplace", async (_req, res) => {
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  try {
    const q = await pool.query(
      "SELECT id, display_name, avatar_url, price_bcash, popularity, created_at FROM market_listings WHERE status = $1 ORDER BY created_at DESC LIMIT 50",
      ["listed"]
    );
    res.json({ listings: q.rows });
  } catch {
    res.status(500).json({ error: "Could not load marketplace." });
  }
});

app.get("/friends-market", (_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.use((_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.listen(PORT, "0.0.0.0", () => console.log("Friends Market listening on " + PORT));
