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
app.get("/", (_req, res, next) => next());
app.use((req, res, next) => {
  if (req.path === "/activity" || req.path === "/activity.html") return res.redirect(302, "/restaurant-city/");
  next();
});
app.use(express.static(path.join(root, "public")));
app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store, no-cache, must-revalidate, private"); next(); });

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
const RETURN_COOKIE = "bfm_return_to";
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

app.get("/api/activity/config", (_req, res) => {
  if (!process.env.DISCORD_CLIENT_ID) return res.status(503).json({ error: "Discord application is not configured." });
  res.set("Cache-Control", "no-store");
  res.json({ clientId: process.env.DISCORD_CLIENT_ID });
});

app.post("/api/activity/token", async (req, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  if (!code || code.length > 2048 || !discordConfigured()) {
    return res.status(400).json({ error: "Invalid Activity authorization code." });
  }
  try {
    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://127.0.0.1"
      }),
      signal: AbortSignal.timeout(10000)
    });
    const token = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !token.access_token) {
      console.error("[ACTIVITY] Discord token exchange failed:", token.error || tokenResponse.status);
      return res.status(401).json({ error: "Discord authorization could not be completed. Please reopen the Activity." });
    }
    res.set("Cache-Control", "no-store");
    res.json({ access_token: token.access_token });
  } catch (error) {
    console.error("[ACTIVITY] Token exchange unavailable:", error.message);
    res.status(503).json({ error: "Discord authorization is temporarily unavailable." });
  }
});

app.post("/api/activity/session", async (req, res) => {
  const authHeader = String(req.headers.authorization || "");
  const accessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!accessToken || accessToken.length > 8192 || !pool) return res.status(400).json({ error: "Invalid Activity session request." });
  try {
    const identityResponse = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: "Bearer " + accessToken }, signal: AbortSignal.timeout(10000)
    });
    if (!identityResponse.ok) return res.status(401).json({ error: "Discord authorization expired. Reopen the Activity." });
    const discordUser = await identityResponse.json();
    const saved = await pool.query("SELECT id, discord_id, display_name FROM game_users WHERE discord_id = $1", [String(discordUser.id)]);
    if (!saved.rowCount) return res.status(404).json({ error: "Create your Friends Market profile on the website first, then reopen this Activity." });
    const session = issueSession(saved.rows[0]);
    res.setHeader("Set-Cookie", COOKIE + "=" + encodeURIComponent(session) + "; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=" + SESSION_TTL);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, user: { displayName: saved.rows[0].display_name } });
  } catch (error) {
    console.error("[ACTIVITY] Session creation failed:", error.message);
    res.status(503).json({ error: "Could not establish your Activity session." });
  }
});



app.get("/activity", (_req, res) => res.redirect(302, "/restaurant-city/"));

app.get("/api/status", (_req, res) => res.json({
  game: "Barracks Friends Market",
  version: "0.3.0",
  databaseConfigured: Boolean(pool),
  discordLoginConfigured: discordConfigured()
}));

app.get("/auth/discord", (req, res) => {
  if (!discordConfigured()) return res.status(503).send("Discord login is not configured yet.");
  const state = crypto.randomBytes(32).toString("base64url");
  const requestedReturn = typeof req.query.returnTo === "string" ? req.query.returnTo : "/";
  const returnTo = requestedReturn.startsWith("/") && !requestedReturn.startsWith("//") && !requestedReturn.includes("\\\\") ? requestedReturn.slice(0, 300) : "/";
  res.setHeader("Set-Cookie", [
    STATE_COOKIE + "=" + encodeURIComponent(signedValue(state)) + "; " + cookieFlags + "; Max-Age=600",
    RETURN_COOKIE + "=" + encodeURIComponent(signedValue(returnTo)) + "; " + cookieFlags + "; Max-Age=600"
  ]);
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
  const returnTo = verifySigned(jar[RETURN_COOKIE]) || "/";
  res.setHeader("Set-Cookie", [
    STATE_COOKIE + "=; " + cookieFlags + "; Max-Age=0",
    RETURN_COOKIE + "=; " + cookieFlags + "; Max-Age=0",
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
    const discordUsername = String(discordUser.username || "member").toLowerCase();
    const profileSlug = discordUsername;
    await pool.query(
      `INSERT INTO profile_slug_aliases (slug, user_id)
       SELECT profile_slug, id FROM game_users
       WHERE discord_id = $1 AND profile_slug IS NOT NULL AND profile_slug <> $2
       ON CONFLICT (slug) DO NOTHING`,
      [discordUser.id, profileSlug]
    );
    const saved = await pool.query(
      `INSERT INTO game_users (discord_id, display_name, avatar_url, discord_username, profile_slug)
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT (discord_id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         avatar_url = EXCLUDED.avatar_url,
         discord_username = EXCLUDED.discord_username,
         profile_slug = EXCLUDED.profile_slug,
         updated_at = now()
       RETURNING id, discord_id, display_name, avatar_url, profile_slug`,
      [discordUser.id, displayName, avatar, discordUsername]
    );
    const session = issueSession(saved.rows[0]);
    res.setHeader("Set-Cookie", COOKIE + "=" + encodeURIComponent(session) + "; " + cookieFlags + "; Max-Age=" + SESSION_TTL);
    res.redirect(returnTo);
  } catch (error) {
    console.error("Discord OAuth callback failed:", error.message);
    res.status(502).send("Discord login failed. Please try again later.");
  }
});

app.get("/api/me", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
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

function requireSession(req, res) {
  const session = readSession(req);
  if (!session) {
    res.status(401).json({ error: "Please sign in with Discord first." });
    return null;
  }
  return session;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(process.env.DISCORD_REDIRECT_URI).origin;
  } catch { return false; }
}

let restaurantCitySaveTableReady = false;
let restaurantCitySaveTablePromise = null;
async function ensureRestaurantCitySaveTable() {
  if (restaurantCitySaveTableReady) return;
  if (!restaurantCitySaveTablePromise) {
    restaurantCitySaveTablePromise = pool.query(`
      CREATE TABLE IF NOT EXISTS restaurant_city_saves (
        user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
        save_data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_city_saves_object CHECK (jsonb_typeof(save_data) = 'object')
      )
    `).then(() => { restaurantCitySaveTableReady = true; })
      .catch(error => { restaurantCitySaveTablePromise = null; throw error; });
  }
  await restaurantCitySaveTablePromise;
}

app.get("/api/restaurant-city/save", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!pool) return res.status(503).json({ error: "Cloud saves are temporarily unavailable." });
  try {
    await ensureRestaurantCitySaveTable();
    const result = await pool.query(
      "SELECT save_data, updated_at FROM restaurant_city_saves WHERE user_id = $1",
      [session.sub]
    );
    res.set("Cache-Control", "no-store");
    res.json({
      save: result.rows[0]?.save_data ?? null,
      updatedAt: result.rows[0]?.updated_at ?? null
    });
  } catch (error) {
    console.error("[RESTAURANT CITY] Cloud save load failed:", error.message);
    res.status(500).json({ error: "Could not load your restaurant cloud save." });
  }
});

app.put("/api/restaurant-city/save", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  if (!pool) return res.status(503).json({ error: "Cloud saves are temporarily unavailable." });
  const save = req.body?.save;
  if (!save || typeof save !== "object" || Array.isArray(save)) {
    return res.status(400).json({ error: "A valid restaurant save is required." });
  }
  const serialized = JSON.stringify(save);
  if (Buffer.byteLength(serialized, "utf8") > 28 * 1024) {
    return res.status(413).json({ error: "Your restaurant save is too large." });
  }
  try {
    await ensureRestaurantCitySaveTable();
    const result = await pool.query(
      `INSERT INTO restaurant_city_saves (user_id, save_data, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (user_id) DO UPDATE
       SET save_data = EXCLUDED.save_data, updated_at = now()
       RETURNING updated_at`,
      [session.sub, serialized]
    );
    res.set("Cache-Control", "no-store");
    res.json({ saved: true, updatedAt: result.rows[0]?.updated_at ?? null });
  } catch (error) {
    console.error("[RESTAURANT CITY] Cloud save write failed:", error.message);
    res.status(500).json({ error: "Could not save your restaurant progress." });
  }
});


let restaurantCityInviteTableReady = false;
let restaurantCityInviteTablePromise = null;
async function ensureRestaurantCityInviteTable() {
  if (restaurantCityInviteTableReady) return;
  if (!restaurantCityInviteTablePromise) {
    restaurantCityInviteTablePromise = pool.query(`
      CREATE TABLE IF NOT EXISTS restaurant_city_friend_invitations (
        id bigserial PRIMARY KEY,
        inviter_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
        invitee_discord_id varchar(20) NOT NULL,
        staff_role text NOT NULL CHECK (staff_role IN ('chef', 'waiter')),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
        responded_at timestamptz,
        CHECK (invitee_discord_id ~ '^[0-9]{17,20}
  const session = requireSession(req, res);
  if (!session) return;
  try {
    await ensureMarketNotifications();
    const [items, count] = await Promise.all([
      pool.query(
        `SELECT n.id, n.type, n.title, n.message, n.link, n.read_at, n.created_at,
                actor.display_name AS actor_name, actor.avatar_url AS actor_avatar
         FROM market_notifications n
         LEFT JOIN game_users actor ON actor.id = n.actor_user_id
         WHERE n.user_id = $1
         ORDER BY n.created_at DESC, n.id DESC LIMIT 20`,
        [session.sub]
      ),
      pool.query("SELECT COUNT(*)::int AS unread_count FROM market_notifications WHERE user_id = $1 AND read_at IS NULL", [session.sub])
    ]);
    res.set("Cache-Control", "no-store");
    res.json({
      notifications: items.rows.map(row => ({
        id: String(row.id), type: row.type, title: row.title, message: row.message,
        link: row.link, read: Boolean(row.read_at), createdAt: row.created_at,
        actorName: row.actor_name, actorAvatar: row.actor_avatar
      })),
      unreadCount: Number(count.rows[0]?.unread_count || 0)
    });
  } catch (error) {
    console.error("[MARKETPLACE] Notifications lookup failed:", error.message);
    res.status(500).json({ error: "Could not load notifications." });
  }
});

app.post("/api/notifications/read-all", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    await ensureMarketNotifications();
    await pool.query("UPDATE market_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [session.sub]);
    res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Notifications update failed:", error.message);
    res.status(500).json({ error: "Could not mark notifications as read." });
  }
});

app.post("/api/notifications/:id/read", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    await ensureMarketNotifications();
    await pool.query(
      "UPDATE market_notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL",
      [req.params.id, session.sub]
    );
    res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Notification update failed:", error.message);
    res.status(500).json({ error: "Could not update this notification." });
  }
});

let memberSyncAt = 0;
let memberSyncPromise = null;

async function syncBarracksMemberProfiles() {
  if (memberSyncPromise) return memberSyncPromise;
  if (Date.now() - memberSyncAt < 15 * 60 * 1000) return { skipped: true };
  memberSyncPromise = (async () => {
    let after = '';
    let imported = 0;
    let pages = 0;
    do {
      const pathname = '/internal/marketplace/members' + (after ? '?after=' + encodeURIComponent(after) : '');
      const { response, body } = await botMarketplaceRequest(pathname);
      if (!response.ok) throw new Error(body.error || 'Barracks member directory is unavailable.');
      const members = Array.isArray(body.members) ? body.members : [];
      if (members.length) {
        await pool.query(
          `INSERT INTO game_users (discord_id, display_name, avatar_url, discord_username, profile_slug)
           SELECT x.discord_id, x.display_name, x.avatar_url, x.discord_username,
                  CASE WHEN EXISTS (
                    SELECT 1 FROM game_users existing
                    WHERE existing.profile_slug = x.discord_username
                      AND existing.discord_id <> x.discord_id
                  ) THEN x.discord_username || '-' || right(x.discord_id, 4)
                  ELSE x.discord_username END
           FROM jsonb_to_recordset($1::jsonb) AS x(
             discord_id text, display_name text, avatar_url text, discord_username text
           )
           ON CONFLICT (discord_id) DO UPDATE SET
             display_name = EXCLUDED.display_name,
             avatar_url = EXCLUDED.avatar_url,
             discord_username = EXCLUDED.discord_username,
             updated_at = now()`,
          [JSON.stringify(members.map(member => ({
            discord_id: String(member.discordId),
            display_name: String(member.displayName || member.username || 'Barracks Member').slice(0, 80),
            avatar_url: member.avatarUrl || null,
            discord_username: String(member.username || 'member').toLowerCase()
          })))]
        );
        imported += members.length;
      }
      pages += 1;
      after = body.nextAfter || '';
      if (pages >= 100) throw new Error('Barracks member sync reached the safety page limit.');
    } while (after);
    await ensureMarketProfiles();
    memberSyncAt = Date.now();
    console.log('[MARKETPLACE] Barracks member sync completed:', imported, 'members across', pages, 'pages.');
    return { imported, pages };
  })().finally(() => { memberSyncPromise = null; });
  return memberSyncPromise;
}

async function ensureMarketProfiles() {
  await pool.query("WITH latest AS (SELECT DISTINCT ON (user_id) id, user_id, status FROM market_listings ORDER BY user_id, created_at DESC, id DESC) UPDATE market_listings l SET status = 'listed', updated_at = now() FROM latest x WHERE l.id = x.id AND l.status <> 'listed'");
  await pool.query("INSERT INTO market_listings (user_id, owner_user_id, display_name, avatar_url, price_bcash, status) SELECT u.id, u.id, u.display_name, u.avatar_url, 10000, 'listed' FROM game_users u WHERE NOT EXISTS (SELECT 1 FROM market_listings l WHERE l.user_id = u.id)");
  await pool.query(`CREATE TABLE IF NOT EXISTS market_member_activity (
    discord_id text PRIMARY KEY,
    last_active_at timestamptz NOT NULL DEFAULT now(),
    depreciation_tier smallint NOT NULL DEFAULT 0 CHECK (depreciation_tier BETWEEN 0 AND 3),
    last_activity_type text NOT NULL DEFAULT 'initial'
  )`);
  await pool.query(`INSERT INTO market_member_activity (discord_id, last_active_at)
    SELECT discord_id, now() FROM game_users
    ON CONFLICT (discord_id) DO NOTHING`);
  await ensureProfileHearts();
  await pool.query("ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS popularity_count_applied integer");
  await pool.query(`UPDATE market_listings l
    SET popularity_count_applied = x.popularity,
        price_bcash = GREATEST(1000, FLOOR(l.price_bcash * (1 + LEAST(100, x.popularity) * 0.005)))
    FROM (
      SELECT u.id AS user_id, COUNT(h.giver_user_id)::int AS popularity
      FROM game_users u
      LEFT JOIN profile_hearts h ON h.profile_user_id = u.id
      GROUP BY u.id
    ) x
    WHERE l.user_id = x.user_id AND l.popularity_count_applied IS NULL`);
  await pool.query("ALTER TABLE market_listings ALTER COLUMN popularity_count_applied SET DEFAULT 0");
  await pool.query("ALTER TABLE market_listings ALTER COLUMN popularity_count_applied SET NOT NULL");
  await pool.query("ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS popularity_pricing_version integer");
  await pool.query(`UPDATE market_listings
    SET price_bcash = GREATEST(1000, FLOOR(
          price_bcash / (1 + LEAST(100, popularity_count_applied) * 0.005)
          + LEAST(1000, popularity_count_applied) * 1000
        )),
        popularity_pricing_version = 2,
        updated_at = now()
    WHERE popularity_pricing_version IS NULL`);
}

async function applyInactivityDepreciation() {
  if (!pool) return;
  await ensureMarketProfiles();
  const result = await pool.query(`
    SELECT a.discord_id, a.depreciation_tier, l.id AS listing_id, l.price_bcash,
      CASE
        WHEN a.last_active_at <= now() - interval '30 days' THEN 3
        WHEN a.last_active_at <= now() - interval '14 days' THEN 2
        WHEN a.last_active_at <= now() - interval '7 days' THEN 1
        ELSE 0
      END AS target_tier
    FROM market_member_activity a
    JOIN game_users u ON u.discord_id = a.discord_id
    JOIN LATERAL (
      SELECT id, price_bcash FROM market_listings
      WHERE user_id = u.id AND status = 'listed'
      ORDER BY created_at DESC, id DESC LIMIT 1
    ) l ON true
    WHERE a.depreciation_tier < CASE
      WHEN a.last_active_at <= now() - interval '30 days' THEN 3
      WHEN a.last_active_at <= now() - interval '14 days' THEN 2
      WHEN a.last_active_at <= now() - interval '7 days' THEN 1
      ELSE 0 END
  `);
  let changed = 0;
  for (const row of result.rows) {
    const tier = Number(row.target_tier);
    const previous = Number(row.depreciation_tier);
    const factor = previous === 0 && tier >= 1 ? 0.98
      : previous === 1 && tier >= 2 ? (0.95 / 0.98)
      : previous === 2 && tier >= 3 ? (0.90 / 0.95) : 1;
    if (factor < 1) {
      await pool.query(
        "UPDATE market_listings SET price_bcash = GREATEST(1000, FLOOR(price_bcash * $2)), updated_at = now() WHERE id = $1",
        [row.listing_id, factor]
      );
    }
    await pool.query("UPDATE market_member_activity SET depreciation_tier = $2 WHERE discord_id = $1", [row.discord_id, tier]);
    changed += 1;
  }
  if (changed) console.log("[MARKETPLACE] Applied inactivity depreciation to", changed, "members.");
}


async function ensureProfileHearts() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_hearts (
    profile_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
    giver_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_user_id, giver_user_id),
    CHECK (profile_user_id <> giver_user_id)
  )`);
}


async function ensureProfileBackground() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_backgrounds (
    user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
    image_url text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
}
function parseProfileBackgroundUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  let parsed;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  if (parsed.hostname.length > 253) return null;
  return parsed.toString();
}

async function ensureProfileMusic() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_music (
    user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('youtube', 'spotify', 'audio')),
    source_url text NOT NULL,
    embed_url text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`DO $profile_music_migration$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'profile_music'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%audio%'
      ) THEN
        ALTER TABLE profile_music DROP CONSTRAINT IF EXISTS profile_music_provider_check;
        ALTER TABLE profile_music ADD CONSTRAINT profile_music_provider_check
          CHECK (provider IN ('youtube', 'spotify', 'audio'));
      END IF;
    END
  $profile_music_migration$`);
}
function parseProfileMusicUrl(value) {
  if (typeof value !== "string" || value.length > 500) return null;
  let parsed;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "open.spotify.com") {
    const match = parsed.pathname.match(/^\/(?:intl-[a-z]{2}\/)?(track|album|playlist)\/([A-Za-z0-9]{22})\/?$/i);
    if (!match) return null;
    const kind = match[1].toLowerCase(), id = match[2];
    return { provider: "spotify", sourceUrl: "https://open.spotify.com/" + kind + "/" + id, embedUrl: "https://open.spotify.com/embed/" + kind + "/" + id + "?utm_source=generator" };
  }
  const extension = parsed.pathname.toLowerCase().match(/\.(mp3|m4a|aac|ogg|opus|wav|flac)$/);
  if (extension) return { provider: "audio", sourceUrl: parsed.toString(), embedUrl: "" };
  return null;
}

async function ensureProfileAboutMe() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_about_me (
    user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
    about_me text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (char_length(about_me) <= 500)
  )`);
}

async function ensureMarketNotifications() {
  await pool.query(`CREATE TABLE IF NOT EXISTS market_notifications (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
    actor_user_id bigint REFERENCES game_users(id) ON DELETE SET NULL,
    type text NOT NULL,
    title text NOT NULL,
    message text NOT NULL,
    link text,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query("CREATE INDEX IF NOT EXISTS market_notifications_user_created_idx ON market_notifications (user_id, created_at DESC)");
  await pool.query("CREATE INDEX IF NOT EXISTS market_notifications_unread_idx ON market_notifications (user_id, created_at DESC) WHERE read_at IS NULL");
}

app.get("/api/profile", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    await ensureProfileAboutMe();
    await ensureProfileMusic();
    await ensureProfileBackground();
    const q = await pool.query(
      `SELECT u.display_name, u.avatar_url,
              (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS popularity,
              u.profile_slug,
              l.id AS listing_id, l.price_bcash, l.status AS listing_status,
              owner.display_name AS owner_name, owner.avatar_url AS owner_avatar_url, owner.profile_slug AS owner_profile_slug,
              (owner.id = u.id) AS is_self_owner
       FROM game_users u
       LEFT JOIN LATERAL (
         SELECT id, owner_user_id, price_bcash, status
         FROM market_listings
         WHERE user_id = u.id AND status = 'listed'
         ORDER BY created_at DESC LIMIT 1
       ) l ON true
       LEFT JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE u.id = $1`,
      [session.sub]
    );
    if (!q.rowCount) return res.status(404).json({ error: "Game profile not found." });
    const row = q.rows[0];
    const about = await pool.query("SELECT about_me FROM profile_about_me WHERE user_id = $1", [session.sub]);
    const music = await pool.query("SELECT provider, source_url, embed_url FROM profile_music WHERE user_id = $1", [session.sub]);
    const background = await pool.query("SELECT image_url FROM profile_backgrounds WHERE user_id = $1", [session.sub]);
    const clan = await getBarracksClan(session.discordId);
    res.json({ profile: {
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      profileSlug: row.profile_slug,
      profileUrl: "/" + row.profile_slug,
      popularity: row.popularity,
      aboutMe: about.rows[0]?.about_me || "",
      music: music.rows[0] ? { provider: music.rows[0].provider, sourceUrl: music.rows[0].source_url, embedUrl: music.rows[0].embed_url } : null,
      backgroundUrl: background.rows[0]?.image_url || "",
      clan,
      listing: row.listing_id ? { id: row.listing_id, priceBcash: row.price_bcash, status: row.listing_status } : null,
      owner: row.owner_name ? { displayName: row.owner_name, avatarUrl: row.owner_avatar_url, profileSlug: row.owner_profile_slug, isSelf: Boolean(row.is_self_owner) } : null
    }});
  } catch (error) {
    console.error("[MARKETPLACE] Profile lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your game profile." });
  }
});

app.put("/api/profile/about-me", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  const aboutMe = typeof req.body?.aboutMe === "string" ? req.body.aboutMe.trim() : null;
  if (aboutMe === null) return res.status(400).json({ error: "About Me must be text." });
  if (aboutMe.length > 500) return res.status(400).json({ error: "About Me must be 500 characters or fewer." });
  try {
    await ensureProfileAboutMe();
    await pool.query(
      `INSERT INTO profile_about_me (user_id, about_me, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (user_id) DO UPDATE SET about_me = EXCLUDED.about_me, updated_at = now()`,
      [session.sub, aboutMe]
    );
    res.json({ aboutMe, message: "About Me saved." });
  } catch (error) {
    console.error("[MARKETPLACE] About Me update failed:", error.message);
    res.status(500).json({ error: "Could not save About Me." });
  }
});


app.put("/api/profile/background", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  try {
    await ensureProfileBackground();
    if (!rawUrl) {
      await pool.query("DELETE FROM profile_backgrounds WHERE user_id = $1", [session.sub]);
      return res.json({ ok: true, backgroundUrl: "", message: "Profile background removed." });
    }
    const imageUrl = parseProfileBackgroundUrl(rawUrl);
    if (!imageUrl) return res.status(400).json({ error: "Enter a valid public HTTPS image URL." });
    await pool.query(
      `INSERT INTO profile_backgrounds (user_id, image_url, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (user_id) DO UPDATE SET image_url = EXCLUDED.image_url, updated_at = now()`,
      [session.sub, imageUrl]
    );
    res.json({ ok: true, backgroundUrl: imageUrl, message: "Profile background saved." });
  } catch (error) {
    console.error("[MARKETPLACE] Profile background update failed:", error.message);
    res.status(500).json({ error: "Could not save profile background." });
  }
});

app.put("/api/profile/music", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  try {
    await ensureProfileMusic();
    if (!rawUrl) {
      await pool.query("DELETE FROM profile_music WHERE user_id = $1", [session.sub]);
      return res.json({ ok: true, music: null, message: "Profile music removed." });
    }
    const music = parseProfileMusicUrl(rawUrl);
    if (!music) return res.status(400).json({ error: "Use a Spotify track, album, or playlist link, or a direct HTTPS audio-file URL ending in .mp3, .m4a, .aac, .ogg, .opus, .wav, or .flac." });
    await pool.query(
      `INSERT INTO profile_music (user_id, provider, source_url, embed_url, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (user_id) DO UPDATE SET provider = EXCLUDED.provider, source_url = EXCLUDED.source_url, embed_url = EXCLUDED.embed_url, updated_at = now()`,
      [session.sub, music.provider, music.sourceUrl, music.embedUrl]
    );
    res.json({ ok: true, music, message: "Profile music saved." });
  } catch (error) {
    console.error("[MARKETPLACE] Profile music update failed:", error.message);
    res.status(500).json({ error: "Could not save profile music." });
  }
});

app.get("/api/profiles/:slug", async (req, res) => {
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    await ensureProfileAboutMe();
    await ensureProfileMusic();
    await ensureProfileBackground();
    const viewer = readSession(req);
    const result = await pool.query(
      `SELECT u.id, u.discord_id, u.display_name, u.avatar_url,
              (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS popularity,
              EXISTS (SELECT 1 FROM profile_hearts h WHERE h.profile_user_id = u.id AND h.giver_user_id = $2) AS hearted_by_me,
              (u.id = $2) AS is_own_profile,
              u.profile_slug,
              l.id AS listing_id, l.price_bcash, owner.display_name AS owner_name,
              owner.avatar_url AS owner_avatar_url, (owner.id = u.id) AS is_self_owner
       FROM game_users u
       LEFT JOIN LATERAL (
         SELECT id, owner_user_id, price_bcash
         FROM market_listings WHERE user_id = u.id AND status = 'listed'
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) l ON true
       LEFT JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE u.profile_slug = $1`,
      [req.params.slug, viewer?.sub || null]
    );
    if (!result.rowCount) {
      const alias = await pool.query(
        `SELECT u.profile_slug FROM profile_slug_aliases a
         JOIN game_users u ON u.id = a.user_id
         WHERE a.slug = $1 LIMIT 1`,
        [req.params.slug]
      );
      if (alias.rowCount) return res.json({ redirectTo: "/" + alias.rows[0].profile_slug });
      return res.status(404).json({ error: "Profile not found." });
    }
    const row = result.rows[0];
    const about = await pool.query("SELECT about_me FROM profile_about_me WHERE user_id = $1", [row.id]);
    const music = await pool.query("SELECT provider, source_url, embed_url FROM profile_music WHERE user_id = $1", [row.id]);
    const background = await pool.query("SELECT image_url FROM profile_backgrounds WHERE user_id = $1", [row.id]);
    const clan = await getBarracksClan(row.discord_id);
    const owned = await pool.query(
      `SELECT u.display_name, u.avatar_url, latest.price_bcash, u.profile_slug
       FROM game_users u
       JOIN LATERAL (
         SELECT owner_user_id, price_bcash
         FROM market_listings WHERE user_id = u.id AND status = 'listed'
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) latest ON latest.owner_user_id = $1
       WHERE u.id <> $1
       ORDER BY u.display_name ASC LIMIT 100`,
      [row.id]
    );
    res.json({ profile: {
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      popularity: Number(row.popularity || 0),
      aboutMe: about.rows[0]?.about_me || "",
      music: music.rows[0] ? { provider: music.rows[0].provider, sourceUrl: music.rows[0].source_url, embedUrl: music.rows[0].embed_url } : null,
      backgroundUrl: background.rows[0]?.image_url || "",
      clan,
      heartedByMe: Boolean(row.hearted_by_me),
      isOwnProfile: Boolean(row.is_own_profile),
      profileSlug: row.profile_slug,
      profileUrl: "/" + row.profile_slug,
      listing: row.listing_id ? { id: String(row.listing_id), priceBcash: Number(row.price_bcash) } : null,
      owner: row.owner_name ? { displayName: row.owner_name, avatarUrl: row.owner_avatar_url, isSelf: Boolean(row.is_self_owner) } : null,
      ownedMembers: owned.rows.map(member => ({
        displayName: member.display_name, avatarUrl: member.avatar_url,
        priceBcash: Number(member.price_bcash), profileUrl: "/" + member.profile_slug
      }))
    }});
  } catch (error) {
    console.error("[MARKETPLACE] Public profile lookup failed:", error.message);
    res.status(500).json({ error: "Could not load this profile." });
  }
});

app.post("/api/profiles/:slug/heart", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    const target = await pool.query("SELECT id, display_name, profile_slug FROM game_users WHERE profile_slug = $1", [req.params.slug]);
    if (!target.rowCount) return res.status(404).json({ error: "Profile not found." });
    if (String(target.rows[0].id) === String(session.sub)) {
      return res.status(400).json({ error: "You cannot heart your own profile." });
    }
    const membership = await botMarketplaceRequest("/internal/marketplace/balance/" + encodeURIComponent(session.discordId));
    if (!membership.response.ok) {
      return res.status(403).json({ error: "Join the Barracks Discord server to give profile hearts." });
    }
    const profileUserId = target.rows[0].id;
    const client = await pool.connect();
    let hearted;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM game_users WHERE id = $1 FOR UPDATE", [profileUserId]);
      const removed = await client.query(
        "DELETE FROM profile_hearts WHERE profile_user_id = $1 AND giver_user_id = $2 RETURNING profile_user_id",
        [profileUserId, session.sub]
      );
      hearted = removed.rowCount === 0;
      if (hearted) {
        await client.query(
          "INSERT INTO profile_hearts (profile_user_id, giver_user_id) VALUES ($1, $2)",
          [profileUserId, session.sub]
        );
        await ensureMarketNotifications();
        await client.query(
          `INSERT INTO market_notifications (user_id, actor_user_id, type, title, message, link)
           SELECT target.id, actor.id, 'heart', 'You received a heart',
                  actor.display_name || ' sent you a heart.', '/' || actor.profile_slug
           FROM game_users target, game_users actor
           WHERE target.id = $1 AND actor.id = $2`,
          [profileUserId, session.sub]
        );
      }
      const count = await client.query("SELECT COUNT(*)::int AS popularity FROM profile_hearts WHERE profile_user_id = $1", [profileUserId]);
      const popularity = Number(count.rows[0].popularity || 0);
      const listing = await client.query(
        `SELECT id, price_bcash, popularity_count_applied
         FROM market_listings
         WHERE user_id = $1 AND status = 'listed'
         ORDER BY created_at DESC, id DESC
         LIMIT 1 FOR UPDATE`,
        [profileUserId]
      );
      let marketValue = null;
      if (listing.rowCount) {
        const current = listing.rows[0];
        const previousPopularity = Number(current.popularity_count_applied || 0);
        const countedHearts = value => Math.min(1000, Math.max(0, Number(value) || 0));
        marketValue = Math.max(1000, Math.floor(
          Number(current.price_bcash) +
          (countedHearts(popularity) - countedHearts(previousPopularity)) * 1000
        ));
        await client.query(
          "UPDATE market_listings SET price_bcash = $2, popularity_count_applied = $3, updated_at = now() WHERE id = $1",
          [current.id, marketValue, popularity]
        );
      }
      await client.query("COMMIT");
      res.json({ ok: true, hearted, popularity, marketValue });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("[MARKETPLACE] Profile heart failed:", error.message);
    res.status(500).json({ error: "Could not give this profile a heart." });
  }
});

app.get("/api/profiles/:slug/comments", async (req, res) => {
  try {
    const session = readSession(req);
    const q = await pool.query(
      `SELECT c.id, c.message, c.created_at, author.display_name AS author_name,
              author.avatar_url AS author_avatar, author.profile_slug AS author_slug,
              (author.id = $2 OR profile.id = $2) AS can_delete
       FROM profile_comments c
       JOIN game_users profile ON profile.id = c.profile_user_id
       JOIN game_users author ON author.id = c.author_user_id
       WHERE profile.profile_slug = $1
       ORDER BY c.created_at DESC, c.id DESC LIMIT 100`,
      [req.params.slug, session?.sub || null]
    );
    res.json({ comments: q.rows.map(row => ({
      id: String(row.id), message: row.message, createdAt: row.created_at,
      authorName: row.author_name, authorAvatar: row.author_avatar,
      authorUrl: "/" + row.author_slug, canDelete: Boolean(row.can_delete)
    }))});
  } catch (error) {
    console.error("[MARKETPLACE] Profile comments lookup failed:", error.message);
    res.status(500).json({ error: "Could not load comments." });
  }
});

app.post("/api/profiles/:slug/comments", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const message = String(req.body?.message || "").trim();
  if (!message || message.length > 500) return res.status(400).json({ error: "Comments must be between 1 and 500 characters." });
  try {
    const membership = await botMarketplaceRequest("/internal/marketplace/balance/" + encodeURIComponent(session.discordId));
    if (!membership.response.ok) return res.status(403).json({ error: "Join the Barracks Discord server to post profile comments." });
    const target = await pool.query("SELECT id FROM game_users WHERE profile_slug = $1", [req.params.slug]);
    if (!target.rowCount) return res.status(404).json({ error: "Profile not found." });
    const recent = await pool.query("SELECT created_at FROM profile_comments WHERE author_user_id = $1 ORDER BY created_at DESC LIMIT 1", [session.sub]);
    if (recent.rowCount && Date.now() - new Date(recent.rows[0].created_at).getTime() < 5000) {
      return res.status(429).json({ error: "Please wait a few seconds before posting another comment." });
    }
    const inserted = await pool.query(
      "INSERT INTO profile_comments (profile_user_id, author_user_id, message) VALUES ($1, $2, $3) RETURNING id, message, created_at",
      [target.rows[0].id, session.sub, message]
    );
    res.status(201).json({ ok: true, comment: { id: String(inserted.rows[0].id), message: inserted.rows[0].message, createdAt: inserted.rows[0].created_at } });
  } catch (error) {
    console.error("[MARKETPLACE] Profile comment create failed:", error.message);
    res.status(500).json({ error: "Could not post your comment." });
  }
});

app.delete("/api/profile-comments/:id", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    const deleted = await pool.query(
      `DELETE FROM profile_comments c
       USING game_users profile
       WHERE c.id = $1 AND profile.id = c.profile_user_id
         AND (c.author_user_id = $2 OR profile.id = $2)
       RETURNING c.id`,
      [req.params.id, session.sub]
    );
    if (!deleted.rowCount) return res.status(404).json({ error: "Comment not found or you cannot delete it." });
    res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Profile comment delete failed:", error.message);
    res.status(500).json({ error: "Could not delete this comment." });
  }
});

app.get("/api/collection", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    await ensureMarketProfiles();
    const q = await pool.query(
      `SELECT u.id AS character_id, u.display_name, u.avatar_url, u.profile_slug,
              latest.id AS listing_id, latest.price_bcash, latest.status,
              latest.owner_user_id
       FROM game_users u
       LEFT JOIN LATERAL (
         SELECT id, price_bcash, status, owner_user_id
         FROM market_listings WHERE user_id = u.id
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) latest ON true
       WHERE latest.owner_user_id = $1
         AND u.id <> $1
       ORDER BY u.display_name ASC`,
      [session.sub]
    );
    res.json({ collection: q.rows.map(row => ({
      characterId: String(row.character_id),
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      profileSlug: row.profile_slug,
      listingId: row.listing_id ? String(row.listing_id) : null,
      priceBcash: row.price_bcash === null ? null : Number(row.price_bcash),
      listingStatus: row.status || null,
      isSelf: String(row.character_id) === String(session.sub),
      isListed: row.status === "listed"
    }))});
  } catch (error) {
    console.error("[MARKETPLACE] Collection lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your collection." });
  }
});

app.post("/api/listings", (_req, res) => res.status(410).json({ error: "Members are permanently available in the market. Manual listings are no longer used." }));
app.delete("/api/listings/me", (_req, res) => res.status(410).json({ error: "Members cannot be removed from the market." }));

async function getBarracksClan(discordId) {
  try {
    const { response, body } = await botMarketplaceRequest(
      "/internal/marketplace/clan/" + encodeURIComponent(discordId)
    );
    if (!response.ok) {
      console.error("[MARKETPLACE] Clan lookup returned:", response.status, body.error || "unknown error");
      return null;
    }
    return body.clan || null;
  } catch (error) {
    console.error("[MARKETPLACE] Clan lookup unavailable:", error.message);
    return null;
  }
}

async function botMarketplaceRequest(pathname, options = {}) {
  const base = process.env.BOT_API_BASE_URL;
  const secret = process.env.BOT_MARKETPLACE_API_SECRET;
  if (!base || !secret) throw new Error("Barracks wallet connection is not configured.");
  const response = await fetch(new URL(pathname, base), {
    ...options,
    headers: {
      Authorization: "Bearer " + secret,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(10000)
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

app.post("/internal/marketplace/activity", async (req, res) => {
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expected = String(process.env.BOT_MARKETPLACE_API_SECRET || "");
  if (!expected || supplied.length !== expected.length || !safeEqual(supplied, expected)) return res.sendStatus(401);
  const discordId = String(req.body?.discordId || "");
  if (!/^\d{17,20}$/.test(discordId)) return res.status(400).json({ error: "Invalid Discord member." });
  if (!pool) return res.status(503).json({ error: "Database unavailable." });
  try {
    const saved = await pool.query("SELECT id FROM game_users WHERE discord_id = $1", [discordId]);
    if (!saved.rowCount) return res.json({ ok: true, skipped: "profile_not_created" });
    await pool.query(
      `INSERT INTO market_member_activity (discord_id, last_active_at, depreciation_tier, last_activity_type)
       VALUES ($1, now(), 0, $2)
       ON CONFLICT (discord_id) DO UPDATE SET
         last_active_at = GREATEST(market_member_activity.last_active_at, EXCLUDED.last_active_at),
         depreciation_tier = 0,
         last_activity_type = EXCLUDED.last_activity_type`,
      [discordId, String(req.body?.activityType || "discord").slice(0, 24)]
    );
    return res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Activity update failed:", error.message);
    return res.status(500).json({ error: "Could not record activity." });
  }
});

app.get("/api/wallet", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const { response, body } = await botMarketplaceRequest(
      "/internal/marketplace/balance/" + encodeURIComponent(session.discordId)
    );
    if (!response.ok) return res.status(response.status).json({ error: body.error || "Could not load Barracks wallet." });
    res.json({ wallet: body.wallet });
  } catch (error) {
    console.error("[MARKETPLACE] Wallet lookup unavailable:", error.message);
    res.status(503).json({ error: "Barracks wallet is temporarily unavailable." });
  }
});

app.post("/api/marketplace/purchase", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const listingId = Number(req.body?.listingId);
  const offer = Number(req.body?.offerBcash);
  if (!Number.isSafeInteger(listingId) || listingId <= 0) {
    return res.status(400).json({ error: "Invalid marketplace member." });
  }
  if (!Number.isSafeInteger(offer) || offer < 1 || offer > 1000000000) {
    return res.status(400).json({ error: "Enter a valid whole-number offer." });
  }

  const client = await pool.connect();
  let purchase;
  try {
    await client.query("BEGIN");
    const buyerResult = await client.query(
      "SELECT id, discord_id FROM game_users WHERE id = $1 FOR UPDATE",
      [session.sub]
    );
    if (!buyerResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Your game profile was not found." });
    }
    const listingResult = await client.query(
      `SELECT l.id, l.user_id AS character_user_id, l.owner_user_id AS seller_user_id,
              l.price_bcash, character.discord_id AS character_discord_id,
              seller.discord_id AS seller_discord_id
       FROM market_listings l
       JOIN game_users character ON character.id = l.user_id
       JOIN game_users seller ON seller.id = l.owner_user_id
       WHERE l.id = $1 AND l.status = 'listed'
       FOR UPDATE OF l`,
      [listingId]
    );
    if (!listingResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "This member is no longer available for purchase." });
    }
    const listing = listingResult.rows[0];
    if (offer <= Number(listing.price_bcash)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Your offer must be higher than the current price of ₱ " + new Intl.NumberFormat("en-PH").format(Number(listing.price_bcash)) + "." });
    }
    if (String(listing.seller_discord_id) === String(session.discordId)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "You cannot buy your own listing." });
    }

    const pending = await client.query(
      "SELECT idempotency_key, buyer_user_id, seller_user_id, price_bcash FROM market_purchases WHERE listing_id = $1 AND status = 'pending' FOR UPDATE",
      [listingId]
    );
    if (pending.rowCount && String(pending.rows[0].buyer_user_id) !== String(session.sub)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Another member is already completing this purchase." });
    }
    if (pending.rowCount) {
      purchase = pending.rows[0];
      if (String(purchase.seller_user_id) !== String(listing.seller_user_id) ||
          Number(purchase.price_bcash) <= Number(listing.price_bcash)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "The listing changed while the purchase was pending." });
      }
      if (Number(purchase.price_bcash) !== offer) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "A purchase is already pending at a different offer. Retry using the original offer amount." });
      }
    } else {
      const idempotencyKey = "friends-market:" + crypto.randomUUID();
      const created = await client.query(
        `INSERT INTO market_purchases
         (listing_id, buyer_user_id, seller_user_id, price_bcash, idempotency_key, status)
         VALUES ($1, $2, $3, $4, $5, 'pending')
         RETURNING idempotency_key, buyer_user_id, seller_user_id, price_bcash`,
        [listingId, session.sub, listing.seller_user_id, offer, idempotencyKey]
      );
      purchase = created.rows[0];
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") {
      return res.status(409).json({ error: "This listing is already being purchased. Refresh and try again." });
    }
    console.error("[MARKETPLACE] Could not reserve listing:", error.message);
    return res.status(500).json({ error: "Could not start this purchase." });
  } finally {
    client.release();
  }

  let transfer;
  try {
    transfer = await botMarketplaceRequest("/internal/marketplace/transfer", {
      method: "POST",
      body: JSON.stringify({
        buyerId: String(session.discordId),
        sellerId: String((await pool.query("SELECT discord_id FROM game_users WHERE id = $1", [purchase.seller_user_id])).rows[0]?.discord_id || ""),
        amount: Number(purchase.price_bcash),
        idempotencyKey: purchase.idempotency_key
      })
    });
  } catch (error) {
    console.error("[MARKETPLACE] Bot transfer response uncertain; purchase remains pending:", error.message);
    return res.status(202).json({ pending: true, message: "Your purchase is being safely verified. Please retry in a moment." });
  }

  if (!transfer.response.ok || transfer.body.success !== true) {
    const status = transfer.response.status;
    if (status >= 500 || status === 401 || status === 503) {
      return res.status(202).json({ pending: true, message: "Your purchase is being safely verified. Please retry in a moment." });
    }
    await pool.query(
      "UPDATE market_purchases SET status = 'failed', failure_reason = $2, updated_at = now() WHERE idempotency_key = $1 AND status = 'pending'",
      [purchase.idempotency_key, String(transfer.body.error || "Wallet transfer was declined").slice(0, 300)]
    );
    return res.status(status >= 400 && status < 500 ? status : 409).json({
      error: transfer.body.error || "Barracks wallet transfer was declined.",
      wallet: transfer.body.wallet
    });
  }

  const finalize = await pool.connect();
  try {
    await finalize.query("BEGIN");
    const current = await finalize.query(
      "SELECT * FROM market_purchases WHERE idempotency_key = $1 FOR UPDATE",
      [purchase.idempotency_key]
    );
    if (!current.rowCount) throw new Error("Purchase reservation disappeared.");
    if (current.rows[0].status !== "completed") {
      const row = current.rows[0];
      await finalize.query(
        "UPDATE market_listings SET status = 'listed', owner_user_id = $2, price_bcash = $3, updated_at = now() WHERE id = $1 AND status = 'listed'",
        [row.listing_id, row.buyer_user_id, row.price_bcash]
      );
      await ensureMarketNotifications();
      const notificationDetails = await finalize.query(
        `SELECT character.display_name AS character_name, character.profile_slug AS character_slug,
                buyer.display_name AS buyer_name, seller.display_name AS seller_name
         FROM market_listings listing
         JOIN game_users character ON character.id = listing.user_id
         JOIN game_users buyer ON buyer.id = $2
         JOIN game_users seller ON seller.id = $3
         WHERE listing.id = $1`,
        [row.listing_id, row.buyer_user_id, row.seller_user_id]
      );
      if (notificationDetails.rowCount) {
        const detail = notificationDetails.rows[0];
        const amountText = "₱ " + new Intl.NumberFormat("en-PH").format(Number(row.price_bcash));
        await finalize.query(
          `INSERT INTO market_notifications (user_id, actor_user_id, type, title, message, link)
           VALUES
             ($1, $2, 'purchase', 'Purchase complete', $3, $5),
             ($2, $1, 'sale', 'You received bCash', $4, $5)`,
          [
            row.buyer_user_id, row.seller_user_id,
            "You now own " + detail.character_name + ". You bought them from " + detail.seller_name + " for " + amountText + ".",
            detail.buyer_name + " bought " + detail.character_name + " from you for " + amountText + ". The payment was added to your bCash wallet.",
            "/" + detail.character_slug
          ]
        );
      }
      await finalize.query(
        `INSERT INTO ownership_history (listing_id, seller_user_id, buyer_user_id, price_bcash)
         VALUES ($1, $2, $3, $4)`,
        [row.listing_id, row.seller_user_id, row.buyer_user_id, row.price_bcash]
      );
      await finalize.query(
        `INSERT INTO bcash_ledger (user_id, amount, transaction_type, reference_id, idempotency_key, metadata)
         VALUES
           ($1, $2, 'marketplace_purchase', $3, $4, $6::jsonb),
           ($5, $7, 'marketplace_sale', $3, $8, $9::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          row.buyer_user_id, -Number(row.price_bcash), String(row.listing_id),
          row.idempotency_key + ":buyer", row.seller_user_id,
          JSON.stringify({ listingId: row.listing_id, sellerUserId: row.seller_user_id }),
          Number(row.price_bcash) - Number(transfer.body.platformFee || 0), row.idempotency_key + ":seller",
          JSON.stringify({ listingId: row.listing_id, buyerUserId: row.buyer_user_id, platformFee: Number(transfer.body.platformFee || 0) })
        ]
      );
      await finalize.query(
        "UPDATE game_users SET bcash_cached = $2, updated_at = now() WHERE discord_id = $1",
        [String(session.discordId), Number(transfer.body.buyerWallet)]
      );
      const sellerDiscord = await finalize.query(
        "SELECT discord_id FROM game_users WHERE id = $1",
        [row.seller_user_id]
      );
      if (sellerDiscord.rowCount) {
        await finalize.query(
          "UPDATE game_users SET bcash_cached = $2, updated_at = now() WHERE id = $1",
          [row.seller_user_id, Number(transfer.body.sellerWallet)]
        );
      }
      await finalize.query(
        "UPDATE market_purchases SET status = 'completed', platform_fee_bcash = $2, failure_reason = NULL, updated_at = now() WHERE idempotency_key = $1",
        [row.idempotency_key, Number(transfer.body.platformFee || 0)]
      );
      await finalize.query(
        "INSERT INTO market_treasury_ledger (amount, transaction_type, reference_id, idempotency_key, metadata) SELECT $1::bigint, 'marketplace_fee', $2, $3, $4::jsonb WHERE $1::bigint > 0 ON CONFLICT (idempotency_key) DO NOTHING",
        [Number(transfer.body.platformFee || 0), String(row.listing_id), row.idempotency_key + ":fee", JSON.stringify({ buyerUserId: row.buyer_user_id, sellerUserId: row.seller_user_id })]
      );
    }
    await finalize.query("COMMIT");
    try {
      const announcement = await pool.query(
        `SELECT buyer.display_name AS buyer_name, buyer.discord_id AS buyer_discord_id,
                character.display_name AS character_name, character.discord_id AS character_discord_id,
                character.profile_slug AS profile_slug
         FROM market_purchases p
         JOIN market_listings listing ON listing.id = p.listing_id
         JOIN game_users character ON character.id = listing.user_id
         JOIN game_users buyer ON buyer.id = p.buyer_user_id
         WHERE p.idempotency_key = $1 AND p.status = 'completed'`,
        [purchase.idempotency_key]
      );
      if (announcement.rowCount) {
        const detail = announcement.rows[0];
        const sent = await botMarketplaceRequest("/internal/marketplace/announce-purchase", {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: purchase.idempotency_key,
            buyerName: detail.buyer_name,
            buyerId: detail.buyer_discord_id,
            characterName: detail.character_name,
            characterId: detail.character_discord_id,
            profileSlug: detail.profile_slug,
            priceBcash: Number(purchase.price_bcash)
          })
        });
        if (!sent.response.ok || sent.body.success !== true) {
          console.error("[MARKETPLACE] Purchase completed, but Discord announcement failed:", sent.body.error || sent.response.status);
        }
      }
    } catch (announcementError) {
      console.error("[MARKETPLACE] Purchase completed, but Discord announcement could not be sent:", announcementError.message);
    }
    return res.json({
      ok: true,
      purchased: true,
      priceBcash: Number(purchase.price_bcash),
      buyerWallet: Number(transfer.body.buyerWallet)
    });
  } catch (error) {
    await finalize.query("ROLLBACK").catch(() => {});
    console.error("[MARKETPLACE] Wallet moved but marketplace finalization is pending retry:", error.message);
    return res.status(202).json({ pending: true, message: "Payment is recorded securely. Ownership is finishing; please retry shortly." });
  } finally {
    finalize.release();
  }
});

app.get("/api/activity", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const q = await pool.query(
      `SELECT p.id, p.status, p.price_bcash, p.platform_fee_bcash, p.created_at,
              character.display_name AS character_name,
              CASE WHEN p.buyer_user_id = $1 THEN 'purchase' ELSE 'sale' END AS direction
       FROM market_purchases p
       JOIN market_listings l ON l.id = p.listing_id
       JOIN game_users character ON character.id = l.user_id
       WHERE p.buyer_user_id = $1 OR p.seller_user_id = $1
       ORDER BY p.created_at DESC LIMIT 50`,
      [session.sub]
    );
    res.json({ activity: q.rows.map(row => ({
      id: String(row.id),
      status: row.status,
      amount: Number(row.price_bcash),
      fee: Number(row.platform_fee_bcash || 0),
      characterName: row.character_name,
      direction: row.direction,
      createdAt: row.created_at
    }))});
  } catch (error) {
    console.error("[MARKETPLACE] Activity lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your activity." });
  }
});


app.get("/api/rankings", async (_req, res) => {
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    const [valuable, highestSale, mostPopular, topOwners] = await Promise.all([
      pool.query(`
        WITH latest AS (
          SELECT DISTINCT ON (user_id) user_id, price_bcash
          FROM market_listings WHERE status = 'listed'
          ORDER BY user_id, created_at DESC, id DESC
        )
        SELECT u.display_name, u.avatar_url, latest.price_bcash AS value
        FROM latest JOIN game_users u ON u.id = latest.user_id
        ORDER BY latest.price_bcash DESC, u.display_name ASC LIMIT 10
      `),
      pool.query(`
        SELECT u.display_name, u.avatar_url, MAX(h.price_bcash) AS value, COUNT(*) AS trades
        FROM ownership_history h
        JOIN market_listings l ON l.id = h.listing_id
        JOIN game_users u ON u.id = l.user_id
        GROUP BY u.id, u.display_name, u.avatar_url
        ORDER BY MAX(h.price_bcash) DESC, COUNT(*) DESC, u.display_name ASC LIMIT 10
      `),
      pool.query(`
        SELECT u.display_name, u.avatar_url,
               (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS value
        FROM game_users u
        ORDER BY value DESC, u.display_name ASC LIMIT 10
      `),
      pool.query(`
        WITH latest AS (
          SELECT DISTINCT ON (user_id) user_id, owner_user_id, price_bcash
          FROM market_listings WHERE status = 'listed'
          ORDER BY user_id, created_at DESC, id DESC
        )
        SELECT owner.display_name, owner.avatar_url,
               SUM(latest.price_bcash) AS value, COUNT(*) AS friends
        FROM latest
        JOIN game_users owner ON owner.id = latest.owner_user_id
        WHERE latest.user_id <> latest.owner_user_id
        GROUP BY owner.id, owner.display_name, owner.avatar_url
        ORDER BY SUM(latest.price_bcash) DESC, COUNT(*) DESC, owner.display_name ASC LIMIT 10
      `)
    ]);
    const rows = result => result.rows.map(row => ({
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      value: Number(row.value || 0),
      trades: row.trades === undefined ? undefined : Number(row.trades),
      friends: row.friends === undefined ? undefined : Number(row.friends)
    }));
    res.json({
      rankings: {
        mostValuable: rows(valuable),
        highestSale: rows(highestSale),
        mostPopular: rows(mostPopular),
        topOwners: rows(topOwners)
      }
    });
  } catch (error) {
    console.error("[MARKETPLACE] Rankings lookup failed:", error.message);
    res.status(500).json({ error: "Could not load member rankings." });
  }
});

app.get("/api/marketplace", async (req, res) => {
  try {
    await syncBarracksMemberProfiles();
  } catch (error) {
    console.error("[MARKETPLACE] Barracks member sync unavailable:", error.message);
  }
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    const session = readSession(req);
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const limit = 20;
    const search = String(req.query.search || "").trim().slice(0, 100);
    const sort = ["popular", "new"].includes(String(req.query.sort)) ? String(req.query.sort) : "all";
    const discordId = session?.discordId ? String(session.discordId) : null;
    const filterSql = `l.status = 'listed'
      AND ($1::text IS NULL OR u.discord_id <> $1)
      AND ($1::text IS NULL OR owner.discord_id <> $1)
      AND ($2::text = '' OR u.display_name ILIKE '%' || $2 || '%')`;
    const count = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM market_listings l
       JOIN game_users u ON u.id = l.user_id
       JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE ${filterSql}`,
      [discordId, search]
    );
    const totalCount = Number(count.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const currentPage = Math.min(page, totalPages);
    const orderBy = sort === "popular"
      ? "popularity DESC, l.created_at DESC"
      : sort === "new"
        ? "l.created_at DESC"
        : "l.created_at DESC, l.id DESC";
    const q = await pool.query(
      `SELECT l.id, l.user_id AS character_user_id, l.owner_user_id, l.display_name, l.avatar_url, l.price_bcash,
              (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS popularity,
              l.created_at, u.profile_slug,
              owner.display_name AS owner_name, owner.discord_id AS owner_discord_id,
              EXISTS (SELECT 1 FROM market_purchases p WHERE p.listing_id = l.id AND p.status = 'pending') AS purchase_pending
       FROM market_listings l
       JOIN game_users u ON u.id = l.user_id
       JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE ${filterSql}
       ORDER BY ${orderBy}
       LIMIT $3 OFFSET $4`,
      [discordId, search, limit, (currentPage - 1) * limit]
    );
    res.json({
      listings: q.rows.map(({ owner_user_id, owner_discord_id, character_user_id, ...listing }) => ({
        ...listing,
        isMine: Boolean(session && String(session.discordId) === String(owner_discord_id)),
        purchasePending: Boolean(listing.purchase_pending),
        characterId: String(character_user_id)
      })),
      pagination: { page: currentPage, limit, totalCount, totalPages, hasPrevious: currentPage > 1, hasNext: currentPage < totalPages }
    });
  } catch (error) {
    console.error("[MARKETPLACE] Could not load marketplace:", error.message);
    res.status(500).json({ error: "Could not load marketplace." });
  }
});

app.get("/friends-market", (_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.use((_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.listen(PORT, "0.0.0.0", () => {
  console.log("Friends Market listening on " + PORT);
  if (pool) {
    applyInactivityDepreciation().catch(error => console.error("[MARKETPLACE] Initial depreciation check failed:", error.message));
    const timer = setInterval(() => {
      applyInactivityDepreciation().catch(error => console.error("[MARKETPLACE] Depreciation check failed:", error.message));
    }, 6 * 60 * 60 * 1000);
    timer.unref?.();
  }
});
)
      );
      CREATE INDEX IF NOT EXISTS restaurant_city_invites_incoming_idx
        ON restaurant_city_friend_invitations (invitee_discord_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS restaurant_city_invites_outgoing_idx
        ON restaurant_city_friend_invitations (inviter_user_id, status, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS restaurant_city_invites_one_pending_idx
        ON restaurant_city_friend_invitations (inviter_user_id, invitee_discord_id)
        WHERE status = 'pending';
    `).then(() => { restaurantCityInviteTableReady = true; })
      .catch(error => { restaurantCityInviteTablePromise = null; throw error; });
  }
  await restaurantCityInviteTablePromise;
}

app.get("/api/restaurant-city/invitations", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!pool) return res.status(503).json({ error: "Friend invitations are temporarily unavailable." });
  try {
    await ensureRestaurantCityInviteTable();
    const [incoming, outgoing] = await Promise.all([
      pool.query(
        `SELECT i.id, i.staff_role, i.status, i.created_at, i.expires_at,
                inviter.display_name AS inviter_name, inviter.discord_username AS inviter_username
         FROM restaurant_city_friend_invitations i
         JOIN game_users inviter ON inviter.id = i.inviter_user_id
         WHERE i.invitee_discord_id = $1 AND i.status = 'pending' AND i.expires_at > now()
         ORDER BY i.created_at DESC LIMIT 50`,
        [session.discordId]
      ),
      pool.query(
        `SELECT i.id, i.staff_role, i.status, i.created_at, i.expires_at,
                recipient.display_name AS invitee_name, i.invitee_discord_id
         FROM restaurant_city_friend_invitations i
         LEFT JOIN game_users recipient ON recipient.discord_id = i.invitee_discord_id
         WHERE i.inviter_user_id = $1 AND i.status IN ('pending', 'accepted', 'declined')
         ORDER BY i.created_at DESC LIMIT 20`,
        [session.sub]
      )
    ]);
    res.json({
      incoming: incoming.rows.map(row => ({
        id: String(row.id), role: row.staff_role, status: row.status,
        createdAt: row.created_at, expiresAt: row.expires_at,
        inviterName: row.inviter_name, inviterUsername: row.inviter_username
      })),
      outgoing: outgoing.rows.map(row => ({
        id: String(row.id), role: row.staff_role, status: row.status,
        createdAt: row.created_at, expiresAt: row.expires_at,
        inviteeName: row.invitee_name || "Discord friend", inviteeDiscordId: row.invitee_discord_id
      }))
    });
  } catch (error) {
    console.error("[RESTAURANT CITY] Invitation list failed:", error.message);
    res.status(500).json({ error: "Could not load friend invitations." });
  }
});

app.post("/api/restaurant-city/invitations", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  if (!pool) return res.status(503).json({ error: "Friend invitations are temporarily unavailable." });
  const inviteeDiscordId = String(req.body?.inviteeDiscordId || "");
  const role = req.body?.role;
  if (!/^[0-9]{17,20}$/.test(inviteeDiscordId) || !["chef", "waiter"].includes(role)) {
    return res.status(400).json({ error: "Choose a valid Discord friend and staff role." });
  }
  if (inviteeDiscordId === String(session.discordId)) {
    return res.status(400).json({ error: "You cannot invite yourself." });
  }
  try {
    await ensureRestaurantCityInviteTable();
    await pool.query("UPDATE restaurant_city_friend_invitations SET status = 'cancelled' WHERE status = 'pending' AND expires_at <= now()");
    const rate = await pool.query(
      "SELECT COUNT(*)::int AS sent FROM restaurant_city_friend_invitations WHERE inviter_user_id = $1 AND created_at > now() - interval '1 hour'",
      [session.sub]
    );
    if (Number(rate.rows[0]?.sent || 0) >= 20) return res.status(429).json({ error: "You have sent the hourly invitation limit. Please try again later." });
    const existing = await pool.query(
      `SELECT id FROM restaurant_city_friend_invitations
       WHERE inviter_user_id = $1 AND invitee_discord_id = $2
         AND status = 'pending' AND expires_at > now()
       LIMIT 1`,
      [session.sub, inviteeDiscordId]
    );
    if (existing.rowCount) return res.status(409).json({ error: "You already have a pending invitation for this friend." });
    const created = await pool.query(
      `INSERT INTO restaurant_city_friend_invitations (inviter_user_id, invitee_discord_id, staff_role)
       VALUES ($1, $2, $3)
       RETURNING id, staff_role, status, created_at, expires_at`,
      [session.sub, inviteeDiscordId, role]
    );
    res.status(201).json({ invitation: {
      id: String(created.rows[0].id), role: created.rows[0].staff_role,
      status: created.rows[0].status, createdAt: created.rows[0].created_at,
      expiresAt: created.rows[0].expires_at
    }});
  } catch (error) {
    console.error("[RESTAURANT CITY] Invitation create failed:", error.message);
    res.status(500).json({ error: "Could not send this invitation." });
  }
});

app.post("/api/restaurant-city/invitations/:id/respond", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  if (!pool) return res.status(503).json({ error: "Friend invitations are temporarily unavailable." });
  const invitationId = String(req.params.id || "");
  const response = req.body?.response;
  if (!/^[0-9]{1,20}$/.test(invitationId) || !["accepted", "declined"].includes(response)) {
    return res.status(400).json({ error: "Invalid invitation response." });
  }
  try {
    await ensureRestaurantCityInviteTable();
    const updated = await pool.query(
      `UPDATE restaurant_city_friend_invitations
       SET status = $1, responded_at = now()
       WHERE id = $2 AND invitee_discord_id = $3
         AND status = 'pending' AND expires_at > now()
       RETURNING id, staff_role, status`,
      [response, invitationId, String(session.discordId)]
    );
    if (!updated.rowCount) return res.status(404).json({ error: "This invitation is unavailable, expired, or belongs to another Discord account." });
    res.json({ invitation: {
      id: String(updated.rows[0].id), role: updated.rows[0].staff_role,
      status: updated.rows[0].status
    }});
  } catch (error) {
    console.error("[RESTAURANT CITY] Invitation response failed:", error.message);
    res.status(500).json({ error: "Could not update this invitation." });
  }
});

app.get("/api/notifications", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    await ensureMarketNotifications();
    const [items, count] = await Promise.all([
      pool.query(
        `SELECT n.id, n.type, n.title, n.message, n.link, n.read_at, n.created_at,
                actor.display_name AS actor_name, actor.avatar_url AS actor_avatar
         FROM market_notifications n
         LEFT JOIN game_users actor ON actor.id = n.actor_user_id
         WHERE n.user_id = $1
         ORDER BY n.created_at DESC, n.id DESC LIMIT 20`,
        [session.sub]
      ),
      pool.query("SELECT COUNT(*)::int AS unread_count FROM market_notifications WHERE user_id = $1 AND read_at IS NULL", [session.sub])
    ]);
    res.set("Cache-Control", "no-store");
    res.json({
      notifications: items.rows.map(row => ({
        id: String(row.id), type: row.type, title: row.title, message: row.message,
        link: row.link, read: Boolean(row.read_at), createdAt: row.created_at,
        actorName: row.actor_name, actorAvatar: row.actor_avatar
      })),
      unreadCount: Number(count.rows[0]?.unread_count || 0)
    });
  } catch (error) {
    console.error("[MARKETPLACE] Notifications lookup failed:", error.message);
    res.status(500).json({ error: "Could not load notifications." });
  }
});

app.post("/api/notifications/read-all", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    await ensureMarketNotifications();
    await pool.query("UPDATE market_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [session.sub]);
    res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Notifications update failed:", error.message);
    res.status(500).json({ error: "Could not mark notifications as read." });
  }
});

app.post("/api/notifications/:id/read", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    await ensureMarketNotifications();
    await pool.query(
      "UPDATE market_notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL",
      [req.params.id, session.sub]
    );
    res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Notification update failed:", error.message);
    res.status(500).json({ error: "Could not update this notification." });
  }
});

let memberSyncAt = 0;
let memberSyncPromise = null;

async function syncBarracksMemberProfiles() {
  if (memberSyncPromise) return memberSyncPromise;
  if (Date.now() - memberSyncAt < 15 * 60 * 1000) return { skipped: true };
  memberSyncPromise = (async () => {
    let after = '';
    let imported = 0;
    let pages = 0;
    do {
      const pathname = '/internal/marketplace/members' + (after ? '?after=' + encodeURIComponent(after) : '');
      const { response, body } = await botMarketplaceRequest(pathname);
      if (!response.ok) throw new Error(body.error || 'Barracks member directory is unavailable.');
      const members = Array.isArray(body.members) ? body.members : [];
      if (members.length) {
        await pool.query(
          `INSERT INTO game_users (discord_id, display_name, avatar_url, discord_username, profile_slug)
           SELECT x.discord_id, x.display_name, x.avatar_url, x.discord_username,
                  CASE WHEN EXISTS (
                    SELECT 1 FROM game_users existing
                    WHERE existing.profile_slug = x.discord_username
                      AND existing.discord_id <> x.discord_id
                  ) THEN x.discord_username || '-' || right(x.discord_id, 4)
                  ELSE x.discord_username END
           FROM jsonb_to_recordset($1::jsonb) AS x(
             discord_id text, display_name text, avatar_url text, discord_username text
           )
           ON CONFLICT (discord_id) DO UPDATE SET
             display_name = EXCLUDED.display_name,
             avatar_url = EXCLUDED.avatar_url,
             discord_username = EXCLUDED.discord_username,
             updated_at = now()`,
          [JSON.stringify(members.map(member => ({
            discord_id: String(member.discordId),
            display_name: String(member.displayName || member.username || 'Barracks Member').slice(0, 80),
            avatar_url: member.avatarUrl || null,
            discord_username: String(member.username || 'member').toLowerCase()
          })))]
        );
        imported += members.length;
      }
      pages += 1;
      after = body.nextAfter || '';
      if (pages >= 100) throw new Error('Barracks member sync reached the safety page limit.');
    } while (after);
    await ensureMarketProfiles();
    memberSyncAt = Date.now();
    console.log('[MARKETPLACE] Barracks member sync completed:', imported, 'members across', pages, 'pages.');
    return { imported, pages };
  })().finally(() => { memberSyncPromise = null; });
  return memberSyncPromise;
}

async function ensureMarketProfiles() {
  await pool.query("WITH latest AS (SELECT DISTINCT ON (user_id) id, user_id, status FROM market_listings ORDER BY user_id, created_at DESC, id DESC) UPDATE market_listings l SET status = 'listed', updated_at = now() FROM latest x WHERE l.id = x.id AND l.status <> 'listed'");
  await pool.query("INSERT INTO market_listings (user_id, owner_user_id, display_name, avatar_url, price_bcash, status) SELECT u.id, u.id, u.display_name, u.avatar_url, 10000, 'listed' FROM game_users u WHERE NOT EXISTS (SELECT 1 FROM market_listings l WHERE l.user_id = u.id)");
  await pool.query(`CREATE TABLE IF NOT EXISTS market_member_activity (
    discord_id text PRIMARY KEY,
    last_active_at timestamptz NOT NULL DEFAULT now(),
    depreciation_tier smallint NOT NULL DEFAULT 0 CHECK (depreciation_tier BETWEEN 0 AND 3),
    last_activity_type text NOT NULL DEFAULT 'initial'
  )`);
  await pool.query(`INSERT INTO market_member_activity (discord_id, last_active_at)
    SELECT discord_id, now() FROM game_users
    ON CONFLICT (discord_id) DO NOTHING`);
  await ensureProfileHearts();
  await pool.query("ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS popularity_count_applied integer");
  await pool.query(`UPDATE market_listings l
    SET popularity_count_applied = x.popularity,
        price_bcash = GREATEST(1000, FLOOR(l.price_bcash * (1 + LEAST(100, x.popularity) * 0.005)))
    FROM (
      SELECT u.id AS user_id, COUNT(h.giver_user_id)::int AS popularity
      FROM game_users u
      LEFT JOIN profile_hearts h ON h.profile_user_id = u.id
      GROUP BY u.id
    ) x
    WHERE l.user_id = x.user_id AND l.popularity_count_applied IS NULL`);
  await pool.query("ALTER TABLE market_listings ALTER COLUMN popularity_count_applied SET DEFAULT 0");
  await pool.query("ALTER TABLE market_listings ALTER COLUMN popularity_count_applied SET NOT NULL");
  await pool.query("ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS popularity_pricing_version integer");
  await pool.query(`UPDATE market_listings
    SET price_bcash = GREATEST(1000, FLOOR(
          price_bcash / (1 + LEAST(100, popularity_count_applied) * 0.005)
          + LEAST(1000, popularity_count_applied) * 1000
        )),
        popularity_pricing_version = 2,
        updated_at = now()
    WHERE popularity_pricing_version IS NULL`);
}

async function applyInactivityDepreciation() {
  if (!pool) return;
  await ensureMarketProfiles();
  const result = await pool.query(`
    SELECT a.discord_id, a.depreciation_tier, l.id AS listing_id, l.price_bcash,
      CASE
        WHEN a.last_active_at <= now() - interval '30 days' THEN 3
        WHEN a.last_active_at <= now() - interval '14 days' THEN 2
        WHEN a.last_active_at <= now() - interval '7 days' THEN 1
        ELSE 0
      END AS target_tier
    FROM market_member_activity a
    JOIN game_users u ON u.discord_id = a.discord_id
    JOIN LATERAL (
      SELECT id, price_bcash FROM market_listings
      WHERE user_id = u.id AND status = 'listed'
      ORDER BY created_at DESC, id DESC LIMIT 1
    ) l ON true
    WHERE a.depreciation_tier < CASE
      WHEN a.last_active_at <= now() - interval '30 days' THEN 3
      WHEN a.last_active_at <= now() - interval '14 days' THEN 2
      WHEN a.last_active_at <= now() - interval '7 days' THEN 1
      ELSE 0 END
  `);
  let changed = 0;
  for (const row of result.rows) {
    const tier = Number(row.target_tier);
    const previous = Number(row.depreciation_tier);
    const factor = previous === 0 && tier >= 1 ? 0.98
      : previous === 1 && tier >= 2 ? (0.95 / 0.98)
      : previous === 2 && tier >= 3 ? (0.90 / 0.95) : 1;
    if (factor < 1) {
      await pool.query(
        "UPDATE market_listings SET price_bcash = GREATEST(1000, FLOOR(price_bcash * $2)), updated_at = now() WHERE id = $1",
        [row.listing_id, factor]
      );
    }
    await pool.query("UPDATE market_member_activity SET depreciation_tier = $2 WHERE discord_id = $1", [row.discord_id, tier]);
    changed += 1;
  }
  if (changed) console.log("[MARKETPLACE] Applied inactivity depreciation to", changed, "members.");
}


async function ensureProfileHearts() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_hearts (
    profile_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
    giver_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_user_id, giver_user_id),
    CHECK (profile_user_id <> giver_user_id)
  )`);
}


async function ensureProfileBackground() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_backgrounds (
    user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
    image_url text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
}
function parseProfileBackgroundUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  let parsed;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  if (parsed.hostname.length > 253) return null;
  return parsed.toString();
}

async function ensureProfileMusic() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_music (
    user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('youtube', 'spotify', 'audio')),
    source_url text NOT NULL,
    embed_url text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`DO $profile_music_migration$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'profile_music'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%audio%'
      ) THEN
        ALTER TABLE profile_music DROP CONSTRAINT IF EXISTS profile_music_provider_check;
        ALTER TABLE profile_music ADD CONSTRAINT profile_music_provider_check
          CHECK (provider IN ('youtube', 'spotify', 'audio'));
      END IF;
    END
  $profile_music_migration$`);
}
function parseProfileMusicUrl(value) {
  if (typeof value !== "string" || value.length > 500) return null;
  let parsed;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "open.spotify.com") {
    const match = parsed.pathname.match(/^\/(?:intl-[a-z]{2}\/)?(track|album|playlist)\/([A-Za-z0-9]{22})\/?$/i);
    if (!match) return null;
    const kind = match[1].toLowerCase(), id = match[2];
    return { provider: "spotify", sourceUrl: "https://open.spotify.com/" + kind + "/" + id, embedUrl: "https://open.spotify.com/embed/" + kind + "/" + id + "?utm_source=generator" };
  }
  const extension = parsed.pathname.toLowerCase().match(/\.(mp3|m4a|aac|ogg|opus|wav|flac)$/);
  if (extension) return { provider: "audio", sourceUrl: parsed.toString(), embedUrl: "" };
  return null;
}

async function ensureProfileAboutMe() {
  await pool.query(`CREATE TABLE IF NOT EXISTS profile_about_me (
    user_id bigint PRIMARY KEY REFERENCES game_users(id) ON DELETE CASCADE,
    about_me text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (char_length(about_me) <= 500)
  )`);
}

async function ensureMarketNotifications() {
  await pool.query(`CREATE TABLE IF NOT EXISTS market_notifications (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
    actor_user_id bigint REFERENCES game_users(id) ON DELETE SET NULL,
    type text NOT NULL,
    title text NOT NULL,
    message text NOT NULL,
    link text,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query("CREATE INDEX IF NOT EXISTS market_notifications_user_created_idx ON market_notifications (user_id, created_at DESC)");
  await pool.query("CREATE INDEX IF NOT EXISTS market_notifications_unread_idx ON market_notifications (user_id, created_at DESC) WHERE read_at IS NULL");
}

app.get("/api/profile", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    await ensureProfileAboutMe();
    await ensureProfileMusic();
    await ensureProfileBackground();
    const q = await pool.query(
      `SELECT u.display_name, u.avatar_url,
              (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS popularity,
              u.profile_slug,
              l.id AS listing_id, l.price_bcash, l.status AS listing_status,
              owner.display_name AS owner_name, owner.avatar_url AS owner_avatar_url, owner.profile_slug AS owner_profile_slug,
              (owner.id = u.id) AS is_self_owner
       FROM game_users u
       LEFT JOIN LATERAL (
         SELECT id, owner_user_id, price_bcash, status
         FROM market_listings
         WHERE user_id = u.id AND status = 'listed'
         ORDER BY created_at DESC LIMIT 1
       ) l ON true
       LEFT JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE u.id = $1`,
      [session.sub]
    );
    if (!q.rowCount) return res.status(404).json({ error: "Game profile not found." });
    const row = q.rows[0];
    const about = await pool.query("SELECT about_me FROM profile_about_me WHERE user_id = $1", [session.sub]);
    const music = await pool.query("SELECT provider, source_url, embed_url FROM profile_music WHERE user_id = $1", [session.sub]);
    const background = await pool.query("SELECT image_url FROM profile_backgrounds WHERE user_id = $1", [session.sub]);
    const clan = await getBarracksClan(session.discordId);
    res.json({ profile: {
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      profileSlug: row.profile_slug,
      profileUrl: "/" + row.profile_slug,
      popularity: row.popularity,
      aboutMe: about.rows[0]?.about_me || "",
      music: music.rows[0] ? { provider: music.rows[0].provider, sourceUrl: music.rows[0].source_url, embedUrl: music.rows[0].embed_url } : null,
      backgroundUrl: background.rows[0]?.image_url || "",
      clan,
      listing: row.listing_id ? { id: row.listing_id, priceBcash: row.price_bcash, status: row.listing_status } : null,
      owner: row.owner_name ? { displayName: row.owner_name, avatarUrl: row.owner_avatar_url, profileSlug: row.owner_profile_slug, isSelf: Boolean(row.is_self_owner) } : null
    }});
  } catch (error) {
    console.error("[MARKETPLACE] Profile lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your game profile." });
  }
});

app.put("/api/profile/about-me", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  const aboutMe = typeof req.body?.aboutMe === "string" ? req.body.aboutMe.trim() : null;
  if (aboutMe === null) return res.status(400).json({ error: "About Me must be text." });
  if (aboutMe.length > 500) return res.status(400).json({ error: "About Me must be 500 characters or fewer." });
  try {
    await ensureProfileAboutMe();
    await pool.query(
      `INSERT INTO profile_about_me (user_id, about_me, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (user_id) DO UPDATE SET about_me = EXCLUDED.about_me, updated_at = now()`,
      [session.sub, aboutMe]
    );
    res.json({ aboutMe, message: "About Me saved." });
  } catch (error) {
    console.error("[MARKETPLACE] About Me update failed:", error.message);
    res.status(500).json({ error: "Could not save About Me." });
  }
});


app.put("/api/profile/background", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  try {
    await ensureProfileBackground();
    if (!rawUrl) {
      await pool.query("DELETE FROM profile_backgrounds WHERE user_id = $1", [session.sub]);
      return res.json({ ok: true, backgroundUrl: "", message: "Profile background removed." });
    }
    const imageUrl = parseProfileBackgroundUrl(rawUrl);
    if (!imageUrl) return res.status(400).json({ error: "Enter a valid public HTTPS image URL." });
    await pool.query(
      `INSERT INTO profile_backgrounds (user_id, image_url, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (user_id) DO UPDATE SET image_url = EXCLUDED.image_url, updated_at = now()`,
      [session.sub, imageUrl]
    );
    res.json({ ok: true, backgroundUrl: imageUrl, message: "Profile background saved." });
  } catch (error) {
    console.error("[MARKETPLACE] Profile background update failed:", error.message);
    res.status(500).json({ error: "Could not save profile background." });
  }
});

app.put("/api/profile/music", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  try {
    await ensureProfileMusic();
    if (!rawUrl) {
      await pool.query("DELETE FROM profile_music WHERE user_id = $1", [session.sub]);
      return res.json({ ok: true, music: null, message: "Profile music removed." });
    }
    const music = parseProfileMusicUrl(rawUrl);
    if (!music) return res.status(400).json({ error: "Use a Spotify track, album, or playlist link, or a direct HTTPS audio-file URL ending in .mp3, .m4a, .aac, .ogg, .opus, .wav, or .flac." });
    await pool.query(
      `INSERT INTO profile_music (user_id, provider, source_url, embed_url, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (user_id) DO UPDATE SET provider = EXCLUDED.provider, source_url = EXCLUDED.source_url, embed_url = EXCLUDED.embed_url, updated_at = now()`,
      [session.sub, music.provider, music.sourceUrl, music.embedUrl]
    );
    res.json({ ok: true, music, message: "Profile music saved." });
  } catch (error) {
    console.error("[MARKETPLACE] Profile music update failed:", error.message);
    res.status(500).json({ error: "Could not save profile music." });
  }
});

app.get("/api/profiles/:slug", async (req, res) => {
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    await ensureProfileAboutMe();
    await ensureProfileMusic();
    await ensureProfileBackground();
    const viewer = readSession(req);
    const result = await pool.query(
      `SELECT u.id, u.discord_id, u.display_name, u.avatar_url,
              (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS popularity,
              EXISTS (SELECT 1 FROM profile_hearts h WHERE h.profile_user_id = u.id AND h.giver_user_id = $2) AS hearted_by_me,
              (u.id = $2) AS is_own_profile,
              u.profile_slug,
              l.id AS listing_id, l.price_bcash, owner.display_name AS owner_name,
              owner.avatar_url AS owner_avatar_url, (owner.id = u.id) AS is_self_owner
       FROM game_users u
       LEFT JOIN LATERAL (
         SELECT id, owner_user_id, price_bcash
         FROM market_listings WHERE user_id = u.id AND status = 'listed'
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) l ON true
       LEFT JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE u.profile_slug = $1`,
      [req.params.slug, viewer?.sub || null]
    );
    if (!result.rowCount) {
      const alias = await pool.query(
        `SELECT u.profile_slug FROM profile_slug_aliases a
         JOIN game_users u ON u.id = a.user_id
         WHERE a.slug = $1 LIMIT 1`,
        [req.params.slug]
      );
      if (alias.rowCount) return res.json({ redirectTo: "/" + alias.rows[0].profile_slug });
      return res.status(404).json({ error: "Profile not found." });
    }
    const row = result.rows[0];
    const about = await pool.query("SELECT about_me FROM profile_about_me WHERE user_id = $1", [row.id]);
    const music = await pool.query("SELECT provider, source_url, embed_url FROM profile_music WHERE user_id = $1", [row.id]);
    const background = await pool.query("SELECT image_url FROM profile_backgrounds WHERE user_id = $1", [row.id]);
    const clan = await getBarracksClan(row.discord_id);
    const owned = await pool.query(
      `SELECT u.display_name, u.avatar_url, latest.price_bcash, u.profile_slug
       FROM game_users u
       JOIN LATERAL (
         SELECT owner_user_id, price_bcash
         FROM market_listings WHERE user_id = u.id AND status = 'listed'
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) latest ON latest.owner_user_id = $1
       WHERE u.id <> $1
       ORDER BY u.display_name ASC LIMIT 100`,
      [row.id]
    );
    res.json({ profile: {
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      popularity: Number(row.popularity || 0),
      aboutMe: about.rows[0]?.about_me || "",
      music: music.rows[0] ? { provider: music.rows[0].provider, sourceUrl: music.rows[0].source_url, embedUrl: music.rows[0].embed_url } : null,
      backgroundUrl: background.rows[0]?.image_url || "",
      clan,
      heartedByMe: Boolean(row.hearted_by_me),
      isOwnProfile: Boolean(row.is_own_profile),
      profileSlug: row.profile_slug,
      profileUrl: "/" + row.profile_slug,
      listing: row.listing_id ? { id: String(row.listing_id), priceBcash: Number(row.price_bcash) } : null,
      owner: row.owner_name ? { displayName: row.owner_name, avatarUrl: row.owner_avatar_url, isSelf: Boolean(row.is_self_owner) } : null,
      ownedMembers: owned.rows.map(member => ({
        displayName: member.display_name, avatarUrl: member.avatar_url,
        priceBcash: Number(member.price_bcash), profileUrl: "/" + member.profile_slug
      }))
    }});
  } catch (error) {
    console.error("[MARKETPLACE] Public profile lookup failed:", error.message);
    res.status(500).json({ error: "Could not load this profile." });
  }
});

app.post("/api/profiles/:slug/heart", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    const target = await pool.query("SELECT id, display_name, profile_slug FROM game_users WHERE profile_slug = $1", [req.params.slug]);
    if (!target.rowCount) return res.status(404).json({ error: "Profile not found." });
    if (String(target.rows[0].id) === String(session.sub)) {
      return res.status(400).json({ error: "You cannot heart your own profile." });
    }
    const membership = await botMarketplaceRequest("/internal/marketplace/balance/" + encodeURIComponent(session.discordId));
    if (!membership.response.ok) {
      return res.status(403).json({ error: "Join the Barracks Discord server to give profile hearts." });
    }
    const profileUserId = target.rows[0].id;
    const client = await pool.connect();
    let hearted;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM game_users WHERE id = $1 FOR UPDATE", [profileUserId]);
      const removed = await client.query(
        "DELETE FROM profile_hearts WHERE profile_user_id = $1 AND giver_user_id = $2 RETURNING profile_user_id",
        [profileUserId, session.sub]
      );
      hearted = removed.rowCount === 0;
      if (hearted) {
        await client.query(
          "INSERT INTO profile_hearts (profile_user_id, giver_user_id) VALUES ($1, $2)",
          [profileUserId, session.sub]
        );
        await ensureMarketNotifications();
        await client.query(
          `INSERT INTO market_notifications (user_id, actor_user_id, type, title, message, link)
           SELECT target.id, actor.id, 'heart', 'You received a heart',
                  actor.display_name || ' sent you a heart.', '/' || actor.profile_slug
           FROM game_users target, game_users actor
           WHERE target.id = $1 AND actor.id = $2`,
          [profileUserId, session.sub]
        );
      }
      const count = await client.query("SELECT COUNT(*)::int AS popularity FROM profile_hearts WHERE profile_user_id = $1", [profileUserId]);
      const popularity = Number(count.rows[0].popularity || 0);
      const listing = await client.query(
        `SELECT id, price_bcash, popularity_count_applied
         FROM market_listings
         WHERE user_id = $1 AND status = 'listed'
         ORDER BY created_at DESC, id DESC
         LIMIT 1 FOR UPDATE`,
        [profileUserId]
      );
      let marketValue = null;
      if (listing.rowCount) {
        const current = listing.rows[0];
        const previousPopularity = Number(current.popularity_count_applied || 0);
        const countedHearts = value => Math.min(1000, Math.max(0, Number(value) || 0));
        marketValue = Math.max(1000, Math.floor(
          Number(current.price_bcash) +
          (countedHearts(popularity) - countedHearts(previousPopularity)) * 1000
        ));
        await client.query(
          "UPDATE market_listings SET price_bcash = $2, popularity_count_applied = $3, updated_at = now() WHERE id = $1",
          [current.id, marketValue, popularity]
        );
      }
      await client.query("COMMIT");
      res.json({ ok: true, hearted, popularity, marketValue });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("[MARKETPLACE] Profile heart failed:", error.message);
    res.status(500).json({ error: "Could not give this profile a heart." });
  }
});

app.get("/api/profiles/:slug/comments", async (req, res) => {
  try {
    const session = readSession(req);
    const q = await pool.query(
      `SELECT c.id, c.message, c.created_at, author.display_name AS author_name,
              author.avatar_url AS author_avatar, author.profile_slug AS author_slug,
              (author.id = $2 OR profile.id = $2) AS can_delete
       FROM profile_comments c
       JOIN game_users profile ON profile.id = c.profile_user_id
       JOIN game_users author ON author.id = c.author_user_id
       WHERE profile.profile_slug = $1
       ORDER BY c.created_at DESC, c.id DESC LIMIT 100`,
      [req.params.slug, session?.sub || null]
    );
    res.json({ comments: q.rows.map(row => ({
      id: String(row.id), message: row.message, createdAt: row.created_at,
      authorName: row.author_name, authorAvatar: row.author_avatar,
      authorUrl: "/" + row.author_slug, canDelete: Boolean(row.can_delete)
    }))});
  } catch (error) {
    console.error("[MARKETPLACE] Profile comments lookup failed:", error.message);
    res.status(500).json({ error: "Could not load comments." });
  }
});

app.post("/api/profiles/:slug/comments", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const message = String(req.body?.message || "").trim();
  if (!message || message.length > 500) return res.status(400).json({ error: "Comments must be between 1 and 500 characters." });
  try {
    const membership = await botMarketplaceRequest("/internal/marketplace/balance/" + encodeURIComponent(session.discordId));
    if (!membership.response.ok) return res.status(403).json({ error: "Join the Barracks Discord server to post profile comments." });
    const target = await pool.query("SELECT id FROM game_users WHERE profile_slug = $1", [req.params.slug]);
    if (!target.rowCount) return res.status(404).json({ error: "Profile not found." });
    const recent = await pool.query("SELECT created_at FROM profile_comments WHERE author_user_id = $1 ORDER BY created_at DESC LIMIT 1", [session.sub]);
    if (recent.rowCount && Date.now() - new Date(recent.rows[0].created_at).getTime() < 5000) {
      return res.status(429).json({ error: "Please wait a few seconds before posting another comment." });
    }
    const inserted = await pool.query(
      "INSERT INTO profile_comments (profile_user_id, author_user_id, message) VALUES ($1, $2, $3) RETURNING id, message, created_at",
      [target.rows[0].id, session.sub, message]
    );
    res.status(201).json({ ok: true, comment: { id: String(inserted.rows[0].id), message: inserted.rows[0].message, createdAt: inserted.rows[0].created_at } });
  } catch (error) {
    console.error("[MARKETPLACE] Profile comment create failed:", error.message);
    res.status(500).json({ error: "Could not post your comment." });
  }
});

app.delete("/api/profile-comments/:id", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  try {
    const deleted = await pool.query(
      `DELETE FROM profile_comments c
       USING game_users profile
       WHERE c.id = $1 AND profile.id = c.profile_user_id
         AND (c.author_user_id = $2 OR profile.id = $2)
       RETURNING c.id`,
      [req.params.id, session.sub]
    );
    if (!deleted.rowCount) return res.status(404).json({ error: "Comment not found or you cannot delete it." });
    res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Profile comment delete failed:", error.message);
    res.status(500).json({ error: "Could not delete this comment." });
  }
});

app.get("/api/collection", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    await ensureMarketProfiles();
    const q = await pool.query(
      `SELECT u.id AS character_id, u.display_name, u.avatar_url, u.profile_slug,
              latest.id AS listing_id, latest.price_bcash, latest.status,
              latest.owner_user_id
       FROM game_users u
       LEFT JOIN LATERAL (
         SELECT id, price_bcash, status, owner_user_id
         FROM market_listings WHERE user_id = u.id
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) latest ON true
       WHERE latest.owner_user_id = $1
         AND u.id <> $1
       ORDER BY u.display_name ASC`,
      [session.sub]
    );
    res.json({ collection: q.rows.map(row => ({
      characterId: String(row.character_id),
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      profileSlug: row.profile_slug,
      listingId: row.listing_id ? String(row.listing_id) : null,
      priceBcash: row.price_bcash === null ? null : Number(row.price_bcash),
      listingStatus: row.status || null,
      isSelf: String(row.character_id) === String(session.sub),
      isListed: row.status === "listed"
    }))});
  } catch (error) {
    console.error("[MARKETPLACE] Collection lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your collection." });
  }
});

app.post("/api/listings", (_req, res) => res.status(410).json({ error: "Members are permanently available in the market. Manual listings are no longer used." }));
app.delete("/api/listings/me", (_req, res) => res.status(410).json({ error: "Members cannot be removed from the market." }));

async function getBarracksClan(discordId) {
  try {
    const { response, body } = await botMarketplaceRequest(
      "/internal/marketplace/clan/" + encodeURIComponent(discordId)
    );
    if (!response.ok) {
      console.error("[MARKETPLACE] Clan lookup returned:", response.status, body.error || "unknown error");
      return null;
    }
    return body.clan || null;
  } catch (error) {
    console.error("[MARKETPLACE] Clan lookup unavailable:", error.message);
    return null;
  }
}

async function botMarketplaceRequest(pathname, options = {}) {
  const base = process.env.BOT_API_BASE_URL;
  const secret = process.env.BOT_MARKETPLACE_API_SECRET;
  if (!base || !secret) throw new Error("Barracks wallet connection is not configured.");
  const response = await fetch(new URL(pathname, base), {
    ...options,
    headers: {
      Authorization: "Bearer " + secret,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(10000)
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

app.post("/internal/marketplace/activity", async (req, res) => {
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expected = String(process.env.BOT_MARKETPLACE_API_SECRET || "");
  if (!expected || supplied.length !== expected.length || !safeEqual(supplied, expected)) return res.sendStatus(401);
  const discordId = String(req.body?.discordId || "");
  if (!/^\d{17,20}$/.test(discordId)) return res.status(400).json({ error: "Invalid Discord member." });
  if (!pool) return res.status(503).json({ error: "Database unavailable." });
  try {
    const saved = await pool.query("SELECT id FROM game_users WHERE discord_id = $1", [discordId]);
    if (!saved.rowCount) return res.json({ ok: true, skipped: "profile_not_created" });
    await pool.query(
      `INSERT INTO market_member_activity (discord_id, last_active_at, depreciation_tier, last_activity_type)
       VALUES ($1, now(), 0, $2)
       ON CONFLICT (discord_id) DO UPDATE SET
         last_active_at = GREATEST(market_member_activity.last_active_at, EXCLUDED.last_active_at),
         depreciation_tier = 0,
         last_activity_type = EXCLUDED.last_activity_type`,
      [discordId, String(req.body?.activityType || "discord").slice(0, 24)]
    );
    return res.json({ ok: true });
  } catch (error) {
    console.error("[MARKETPLACE] Activity update failed:", error.message);
    return res.status(500).json({ error: "Could not record activity." });
  }
});

app.get("/api/wallet", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const { response, body } = await botMarketplaceRequest(
      "/internal/marketplace/balance/" + encodeURIComponent(session.discordId)
    );
    if (!response.ok) return res.status(response.status).json({ error: body.error || "Could not load Barracks wallet." });
    res.json({ wallet: body.wallet });
  } catch (error) {
    console.error("[MARKETPLACE] Wallet lookup unavailable:", error.message);
    res.status(503).json({ error: "Barracks wallet is temporarily unavailable." });
  }
});

app.post("/api/marketplace/purchase", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
  const listingId = Number(req.body?.listingId);
  const offer = Number(req.body?.offerBcash);
  if (!Number.isSafeInteger(listingId) || listingId <= 0) {
    return res.status(400).json({ error: "Invalid marketplace member." });
  }
  if (!Number.isSafeInteger(offer) || offer < 1 || offer > 1000000000) {
    return res.status(400).json({ error: "Enter a valid whole-number offer." });
  }

  const client = await pool.connect();
  let purchase;
  try {
    await client.query("BEGIN");
    const buyerResult = await client.query(
      "SELECT id, discord_id FROM game_users WHERE id = $1 FOR UPDATE",
      [session.sub]
    );
    if (!buyerResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Your game profile was not found." });
    }
    const listingResult = await client.query(
      `SELECT l.id, l.user_id AS character_user_id, l.owner_user_id AS seller_user_id,
              l.price_bcash, character.discord_id AS character_discord_id,
              seller.discord_id AS seller_discord_id
       FROM market_listings l
       JOIN game_users character ON character.id = l.user_id
       JOIN game_users seller ON seller.id = l.owner_user_id
       WHERE l.id = $1 AND l.status = 'listed'
       FOR UPDATE OF l`,
      [listingId]
    );
    if (!listingResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "This member is no longer available for purchase." });
    }
    const listing = listingResult.rows[0];
    if (offer <= Number(listing.price_bcash)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Your offer must be higher than the current price of ₱ " + new Intl.NumberFormat("en-PH").format(Number(listing.price_bcash)) + "." });
    }
    if (String(listing.seller_discord_id) === String(session.discordId)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "You cannot buy your own listing." });
    }

    const pending = await client.query(
      "SELECT idempotency_key, buyer_user_id, seller_user_id, price_bcash FROM market_purchases WHERE listing_id = $1 AND status = 'pending' FOR UPDATE",
      [listingId]
    );
    if (pending.rowCount && String(pending.rows[0].buyer_user_id) !== String(session.sub)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Another member is already completing this purchase." });
    }
    if (pending.rowCount) {
      purchase = pending.rows[0];
      if (String(purchase.seller_user_id) !== String(listing.seller_user_id) ||
          Number(purchase.price_bcash) <= Number(listing.price_bcash)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "The listing changed while the purchase was pending." });
      }
      if (Number(purchase.price_bcash) !== offer) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "A purchase is already pending at a different offer. Retry using the original offer amount." });
      }
    } else {
      const idempotencyKey = "friends-market:" + crypto.randomUUID();
      const created = await client.query(
        `INSERT INTO market_purchases
         (listing_id, buyer_user_id, seller_user_id, price_bcash, idempotency_key, status)
         VALUES ($1, $2, $3, $4, $5, 'pending')
         RETURNING idempotency_key, buyer_user_id, seller_user_id, price_bcash`,
        [listingId, session.sub, listing.seller_user_id, offer, idempotencyKey]
      );
      purchase = created.rows[0];
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") {
      return res.status(409).json({ error: "This listing is already being purchased. Refresh and try again." });
    }
    console.error("[MARKETPLACE] Could not reserve listing:", error.message);
    return res.status(500).json({ error: "Could not start this purchase." });
  } finally {
    client.release();
  }

  let transfer;
  try {
    transfer = await botMarketplaceRequest("/internal/marketplace/transfer", {
      method: "POST",
      body: JSON.stringify({
        buyerId: String(session.discordId),
        sellerId: String((await pool.query("SELECT discord_id FROM game_users WHERE id = $1", [purchase.seller_user_id])).rows[0]?.discord_id || ""),
        amount: Number(purchase.price_bcash),
        idempotencyKey: purchase.idempotency_key
      })
    });
  } catch (error) {
    console.error("[MARKETPLACE] Bot transfer response uncertain; purchase remains pending:", error.message);
    return res.status(202).json({ pending: true, message: "Your purchase is being safely verified. Please retry in a moment." });
  }

  if (!transfer.response.ok || transfer.body.success !== true) {
    const status = transfer.response.status;
    if (status >= 500 || status === 401 || status === 503) {
      return res.status(202).json({ pending: true, message: "Your purchase is being safely verified. Please retry in a moment." });
    }
    await pool.query(
      "UPDATE market_purchases SET status = 'failed', failure_reason = $2, updated_at = now() WHERE idempotency_key = $1 AND status = 'pending'",
      [purchase.idempotency_key, String(transfer.body.error || "Wallet transfer was declined").slice(0, 300)]
    );
    return res.status(status >= 400 && status < 500 ? status : 409).json({
      error: transfer.body.error || "Barracks wallet transfer was declined.",
      wallet: transfer.body.wallet
    });
  }

  const finalize = await pool.connect();
  try {
    await finalize.query("BEGIN");
    const current = await finalize.query(
      "SELECT * FROM market_purchases WHERE idempotency_key = $1 FOR UPDATE",
      [purchase.idempotency_key]
    );
    if (!current.rowCount) throw new Error("Purchase reservation disappeared.");
    if (current.rows[0].status !== "completed") {
      const row = current.rows[0];
      await finalize.query(
        "UPDATE market_listings SET status = 'listed', owner_user_id = $2, price_bcash = $3, updated_at = now() WHERE id = $1 AND status = 'listed'",
        [row.listing_id, row.buyer_user_id, row.price_bcash]
      );
      await ensureMarketNotifications();
      const notificationDetails = await finalize.query(
        `SELECT character.display_name AS character_name, character.profile_slug AS character_slug,
                buyer.display_name AS buyer_name, seller.display_name AS seller_name
         FROM market_listings listing
         JOIN game_users character ON character.id = listing.user_id
         JOIN game_users buyer ON buyer.id = $2
         JOIN game_users seller ON seller.id = $3
         WHERE listing.id = $1`,
        [row.listing_id, row.buyer_user_id, row.seller_user_id]
      );
      if (notificationDetails.rowCount) {
        const detail = notificationDetails.rows[0];
        const amountText = "₱ " + new Intl.NumberFormat("en-PH").format(Number(row.price_bcash));
        await finalize.query(
          `INSERT INTO market_notifications (user_id, actor_user_id, type, title, message, link)
           VALUES
             ($1, $2, 'purchase', 'Purchase complete', $3, $5),
             ($2, $1, 'sale', 'You received bCash', $4, $5)`,
          [
            row.buyer_user_id, row.seller_user_id,
            "You now own " + detail.character_name + ". You bought them from " + detail.seller_name + " for " + amountText + ".",
            detail.buyer_name + " bought " + detail.character_name + " from you for " + amountText + ". The payment was added to your bCash wallet.",
            "/" + detail.character_slug
          ]
        );
      }
      await finalize.query(
        `INSERT INTO ownership_history (listing_id, seller_user_id, buyer_user_id, price_bcash)
         VALUES ($1, $2, $3, $4)`,
        [row.listing_id, row.seller_user_id, row.buyer_user_id, row.price_bcash]
      );
      await finalize.query(
        `INSERT INTO bcash_ledger (user_id, amount, transaction_type, reference_id, idempotency_key, metadata)
         VALUES
           ($1, $2, 'marketplace_purchase', $3, $4, $6::jsonb),
           ($5, $7, 'marketplace_sale', $3, $8, $9::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          row.buyer_user_id, -Number(row.price_bcash), String(row.listing_id),
          row.idempotency_key + ":buyer", row.seller_user_id,
          JSON.stringify({ listingId: row.listing_id, sellerUserId: row.seller_user_id }),
          Number(row.price_bcash) - Number(transfer.body.platformFee || 0), row.idempotency_key + ":seller",
          JSON.stringify({ listingId: row.listing_id, buyerUserId: row.buyer_user_id, platformFee: Number(transfer.body.platformFee || 0) })
        ]
      );
      await finalize.query(
        "UPDATE game_users SET bcash_cached = $2, updated_at = now() WHERE discord_id = $1",
        [String(session.discordId), Number(transfer.body.buyerWallet)]
      );
      const sellerDiscord = await finalize.query(
        "SELECT discord_id FROM game_users WHERE id = $1",
        [row.seller_user_id]
      );
      if (sellerDiscord.rowCount) {
        await finalize.query(
          "UPDATE game_users SET bcash_cached = $2, updated_at = now() WHERE id = $1",
          [row.seller_user_id, Number(transfer.body.sellerWallet)]
        );
      }
      await finalize.query(
        "UPDATE market_purchases SET status = 'completed', platform_fee_bcash = $2, failure_reason = NULL, updated_at = now() WHERE idempotency_key = $1",
        [row.idempotency_key, Number(transfer.body.platformFee || 0)]
      );
      await finalize.query(
        "INSERT INTO market_treasury_ledger (amount, transaction_type, reference_id, idempotency_key, metadata) SELECT $1::bigint, 'marketplace_fee', $2, $3, $4::jsonb WHERE $1::bigint > 0 ON CONFLICT (idempotency_key) DO NOTHING",
        [Number(transfer.body.platformFee || 0), String(row.listing_id), row.idempotency_key + ":fee", JSON.stringify({ buyerUserId: row.buyer_user_id, sellerUserId: row.seller_user_id })]
      );
    }
    await finalize.query("COMMIT");
    try {
      const announcement = await pool.query(
        `SELECT buyer.display_name AS buyer_name, buyer.discord_id AS buyer_discord_id,
                character.display_name AS character_name, character.discord_id AS character_discord_id,
                character.profile_slug AS profile_slug
         FROM market_purchases p
         JOIN market_listings listing ON listing.id = p.listing_id
         JOIN game_users character ON character.id = listing.user_id
         JOIN game_users buyer ON buyer.id = p.buyer_user_id
         WHERE p.idempotency_key = $1 AND p.status = 'completed'`,
        [purchase.idempotency_key]
      );
      if (announcement.rowCount) {
        const detail = announcement.rows[0];
        const sent = await botMarketplaceRequest("/internal/marketplace/announce-purchase", {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: purchase.idempotency_key,
            buyerName: detail.buyer_name,
            buyerId: detail.buyer_discord_id,
            characterName: detail.character_name,
            characterId: detail.character_discord_id,
            profileSlug: detail.profile_slug,
            priceBcash: Number(purchase.price_bcash)
          })
        });
        if (!sent.response.ok || sent.body.success !== true) {
          console.error("[MARKETPLACE] Purchase completed, but Discord announcement failed:", sent.body.error || sent.response.status);
        }
      }
    } catch (announcementError) {
      console.error("[MARKETPLACE] Purchase completed, but Discord announcement could not be sent:", announcementError.message);
    }
    return res.json({
      ok: true,
      purchased: true,
      priceBcash: Number(purchase.price_bcash),
      buyerWallet: Number(transfer.body.buyerWallet)
    });
  } catch (error) {
    await finalize.query("ROLLBACK").catch(() => {});
    console.error("[MARKETPLACE] Wallet moved but marketplace finalization is pending retry:", error.message);
    return res.status(202).json({ pending: true, message: "Payment is recorded securely. Ownership is finishing; please retry shortly." });
  } finally {
    finalize.release();
  }
});

app.get("/api/activity", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const q = await pool.query(
      `SELECT p.id, p.status, p.price_bcash, p.platform_fee_bcash, p.created_at,
              character.display_name AS character_name,
              CASE WHEN p.buyer_user_id = $1 THEN 'purchase' ELSE 'sale' END AS direction
       FROM market_purchases p
       JOIN market_listings l ON l.id = p.listing_id
       JOIN game_users character ON character.id = l.user_id
       WHERE p.buyer_user_id = $1 OR p.seller_user_id = $1
       ORDER BY p.created_at DESC LIMIT 50`,
      [session.sub]
    );
    res.json({ activity: q.rows.map(row => ({
      id: String(row.id),
      status: row.status,
      amount: Number(row.price_bcash),
      fee: Number(row.platform_fee_bcash || 0),
      characterName: row.character_name,
      direction: row.direction,
      createdAt: row.created_at
    }))});
  } catch (error) {
    console.error("[MARKETPLACE] Activity lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your activity." });
  }
});


app.get("/api/rankings", async (_req, res) => {
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    const [valuable, highestSale, mostPopular, topOwners] = await Promise.all([
      pool.query(`
        WITH latest AS (
          SELECT DISTINCT ON (user_id) user_id, price_bcash
          FROM market_listings WHERE status = 'listed'
          ORDER BY user_id, created_at DESC, id DESC
        )
        SELECT u.display_name, u.avatar_url, latest.price_bcash AS value
        FROM latest JOIN game_users u ON u.id = latest.user_id
        ORDER BY latest.price_bcash DESC, u.display_name ASC LIMIT 10
      `),
      pool.query(`
        SELECT u.display_name, u.avatar_url, MAX(h.price_bcash) AS value, COUNT(*) AS trades
        FROM ownership_history h
        JOIN market_listings l ON l.id = h.listing_id
        JOIN game_users u ON u.id = l.user_id
        GROUP BY u.id, u.display_name, u.avatar_url
        ORDER BY MAX(h.price_bcash) DESC, COUNT(*) DESC, u.display_name ASC LIMIT 10
      `),
      pool.query(`
        SELECT u.display_name, u.avatar_url,
               (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS value
        FROM game_users u
        ORDER BY value DESC, u.display_name ASC LIMIT 10
      `),
      pool.query(`
        WITH latest AS (
          SELECT DISTINCT ON (user_id) user_id, owner_user_id, price_bcash
          FROM market_listings WHERE status = 'listed'
          ORDER BY user_id, created_at DESC, id DESC
        )
        SELECT owner.display_name, owner.avatar_url,
               SUM(latest.price_bcash) AS value, COUNT(*) AS friends
        FROM latest
        JOIN game_users owner ON owner.id = latest.owner_user_id
        WHERE latest.user_id <> latest.owner_user_id
        GROUP BY owner.id, owner.display_name, owner.avatar_url
        ORDER BY SUM(latest.price_bcash) DESC, COUNT(*) DESC, owner.display_name ASC LIMIT 10
      `)
    ]);
    const rows = result => result.rows.map(row => ({
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      value: Number(row.value || 0),
      trades: row.trades === undefined ? undefined : Number(row.trades),
      friends: row.friends === undefined ? undefined : Number(row.friends)
    }));
    res.json({
      rankings: {
        mostValuable: rows(valuable),
        highestSale: rows(highestSale),
        mostPopular: rows(mostPopular),
        topOwners: rows(topOwners)
      }
    });
  } catch (error) {
    console.error("[MARKETPLACE] Rankings lookup failed:", error.message);
    res.status(500).json({ error: "Could not load member rankings." });
  }
});

app.get("/api/marketplace", async (req, res) => {
  try {
    await syncBarracksMemberProfiles();
  } catch (error) {
    console.error("[MARKETPLACE] Barracks member sync unavailable:", error.message);
  }
  if (!pool) return res.status(503).json({ error: "Database is not configured yet." });
  try {
    await ensureMarketProfiles();
    await ensureProfileHearts();
    const session = readSession(req);
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const limit = 20;
    const search = String(req.query.search || "").trim().slice(0, 100);
    const sort = ["popular", "new"].includes(String(req.query.sort)) ? String(req.query.sort) : "all";
    const discordId = session?.discordId ? String(session.discordId) : null;
    const filterSql = `l.status = 'listed'
      AND ($1::text IS NULL OR u.discord_id <> $1)
      AND ($1::text IS NULL OR owner.discord_id <> $1)
      AND ($2::text = '' OR u.display_name ILIKE '%' || $2 || '%')`;
    const count = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM market_listings l
       JOIN game_users u ON u.id = l.user_id
       JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE ${filterSql}`,
      [discordId, search]
    );
    const totalCount = Number(count.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const currentPage = Math.min(page, totalPages);
    const orderBy = sort === "popular"
      ? "popularity DESC, l.created_at DESC"
      : sort === "new"
        ? "l.created_at DESC"
        : "l.created_at DESC, l.id DESC";
    const q = await pool.query(
      `SELECT l.id, l.user_id AS character_user_id, l.owner_user_id, l.display_name, l.avatar_url, l.price_bcash,
              (SELECT COUNT(*)::int FROM profile_hearts h WHERE h.profile_user_id = u.id) AS popularity,
              l.created_at, u.profile_slug,
              owner.display_name AS owner_name, owner.discord_id AS owner_discord_id,
              EXISTS (SELECT 1 FROM market_purchases p WHERE p.listing_id = l.id AND p.status = 'pending') AS purchase_pending
       FROM market_listings l
       JOIN game_users u ON u.id = l.user_id
       JOIN game_users owner ON owner.id = l.owner_user_id
       WHERE ${filterSql}
       ORDER BY ${orderBy}
       LIMIT $3 OFFSET $4`,
      [discordId, search, limit, (currentPage - 1) * limit]
    );
    res.json({
      listings: q.rows.map(({ owner_user_id, owner_discord_id, character_user_id, ...listing }) => ({
        ...listing,
        isMine: Boolean(session && String(session.discordId) === String(owner_discord_id)),
        purchasePending: Boolean(listing.purchase_pending),
        characterId: String(character_user_id)
      })),
      pagination: { page: currentPage, limit, totalCount, totalPages, hasPrevious: currentPage > 1, hasNext: currentPage < totalPages }
    });
  } catch (error) {
    console.error("[MARKETPLACE] Could not load marketplace:", error.message);
    res.status(500).json({ error: "Could not load marketplace." });
  }
});

app.get("/friends-market", (_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.use((_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.listen(PORT, "0.0.0.0", () => {
  console.log("Friends Market listening on " + PORT);
  if (pool) {
    applyInactivityDepreciation().catch(error => console.error("[MARKETPLACE] Initial depreciation check failed:", error.message));
    const timer = setInterval(() => {
      applyInactivityDepreciation().catch(error => console.error("[MARKETPLACE] Depreciation check failed:", error.message));
    }, 6 * 60 * 60 * 1000);
    timer.unref?.();
  }
});
