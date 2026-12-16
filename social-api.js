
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
        await pool.query("CREATE TABLE IF NOT EXISTS social_conversations (id bigserial PRIMARY KEY, conversation_type text NOT NULL DEFAULT 'direct' CHECK (conversation_type IN ('direct','group')), created_by_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, participant_low_user_id bigint REFERENCES game_users(id) ON DELETE CASCADE, participant_high_user_id bigint REFERENCES game_users(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), last_message_at timestamptz, CHECK ((conversation_type='direct' AND participant_low_user_id IS NOT NULL AND participant_high_user_id IS NOT NULL AND participant_low_user_id < participant_high_user_id) OR (conversation_type='group' AND participant_low_user_id IS NULL AND participant_high_user_id IS NULL)), UNIQUE (participant_low_user_id, participant_high_user_id))");
        await pool.query("ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS group_name text");
        await pool.query("CREATE TABLE IF NOT EXISTS social_conversation_members (conversation_id bigint NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE, user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, joined_at timestamptz NOT NULL DEFAULT now(), last_read_at timestamptz, PRIMARY KEY (conversation_id, user_id))");
        await pool.query("CREATE TABLE IF NOT EXISTS social_messages (id bigserial PRIMARY KEY, conversation_id bigint NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE, sender_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE, body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000), created_at timestamptz NOT NULL DEFAULT now(), edited_at timestamptz, deleted_at timestamptz)");
        await pool.query("CREATE INDEX IF NOT EXISTS social_conversation_members_user_idx ON social_conversation_members (user_id, conversation_id)");
        await pool.query("CREATE INDEX IF NOT EXISTS social_messages_conversation_idx ON social_messages (conversation_id, created_at DESC, id DESC)");
        await pool.query("CREATE INDEX IF NOT EXISTS social_messages_sender_idx ON social_messages (sender_user_id, created_at DESC)");
      })().catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  async function notifyMany(userIds, actorUserId, type, title, message, link) {
    const recipients = [...new Set(userIds.map(value => String(value)))];
    if (!recipients.length) return;
    await ensureMarketNotifications();
    await pool.query(
      "INSERT INTO market_notifications (user_id,actor_user_id,type,title,message,link) " +
      "SELECT recipient_id, $2, $3, $4, $5, $6 FROM unnest($1::bigint[]) AS recipients(recipient_id)",
      [recipients, actorUserId, type, title, message, link]
    );
  }

  async function notify(userId, actorUserId, type, title, message, link) {
    return notifyMany([userId], actorUserId, type, title, message, link);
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
        "WHERE f.requester_user_id=$1 OR f.addressee_user_id=$1 " +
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
    const cursorToken = typeof req.query.cursor === "string" ? req.query.cursor : "";
    let cursor = null;
    if (cursorToken) {
      try {
        const decoded = JSON.parse(Buffer.from(cursorToken, "base64url").toString("utf8"));
        if (!decoded || typeof decoded.createdAt !== "string" || !Number.isFinite(Date.parse(decoded.createdAt)) ||
            !/^[1-9][0-9]{0,17}$/.test(String(decoded.id))) throw new Error("Invalid cursor");
        cursor = { createdAt: decoded.createdAt, id: String(decoded.id) };
      } catch {
        return res.status(400).json({ error: "Invalid feed cursor. Refresh the feed and try again." });
      }
    }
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
        "AND ($2::timestamptz IS NULL OR (p.created_at,p.id)<($2::timestamptz,$3::bigint)) " +
        "ORDER BY p.created_at DESC,p.id DESC LIMIT $4",
        [session.sub, cursor?.createdAt || null, cursor?.id || null, limit + 1]
      );
      const hasMore = q.rows.length > limit;
      const rows = hasMore ? q.rows.slice(0, limit) : q.rows;
      const last = rows[rows.length - 1];
      const nextCursor = hasMore && last
        ? Buffer.from(JSON.stringify({ createdAt: last.created_at.toISOString(), id: String(last.id) })).toString("base64url")
        : null;
      res.set("Cache-Control", "no-store");
      res.json({ nextCursor, hasMore, posts: rows.map(row => ({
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

  app.get("/api/social/conversations", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    try {
      await ensureSchema();
      const q = await pool.query(
        "SELECT c.id,c.conversation_type,c.group_name,other.id AS other_user_id,COALESCE(other.display_name,c.group_name,'Barracks Group') AS other_name,other.avatar_url AS other_avatar,other.profile_slug AS other_slug," +
        "last.body AS last_message,last.sender_user_id AS last_sender_user_id,last.created_at AS last_message_created_at," +
        "(SELECT COUNT(*)::int FROM social_messages unread WHERE unread.conversation_id=c.id AND unread.deleted_at IS NULL AND unread.sender_user_id<>$1 AND unread.created_at>COALESCE(mine.last_read_at,'epoch'::timestamptz)) AS unread_count " +
        "FROM social_conversations c JOIN social_conversation_members mine ON mine.conversation_id=c.id AND mine.user_id=$1 " +
        "LEFT JOIN social_conversation_members peer ON peer.conversation_id=c.id AND peer.user_id<>$1 AND c.conversation_type='direct' " +
        "LEFT JOIN game_users other ON other.id=peer.user_id " +
        "LEFT JOIN LATERAL (SELECT m.body,m.sender_user_id,m.created_at FROM social_messages m WHERE m.conversation_id=c.id AND m.deleted_at IS NULL ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last ON true " +
        "ORDER BY COALESCE(last.created_at,c.updated_at) DESC,c.id DESC LIMIT 100", [session.sub]
      );
      res.set("Cache-Control", "no-store");
      res.json({ conversations: q.rows.map(row => ({
        id: String(row.id), type: row.conversation_type,
        name: row.conversation_type === "group" ? (row.group_name || "Barracks Group") : row.other_name,
        otherUser: row.other_user_id ? { id: String(row.other_user_id), displayName: row.other_name, avatarUrl: row.other_avatar, profileSlug: row.other_slug } : null,
        lastMessage: row.last_message || "", lastMessageFromMe: String(row.last_sender_user_id || "") === String(session.sub),
        lastMessageAt: row.last_message_created_at || null, unreadCount: Number(row.unread_count || 0)
      }))});
    } catch (error) {
      console.error("[SOCIAL] Conversations lookup failed:", error.message);
      res.status(500).json({ error: "Could not load your messages." });
    }
  });

  app.post("/api/social/groups", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0,60) : "";
    const rawIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
    const memberIds = [...new Set(rawIds.map(value => String(value)))].filter(value => /^[1-9][0-9]{0,17}$/.test(value) && value !== String(session.sub));
    if (!name) return res.status(400).json({ error: "Give your group a name." });
    if (memberIds.length < 2 || memberIds.length > 20) return res.status(400).json({ error: "Choose between 2 and 20 friends." });
    try {
      await ensureSchema();
      const friends = await pool.query(
        "SELECT u.id FROM game_users u WHERE u.id=ANY($2::bigint[]) AND EXISTS (" +
        "SELECT 1 FROM social_friendships f WHERE f.status='accepted' AND " +
        "LEAST(f.requester_user_id,f.addressee_user_id)=LEAST(u.id,$1::bigint) AND " +
        "GREATEST(f.requester_user_id,f.addressee_user_id)=GREATEST(u.id,$1::bigint))",
        [session.sub, memberIds]
      );
      if (friends.rowCount !== memberIds.length) return res.status(403).json({ error: "Groups can only include your accepted friends." });
      const created = await pool.query(
        "INSERT INTO social_conversations (conversation_type,created_by_user_id,group_name) VALUES ('group',$1,$2) RETURNING id",
        [session.sub, name]
      );
      const conversationId = created.rows[0].id;
      await pool.query(
        "INSERT INTO social_conversation_members (conversation_id,user_id) SELECT $1,member_id FROM unnest($2::bigint[]) AS members(member_id) ON CONFLICT DO NOTHING",
        [conversationId, [String(session.sub), ...memberIds]]
      );
      try {
        await notifyMany(memberIds, session.sub, "group_message", "Added to a group", "added you to " + name + ".", "/messages");
      } catch (notifyError) {
        console.error("[SOCIAL] Group notifications failed:", notifyError.message);
      }
      res.status(201).json({ ok: true, conversationId: String(conversationId) });
    } catch (error) {
      console.error("[SOCIAL] Group creation failed:", error.message);
      res.status(500).json({ error: "Could not create this group." });
    }
  });

  app.post("/api/social/conversations", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    const targetId = String(req.body?.userId || "");
    if (!/^[1-9][0-9]{0,17}$/.test(targetId) || targetId === String(session.sub)) {
      return res.status(400).json({ error: "Choose a valid friend to message." });
    }
    try {
      await ensureSchema();
      const friendship = await pool.query(
        "SELECT 1 FROM social_friendships f WHERE f.status='accepted' AND " +
        "LEAST(f.requester_user_id,f.addressee_user_id)=LEAST($1::bigint,$2::bigint) AND " +
        "GREATEST(f.requester_user_id,f.addressee_user_id)=GREATEST($1::bigint,$2::bigint) LIMIT 1",
        [session.sub, targetId]
      );
      if (!friendship.rowCount) return res.status(403).json({ error: "You can only start a message with an accepted friend." });
      const created = await pool.query(
        "INSERT INTO social_conversations (created_by_user_id,participant_low_user_id,participant_high_user_id) " +
        "VALUES ($1,LEAST($1::bigint,$2::bigint),GREATEST($1::bigint,$2::bigint)) " +
        "ON CONFLICT (participant_low_user_id,participant_high_user_id) DO UPDATE SET updated_at=now() RETURNING id",
        [session.sub, targetId]
      );
      const conversationId = created.rows[0].id;
      await pool.query(
        "INSERT INTO social_conversation_members (conversation_id,user_id) " +
        "SELECT $1,member_id FROM unnest(ARRAY[$2::bigint,$3::bigint]) AS members(member_id) ON CONFLICT DO NOTHING",
        [conversationId, session.sub, targetId]
      );
      res.status(201).json({ ok: true, conversationId: String(conversationId) });
    } catch (error) {
      console.error("[SOCIAL] Conversation creation failed:", error.message);
      res.status(500).json({ error: "Could not open this conversation." });
    }
  });

  app.get("/api/social/conversations/:id/messages", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!/^[1-9][0-9]{0,17}$/.test(String(req.params.id || ""))) return res.status(400).json({ error: "Invalid conversation." });
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    try {
      await ensureSchema();
      const member = await pool.query(
        "SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",
        [req.params.id, session.sub]
      );
      if (!member.rowCount) return res.status(404).json({ error: "Conversation not found." });
      const q = await pool.query(
        "SELECT page.id,page.body,page.sender_user_id,page.created_at,u.display_name,u.avatar_url " +
        "FROM (SELECT id,body,sender_user_id,created_at FROM social_messages WHERE conversation_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT $2) page " +
        "JOIN game_users u ON u.id=page.sender_user_id ORDER BY page.created_at ASC,page.id ASC",
        [req.params.id, limit]
      );
      res.set("Cache-Control", "no-store");
      res.json({ messages: q.rows.map(row => ({
        id: String(row.id), body: row.body, senderUserId: String(row.sender_user_id),
        createdAt: row.created_at, sender: { displayName: row.display_name, avatarUrl: row.avatar_url },
        fromMe: String(row.sender_user_id) === String(session.sub)
      }))});
    } catch (error) {
      console.error("[SOCIAL] Messages lookup failed:", error.message);
      res.status(500).json({ error: "Could not load this conversation." });
    }
  });

  app.post("/api/social/conversations/:id/read", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    if (!/^[1-9][0-9]{0,17}$/.test(String(req.params.id || ""))) return res.status(400).json({ error: "Invalid conversation." });
    try {
      await ensureSchema();
      const result = await pool.query(
        "UPDATE social_conversation_members SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2 RETURNING conversation_id",
        [req.params.id, session.sub]
      );
      if (!result.rowCount) return res.status(404).json({ error: "Conversation not found." });
      res.json({ ok: true });
    } catch (error) {
      console.error("[SOCIAL] Read receipt update failed:", error.message);
      res.status(500).json({ error: "Could not update the read receipt." });
    }
  });

  app.delete("/api/social/messages/:id", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    if (!/^[1-9][0-9]{0,17}$/.test(String(req.params.id || ""))) return res.status(400).json({ error: "Invalid message." });
    try {
      await ensureSchema();
      const removed = await pool.query(
        "UPDATE social_messages m SET deleted_at=now() " +
        "WHERE m.id=$1 AND m.sender_user_id=$2 AND m.deleted_at IS NULL " +
        "AND EXISTS (SELECT 1 FROM social_conversation_members cm WHERE cm.conversation_id=m.conversation_id AND cm.user_id=$2) " +
        "RETURNING m.conversation_id",
        [req.params.id, session.sub]
      );
      if (!removed.rowCount) return res.status(404).json({ error: "Message not found or you cannot delete it." });
      res.json({ ok: true, conversationId: String(removed.rows[0].conversation_id) });
    } catch (error) {
      console.error("[SOCIAL] Message deletion failed:", error.message);
      res.status(500).json({ error: "Could not delete this message." });
    }
  });

  app.post("/api/social/conversations/:id/messages", async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    if (!sameOrigin(req)) return res.status(403).json({ error: "Request origin could not be verified." });
    if (!/^[1-9][0-9]{0,17}$/.test(String(req.params.id || ""))) return res.status(400).json({ error: "Invalid conversation." });
    const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
    if (!body || body.length > 2000) return res.status(400).json({ error: "Messages must contain 1 to 2,000 characters." });
    try {
      await ensureSchema();
      const conversation = await pool.query(
        "SELECT c.id,c.conversation_type,peer.user_id AS other_user_id FROM social_conversations c " +
        "JOIN social_conversation_members mine ON mine.conversation_id=c.id AND mine.user_id=$2 " +
        "LEFT JOIN social_conversation_members peer ON peer.conversation_id=c.id AND peer.user_id<>$2 AND c.conversation_type='direct' " +
        "WHERE c.id=$1 LIMIT 1",
        [req.params.id, session.sub]
      );
      if (!conversation.rowCount) return res.status(404).json({ error: "Conversation not found." });
      if (conversation.rows[0].conversation_type === "direct") {
        const friendship = await pool.query(
          "SELECT 1 FROM social_friendships f WHERE f.status='accepted' AND " +
          "LEAST(f.requester_user_id,f.addressee_user_id)=LEAST($1::bigint,$2::bigint) AND " +
          "GREATEST(f.requester_user_id,f.addressee_user_id)=GREATEST($1::bigint,$2::bigint) LIMIT 1",
          [session.sub, conversation.rows[0].other_user_id]
        );
        if (!friendship.rowCount) return res.status(403).json({ error: "You must be friends to send messages." });
      }
      const inserted = await pool.query(
        "INSERT INTO social_messages (conversation_id,sender_user_id,body) VALUES ($1,$2,$3) RETURNING id,body,created_at",
        [req.params.id, session.sub, body]
      );
      await pool.query("UPDATE social_conversations SET updated_at=now(),last_message_at=now() WHERE id=$1", [req.params.id]);
      await pool.query("UPDATE social_conversation_members SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2", [req.params.id, session.sub]);
      const recipients = await pool.query("SELECT user_id FROM social_conversation_members WHERE conversation_id=$1 AND user_id<>$2", [req.params.id, session.sub]);
      const isGroup = conversation.rows[0].conversation_type === "group";
      try {
        await notifyMany(
          recipients.rows.map(row => row.user_id), session.sub,
          isGroup ? "group_message" : "direct_message",
          isGroup ? "New group message" : "New message",
          isGroup ? "sent a message in your group." : "sent you a message.",
          "/messages"
        );
      } catch (notifyError) {
        console.error("[SOCIAL] Message notifications failed:", notifyError.message);
      }
      res.status(201).json({ ok: true, message: {
        id: String(inserted.rows[0].id), body: inserted.rows[0].body,
        createdAt: inserted.rows[0].created_at, senderUserId: String(session.sub), fromMe: true
      }});
    } catch (error) {
      console.error("[SOCIAL] Message send failed:", error.message);
      res.status(500).json({ error: "Could not send this message." });
    }
  });

}
