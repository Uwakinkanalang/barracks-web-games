
export function registerSocialRoutes(app, context) {
  const { pool, requireSession, sameOrigin, ensureMarketNotifications } = context;
  let schemaPromise = null;

  async function ensureSchema() {
    if (!pool) throw new Error("Database is not configured.");
    if (!schemaPromise) {
      schemaPromise = (async () => {
        await pool.query("CREATE TABLE IF NOT EXISTS social_friendships (id bigserial PRIMARY KEY, requester_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, addressee_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted')), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), CHECK (requester_user_id <> addressee_user_id))");
        await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS social_friendships_pair_uidx ON social_friendships (LEAST(requester_user_id, addressee_user_id), GREATEST(requester_user_id, addressee_user_id))");
        await pool.query("CREATE INDEX IF NOT EXISTS social_friendships_addressee_idx ON social_friendships (addressee_user_id, status, created_at DESC)");
        await pool.query("CREATE INDEX IF NOT EXISTS social_friendships_requester_idx ON social_friendships (requester_user_id, status, created_at DESC)");
        await pool.query("CREATE TABLE IF NOT EXISTS social_posts (id bigserial PRIMARY KEY, user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000), visibility text NOT NULL DEFAULT 'friends' CHECK (visibility IN ('public','friends')), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz)");
        await pool.query("CREATE INDEX IF NOT EXISTS social_posts_user_created_idx ON social_posts (user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL");
        await pool.query("CREATE INDEX IF NOT EXISTS social_posts_feed_idx ON social_posts (created_at DESC, id DESC) WHERE deleted_at IS NULL");
        await pool.query("CREATE TABLE IF NOT EXISTS social_post_reactions (post_id bigint NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, reaction text NOT NULL DEFAULT 'like' CHECK (reaction IN ('like')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (post_id, user_id))");
        await pool.query("CREATE TABLE IF NOT EXISTS social_post_comments (id bigserial PRIMARY KEY, post_id bigint NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500), created_at timestamptz NOT NULL DEFAULT now())");
        await pool.query("CREATE INDEX IF NOT EXISTS social_post_comments_post_idx ON social_post_comments (post_id, created_at ASC, id ASC)");
      })().catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  async function notify(userId, actorUserId, type, title, message, link) {
    await ensureMarketNotifications();
    await pool.query(
      "INSERT INTO market_notifications (user_id,actor_user_id,type,title,message,link) VALUES ($1,$2,$3,$4,$5,$6)",
      [userId, actorUserId, type, title, message, link]
    );
  }

  async function visiblePost(postId, userId) {
    return pool.query(
      "SELECT p.id,p.user_id FROM social_posts p WHERE p.id=$1 AND p.deleted_at IS NULL AND " +
      "(p.user_id=$2 OR p.visibility='public' OR (p.visibility='friends' AND EXISTS (" +
      "SELECT 1 FROM social_friendships f WHERE f.status='accepted' AND " +
      "LEAST(f.requester_user_id,f.addressee_user_id)=LEAST(p.user_id,$2::bigint) AND " +
      "GREATEST(f.requester_user_id,f.addressee_user_id)=GREATEST(p.user_id,$2::bigint))))",
      [postId, userId]
    );
  }

  app.get("/api/social/friends", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    try {
      await ensureSchema();
      const q = await pool.query(
        "SELECT f.id,f.requester_user_id,f.addressee_user_id,f.status,f.created_at," +
        "r.display_name AS requester_name,r.avatar_url AS requester_avatar,r.profile_slug AS requester_slug," +
        "a.display_name AS addressee_name,a.avatar_url AS addressee_avatar,a.profile_slug AS addressee_slug " +
        "FROM social_friendships f JOIN game_users r ON r.id=f.requester_user_id " +
        "JOIN game_users a ON a.id=f.addressee_user_id " +
        "WHERE f.status='accepted' OR f.requester_user_id=$1 OR f.addressee_user_id=$1 " +
        "ORDER BY f.created_at DESC LIMIT 200",
        [session.sub]
      );
      const friends = [], incomingRequests = [], outgoingRequests = [];
      for (const row of q.rows) {
        const requesterIsOther = String(row.requester_user_id) !== String(session.sub);
        const person = requesterIsOther
          ? { id: String(row.requester_user_id), displayName: row.requester_name, avatarUrl: row.requester_avatar, profileSlug: row.requester_slug }
          : { id: String(row.addressee_user_id), displayName: row.addressee_name, avatarUrl: row.addressee_avatar, profileSlug: row.addressee_slug };
        const item = { id: String(row.id), person, createdAt: row.created_at };
        if (row.status === "accepted") friends.push(item);
        else if (String(row.addressee_user_id) === String(session.sub)) incomingRequests.push(item);
        else outgoingRequests.push(item);
      }
      res.set("Cache-Control", "no-store");
      res.json({ friends, incomingRequests, outgoingRequests });
    } catch (error) {
      console.error("[SOCIAL] Friends lookup failed:", error.message);
      res.status(500).json({ error: "Could not load your friends." });
    }
  });

  app.get("/api/social/people", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const search = String(req.query.q || "").trim().slice(0, 80);
    if (search.length < 2) return res.json({ people: [] });
    try {
      await ensureSchema();
      const q = await pool.query(
        "SELECT u.id,u.display_name,u.avatar_url,u.profile_slug,f.id AS relation_id,f.status AS relation_status," +
        "CASE WHEN f.requester_user_id=$1 THEN 'sent' WHEN f.addressee_user_id=$1 THEN 'received' ELSE 'none' END AS relation_direction " +
        "FROM game_users u LEFT JOIN social_friendships f ON " +
        "LEAST(f.requester_user_id,f.addressee_user_id)=LEAST(u.id,$1::bigint) AND " +
        "GREATEST(f.requester_user_id,f.addressee_user_id)=GREATEST(u.id,$1::bigint) " +
        "WHERE u.id<>$1 AND (u.display_name ILIKE '%' || $2 || '%' OR COALESCE(u.discord_username,'') ILIKE '%' || $2 || '%') " +
        "ORDER BY u.display_name ASC LIMIT 30",
        [session.sub, search]
      );
      res.json({ people: q.rows.map(row => ({
        id: String(row.id), displayName: row.display_name, avatarUrl: row.avatar_url, profileSlug: row.profile_slug,
        relationId: row.relation_id ? String(row.relation_id) : null,
        relation: row.relation_status === "accepted" ? "friends" :
          row.relation_status === "pending" ? row.relation_direction : "none"
      }))});
    } catch (error) {
      console.error("[SOCIAL] People search failed:", error.message);
      res.status(500).json({ error: "Could not search members." });
    }
  });

  app.post("/api/social/friends/request", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    const targetId = String(req.body?.userId || "");
    if (!/^[1-9]\d{0,17}$/.test(targetId) || targetId === String(session.sub)) {
      return res.status(400).json({ error: "Choose a valid member to add." });
    }
    try {
      await ensureSchema();
      const target = await pool.query("SELECT id FROM game_users WHERE id=$1", [targetId]);
      if (!target.rowCount) return res.status(404).json({ error: "Member not found." });
      const existing = await pool.query(
        "SELECT id,requester_user_id,addressee_user_id,status FROM social_friendships WHERE " +
        "LEAST(requester_user_id,addressee_user_id)=LEAST($1::bigint,$2::bigint) AND " +
        "GREATEST(requester_user_id,addressee_user_id)=GREATEST($1::bigint,$2::bigint) LIMIT 1",
        [session.sub, targetId]
      );
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (row.status === "accepted") return res.status(409).json({ error: "You are already friends." });
        if (String(row.requester_user_id) === String(session.sub)) return res.status(409).json({ error: "Your friend request is already pending." });
        return res.status(409).json({ error: "This member already sent you a request. Accept it from your requests." });
      }
      const inserted = await pool.query(
        "INSERT INTO social_friendships (requester_user_id,addressee_user_id) VALUES ($1,$2) RETURNING id",
        [session.sub, targetId]
      );
      await notify(targetId, session.sub, "friend_request", "New friend request", "sent you a friend request.", "/friends");
      res.status(201).json({ ok: true, requestId: String(inserted.rows[0].id) });
    } catch (error) {
      if (error.code === "23505") return res.status(409).json({ error: "A friend request already exists." });
      console.error("[SOCIAL] Friend request failed:", error.message);
      res.status(500).json({ error: "Could not send the friend request." });
    }
  });

  app.post("/api/social/friends/:id/accept", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    try {
      await ensureSchema();
      const accepted = await pool.query(
        "UPDATE social_friendships SET status='accepted',updated_at=now() WHERE id=$1 AND addressee_user_id=$2 AND status='pending' RETURNING requester_user_id",
        [req.params.id, session.sub]
      );
      if (!accepted.rowCount) return res.status(404).json({ error: "Friend request not found." });
      await notify(accepted.rows[0].requester_user_id, session.sub, "friend_accepted", "Friend request accepted", "accepted your friend request.", "/friends");
      res.json({ ok: true });
    } catch (error) {
      console.error("[SOCIAL] Friend acceptance failed:", error.message);
      res.status(500).json({ error: "Could not accept this request." });
    }
  });

  app.delete("/api/social/friends/:id", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    try {
      await ensureSchema();
      const removed = await pool.query(
        "DELETE FROM social_friendships WHERE id=$1 AND (requester_user_id=$2 OR addressee_user_id=$2) RETURNING id",
        [req.params.id, session.sub]
      );
      if (!removed.rowCount) return res.status(404).json({ error: "Friend connection or request not found." });
      res.json({ ok: true });
    } catch (error) {
      console.error("[SOCIAL] Friend removal failed:", error.message);
      res.status(500).json({ error: "Could not remove this friend connection." });
    }
  });

  app.get("/api/social/feed", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
    const offset = Math.min(10000, Math.max(0, Number.parseInt(req.query.offset, 10) || 0));
    try {
      await ensureSchema();
      const q = await pool.query(
        "SELECT p.id,p.content,p.visibility,p.created_at,u.id AS user_id,u.display_name,u.avatar_url,u.profile_slug," +
        "(SELECT COUNT(*)::int FROM social_post_reactions r WHERE r.post_id=p.id) AS reaction_count," +
        "(SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id) AS comment_count," +
        "EXISTS(SELECT 1 FROM social_post_reactions mine WHERE mine.post_id=p.id AND mine.user_id=$1) AS reacted_by_me " +
        "FROM social_posts p JOIN game_users u ON u.id=p.user_id " +
        "WHERE p.deleted_at IS NULL AND (p.user_id=$1 OR p.visibility='public' OR (p.visibility='friends' AND EXISTS (" +
        "SELECT 1 FROM social_friendships f WHERE f.status='accepted' AND " +
        "LEAST(f.requester_user_id,f.addressee_user_id)=LEAST(p.user_id,$1::bigint) AND " +
        "GREATEST(f.requester_user_id,f.addressee_user_id)=GREATEST(p.user_id,$1::bigint)))) " +
        "ORDER BY p.created_at DESC,p.id DESC LIMIT $2 OFFSET $3",
        [session.sub, limit, offset]
      );
      res.set("Cache-Control", "no-store");
      res.json({ posts: q.rows.map(row => ({
        id: String(row.id), content: row.content, visibility: row.visibility, createdAt: row.created_at,
        user: { id: String(row.user_id), displayName: row.display_name, avatarUrl: row.avatar_url, profileSlug: row.profile_slug },
        reactionCount: Number(row.reaction_count || 0), commentCount: Number(row.comment_count || 0),
        reactedByMe: Boolean(row.reacted_by_me), canDelete: String(row.user_id) === String(session.sub)
      }))});
    } catch (error) {
      console.error("[SOCIAL] Feed lookup failed:", error.message);
      res.status(500).json({ error: "Could not load the news feed." });
    }
  });

  app.post("/api/social/posts", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const visibility = req.body?.visibility === "public" ? "public" : "friends";
    if (!content || content.length > 2000) return res.status(400).json({ error: "Posts must contain 1 to 2,000 characters." });
    try {
      await ensureSchema();
      const inserted = await pool.query(
        "INSERT INTO social_posts (user_id,content,visibility) VALUES ($1,$2,$3) RETURNING id,content,visibility,created_at",
        [session.sub, content, visibility]
      );
      res.status(201).json({ ok: true, post: { id: String(inserted.rows[0].id), content: inserted.rows[0].content, visibility: inserted.rows[0].visibility, createdAt: inserted.rows[0].created_at } });
    } catch (error) {
      console.error("[SOCIAL] Post creation failed:", error.message);
      res.status(500).json({ error: "Could not publish your post." });
    }
  });

  app.delete("/api/social/posts/:id", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    try {
      await ensureSchema();
      const deleted = await pool.query(
        "UPDATE social_posts SET deleted_at=now(),updated_at=now() WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id",
        [req.params.id, session.sub]
      );
      if (!deleted.rowCount) return res.status(404).json({ error: "Post not found or you cannot delete it." });
      res.json({ ok: true });
    } catch (error) {
      console.error("[SOCIAL] Post deletion failed:", error.message);
      res.status(500).json({ error: "Could not delete this post." });
    }
  });

  app.post("/api/social/posts/:id/reaction", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    try {
      await ensureSchema();
      const post = await visiblePost(req.params.id, session.sub);
      if (!post.rowCount) return res.status(404).json({ error: "Post not found." });
      const removed = await pool.query(
        "DELETE FROM social_post_reactions WHERE post_id=$1 AND user_id=$2 RETURNING post_id",
        [req.params.id, session.sub]
      );
      const reacted = removed.rowCount === 0;
      if (reacted) {
        await pool.query("INSERT INTO social_post_reactions (post_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [req.params.id, session.sub]);
        if (String(post.rows[0].user_id) !== String(session.sub)) {
          await notify(post.rows[0].user_id, session.sub, "post_like", "Someone liked your post", "reacted to your post.", "/home");
        }
      }
      const count = await pool.query("SELECT COUNT(*)::int AS total FROM social_post_reactions WHERE post_id=$1", [req.params.id]);
      res.json({ ok: true, reacted, reactionCount: Number(count.rows[0].total || 0) });
    } catch (error) {
      console.error("[SOCIAL] Reaction update failed:", error.message);
      res.status(500).json({ error: "Could not update your reaction." });
    }
  });

  app.get("/api/social/posts/:id/comments", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    try {
      await ensureSchema();
      const post = await visiblePost(req.params.id, session.sub);
      if (!post.rowCount) return res.status(404).json({ error: "Post not found." });
      const q = await pool.query(
        "SELECT c.id,c.message,c.created_at,u.display_name,u.avatar_url,u.profile_slug " +
        "FROM social_post_comments c JOIN game_users u ON u.id=c.user_id " +
        "WHERE c.post_id=$1 ORDER BY c.created_at ASC,c.id ASC LIMIT 100",
        [req.params.id]
      );
      res.json({ comments: q.rows.map(row => ({
        id: String(row.id), message: row.message, createdAt: row.created_at,
        user: { displayName: row.display_name, avatarUrl: row.avatar_url, profileSlug: row.profile_slug }
      }))});
    } catch (error) {
      console.error("[SOCIAL] Comment lookup failed:", error.message);
      res.status(500).json({ error: "Could not load post comments." });
    }
  });

  app.post("/api/social/posts/:id/comments", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || message.length > 500) return res.status(400).json({ error: "Comments must contain 1 to 500 characters." });
    try {
      await ensureSchema();
      const post = await visiblePost(req.params.id, session.sub);
      if (!post.rowCount) return res.status(404).json({ error: "Post not found or not visible to you." });
      const inserted = await pool.query(
        "INSERT INTO social_post_comments (post_id,user_id,message) VALUES ($1,$2,$3) RETURNING id,message,created_at",
        [req.params.id, session.sub, message]
      );
      if (String(post.rows[0].user_id) !== String(session.sub)) {
        await notify(post.rows[0].user_id, session.sub, "post_comment", "New comment on your post", "commented on your post.", "/home");
      }
      res.status(201).json({ ok: true, comment: { id: String(inserted.rows[0].id), message: inserted.rows[0].message, createdAt: inserted.rows[0].created_at } });
    } catch (error) {
      console.error("[SOCIAL] Comment creation failed:", error.message);
      res.status(500).json({ error: "Could not add your comment." });
    }
  });
}
