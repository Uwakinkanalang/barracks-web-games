
(() => {
  const $ = id => document.getElementById(id);
  const make = (tag, className, value) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = value;
    return el;
  };
  const timeLabel = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };
  const avatar = (url, name) => {
    const el = make("div", "social-avatar");
    if (url) {
      const img = make("img");
      img.src = url; img.alt = ""; img.loading = "lazy";
      el.append(img);
    } else el.textContent = String(name || "?").trim().slice(0, 1).toUpperCase();
    return el;
  };
  async function api(url, options) {
    const response = await fetch(url, { cache: "no-store", ...(options || {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || (response.status === 401 ? "Please sign in with Discord first." : "Request failed."));
    return data;
  }
  function empty(target, message) {
    if (target) target.replaceChildren(make("div", "social-empty", message));
  }
  function personCard(person, label, className, callback) {
    const item = make("div", "social-person");
    item.append(avatar(person.avatarUrl, person.displayName));
    const info = make("div", "social-person-info");
    const link = make("a", "", person.displayName || "Barracks Member");
    link.href = person.profileSlug ? "/" + encodeURIComponent(person.profileSlug) : "#";
    info.append(link, make("small", "", "Barracks member"));
    item.append(info);
    if (label) {
      const button = make("button", className || "", label);
      button.type = "button";
      button.addEventListener("click", callback);
      item.append(button);
    }
    return item;
  }

  let feedCursor = "";
  let feedLoading = false;
  const feedPageSize = 30;

  async function loadFeed(reset = true) {
    const target = $("socialFeed");
    const moreButton = $("socialLoadMore");
    if (!target || feedLoading) return;
    if (reset) {
      feedCursor = "";
      target.replaceChildren();
    }
    feedLoading = true;
    if (moreButton) { moreButton.disabled = true; moreButton.textContent = "Loading…"; }
    try {
      const params = new URLSearchParams({ limit: String(feedPageSize) });
      if (feedCursor) params.set("cursor", feedCursor);
      const data = await api("/api/social/feed?" + params.toString());
      const posts = Array.isArray(data.posts) ? data.posts : [];
      if (reset && !posts.length) {
        empty(target, "No posts yet. Share the first update with the Barracks community.");
      } else {
        posts.forEach(post => target.append(renderPost(post)));
      }
      feedCursor = data.nextCursor || "";
      if (moreButton) {
        moreButton.hidden = !data.hasMore;
        moreButton.textContent = "Load more posts";
      }
    } catch (error) {
      if (reset) empty(target, error.message);
      else window.alert(error.message);
      if (moreButton) moreButton.textContent = "Try again";
    } finally {
      feedLoading = false;
      if (moreButton) moreButton.disabled = false;
    }
  }

  $("socialLoadMore")?.addEventListener("click", () => loadFeed(false));

  function renderPost(post) {
    const card = make("article", "social-post");
    const header = make("div", "social-post-head");
    header.append(avatar(post.user.avatarUrl, post.user.displayName));
    const author = make("div", "social-author");
    const name = make("a", "", post.user.displayName);
    name.href = post.user.profileSlug ? "/" + encodeURIComponent(post.user.profileSlug) : "#";
    author.append(name, make("small", "", timeLabel(post.createdAt) + " · " + (post.visibility === "public" ? "Public" : "Friends")));
    header.append(author);
    if (post.canDelete) {
      const remove = make("button", "social-post-delete", "Delete");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        if (!window.confirm("Delete this post?")) return;
        try { await api("/api/social/posts/" + encodeURIComponent(post.id), { method: "DELETE" }); loadFeed(); }
        catch (error) { window.alert(error.message); }
      });
      header.append(remove);
    }
    card.append(header, make("p", "social-post-content", post.content));
    const meta = make("div", "social-post-meta");
    meta.append(make("span", "", post.reactionCount + " likes"), make("span", "", post.commentCount + " comments"));
    card.append(meta);
    const actions = make("div", "social-post-actions");
    const like = make("button", "social-action" + (post.reactedByMe ? " active" : ""), post.reactedByMe ? "♥ Liked" : "♡ Like");
    like.type = "button";
    like.addEventListener("click", async () => {
      like.disabled = true;
      try {
        await api("/api/social/posts/" + encodeURIComponent(post.id) + "/reaction", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        loadFeed();
      } catch (error) { window.alert(error.message); like.disabled = false; }
    });
    const toggle = make("button", "social-action", "Comments");
    toggle.type = "button";
    actions.append(like, toggle);
    card.append(actions);
    const comments = make("div", "social-comments");
    comments.hidden = true;
    const list = make("div", "social-people-list");
    const form = make("form", "social-comment-form");
    const input = make("input");
    input.type = "text"; input.maxLength = 500; input.placeholder = "Write a comment…";
    input.setAttribute("aria-label", "Write a comment");
    const send = make("button", "", "Send");
    send.type = "submit";
    form.append(input, send);
    async function loadComments() {
      try {
        const result = await api("/api/social/posts/" + encodeURIComponent(post.id) + "/comments");
        list.replaceChildren();
        if (!result.comments.length) empty(list, "No comments yet.");
        result.comments.forEach(comment => {
          const row = make("div", "social-comment");
          row.append(avatar(comment.user.avatarUrl, comment.user.displayName));
          const text = make("div", "social-comment-text");
          text.append(make("strong", "", comment.user.displayName), document.createTextNode(comment.message));
          row.append(text);
          list.append(row);
        });
      } catch (error) { empty(list, error.message); }
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const message = input.value.trim();
      if (!message) return;
      send.disabled = true;
      try {
        await api("/api/social/posts/" + encodeURIComponent(post.id) + "/comments", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message })
        });
        input.value = "";
        await loadComments();
        loadFeed();
      } catch (error) { window.alert(error.message); }
      finally { send.disabled = false; }
    });
    let commentsLoaded = false;
    toggle.addEventListener("click", async () => {
      comments.hidden = !comments.hidden;
      if (!comments.hidden && !commentsLoaded) { commentsLoaded = true; await loadComments(); }
    });
    comments.append(list, form);
    card.append(comments);
    return card;
  }

  async function loadFriends() {
    const incoming = $("socialIncomingRequests"), outgoing = $("socialOutgoingRequests"), friends = $("socialFriendsList");
    if (!incoming || !outgoing || !friends) return;
    try {
      const data = await api("/api/social/friends");
      $("socialIncomingCount").textContent = String(data.incomingRequests.length);
      $("socialFriendsCount").textContent = String(data.friends.length);
      incoming.replaceChildren(); outgoing.replaceChildren(); friends.replaceChildren();
      if (!data.incomingRequests.length) empty(incoming, "No incoming requests.");
      data.incomingRequests.forEach(item => incoming.append(personCard(item.person, "Accept", "primary", async () => {
        try { await api("/api/social/friends/" + encodeURIComponent(item.id) + "/accept", { method: "POST" }); await loadFriends(); }
        catch (error) { window.alert(error.message); }
      })));
      if (!data.outgoingRequests.length) empty(outgoing, "No sent requests.");
      data.outgoingRequests.forEach(item => outgoing.append(personCard(item.person, "Cancel", "", async () => {
        try { await api("/api/social/friends/" + encodeURIComponent(item.id), { method: "DELETE" }); await loadFriends(); }
        catch (error) { window.alert(error.message); }
      })));
      if (!data.friends.length) empty(friends, "Your accepted friends will appear here.");
      data.friends.forEach(item => friends.append(personCard(item.person, "Remove", "", async () => {
        if (!window.confirm("Remove " + item.person.displayName + " from your friends?")) return;
        try { await api("/api/social/friends/" + encodeURIComponent(item.id), { method: "DELETE" }); await loadFriends(); }
        catch (error) { window.alert(error.message); }
      })));
    } catch (error) {
      empty(incoming, error.message); empty(outgoing, "Sign in to manage friend requests."); empty(friends, "Sign in to see your friends.");
    }
  }

  async function searchPeople(term) {
    const target = $("socialPeopleResults");
    if (!target) return;
    if (term.trim().length < 2) { empty(target, "Enter at least two characters to search."); return; }
    try {
      const data = await api("/api/social/people?q=" + encodeURIComponent(term.trim()));
      target.replaceChildren();
      if (!data.people.length) { empty(target, "No matching Barracks members found."); return; }
      data.people.forEach(person => {
        let label = "Add friend", className = "primary", callback;
        if (person.relation === "friends") { label = "Friends"; className = ""; callback = () => {}; }
        else if (person.relation === "sent") {
          label = "Cancel"; className = "";
          callback = async () => { await api("/api/social/friends/" + encodeURIComponent(person.relationId), { method: "DELETE" }); searchPeople(term); loadFriends(); };
        } else if (person.relation === "received") {
          label = "Accept";
          callback = async () => { await api("/api/social/friends/" + encodeURIComponent(person.relationId) + "/accept", { method: "POST" }); searchPeople(term); loadFriends(); };
        } else callback = async () => {
          await api("/api/social/friends/request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: person.id }) });
          searchPeople(term); loadFriends();
        };
        target.append(personCard(person, label, className, async () => {
          try { await callback(); } catch (error) { window.alert(error.message); }
        }));
      });
    } catch (error) { empty(target, error.message); }
  }

  const publish = $("socialPublishButton");
  if (publish) publish.addEventListener("click", async () => {
    const input = $("socialPostText"), content = input.value.trim();
    if (!content) { window.alert("Write something before publishing."); return; }
    publish.disabled = true;
    try {
      await api("/api/social/posts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, visibility: $("socialPostVisibility").value })
      });
      input.value = "";
      await loadFeed();
    } catch (error) { window.alert(error.message); }
    finally { publish.disabled = false; }
  });

  const search = $("socialPeopleSearch");
  if (search) {
    let timer = null;
    search.addEventListener("input", () => {
      clearTimeout(timer);
      const term = search.value;
      timer = setTimeout(() => searchPeople(term), 250);
    });
  }

  let activeConversationId = "";
  let activeConversationName = "";
  let messageSearchTimer = null;

  function showConversationHeader(name, subtitle) {
    const header = $("socialConversationHeader");
    if (!header) return;
    header.replaceChildren();
    const identity = make("div");
    identity.append(make("strong", "", name || "Select a conversation"));
    identity.append(make("small", "", subtitle || "Your private messages will appear here."));
    header.append(identity);
  }

  async function loadConversations() {
    const target = $("socialConversationsList");
    if (!target) return;
    try {
      const data = await api("/api/social/conversations");
      const unreadTotal = data.conversations.reduce((total, item) => total + Number(item.unreadCount || 0), 0);
      const messagesTab = document.querySelector('[data-tab="messages"]');
      if (messagesTab) {
        let badge = messagesTab.querySelector(".social-nav-unread");
        if (unreadTotal > 0) {
          if (!badge) { badge = make("span", "social-nav-unread"); messagesTab.append(badge); }
          badge.textContent = unreadTotal > 99 ? "99+" : String(unreadTotal);
          messagesTab.setAttribute("aria-label", "Messages, " + unreadTotal + " unread");
        } else {
          badge?.remove();
          messagesTab.removeAttribute("aria-label");
        }
      }
      target.replaceChildren();
      if (!data.conversations.length) {
        empty(target, "No conversations yet. Search for an accepted friend above.");
        return;
      }
      data.conversations.forEach(item => {
        const button = make("button", "social-conversation" + (String(item.id) === activeConversationId ? " active" : ""));
        button.type = "button";
        button.append(avatar(item.otherUser?.avatarUrl || "", item.name || item.otherUser?.displayName || "Group"));
        const info = make("span", "social-conversation-info");
        info.append(make("strong", "", item.name || item.otherUser?.displayName || "Group chat"));
        const preview = item.lastMessage
          ? ((item.lastMessageFromMe ? "You: " : "") + item.lastMessage)
          : "Start a conversation";
        info.append(make("small", "", preview));
        button.append(info);
        if (item.unreadCount > 0) button.append(make("span", "social-conversation-unread", String(item.unreadCount)));
        button.addEventListener("click", () => openConversation(item.id, item.name || item.otherUser?.displayName || "Group chat", item.type));
        target.append(button);
      });
    } catch (error) {
      empty(target, error.message);
    }
  }

  async function loadConversationMessages(markRead) {
    const target = $("socialMessagesThread");
    const input = $("socialMessageInput");
    const send = $("socialMessageSend");
    if (!target || !activeConversationId) return;
    try {
      const data = await api("/api/social/conversations/" + encodeURIComponent(activeConversationId) + "/messages");
      const shouldStickToBottom = target.scrollHeight - target.scrollTop - target.clientHeight < 90;
      target.replaceChildren();
      if (!data.messages.length) {
        empty(target, "No messages yet. Say hello to your friend.");
      } else {
        data.messages.forEach(message => {
          const row = make("article", "social-message" + (message.fromMe ? " is-mine" : ""));
          if (!message.fromMe) row.append(avatar(message.sender.avatarUrl, message.sender.displayName));
          const bubble = make("div", "social-message-bubble");
          bubble.append(make("div", "", message.body));
          const messageMeta = make("div", "social-message-meta");
          messageMeta.append(make("small", "", timeLabel(message.createdAt)));
          if (message.fromMe) {
            const remove = make("button", "social-message-delete", "Delete");
            remove.type = "button";
            remove.setAttribute("aria-label", "Delete your message");
            remove.addEventListener("click", async () => {
              if (!window.confirm("Delete this message for everyone?")) return;
              remove.disabled = true;
              try {
                await api("/api/social/messages/" + encodeURIComponent(message.id), { method: "DELETE" });
                await loadConversationMessages(false);
                await loadConversations();
              } catch (error) {
                window.alert(error.message);
                remove.disabled = false;
              }
            });
            messageMeta.append(remove);
          }
          bubble.append(messageMeta);
          row.append(bubble);
          target.append(row);
        });
      }
      if (shouldStickToBottom) target.scrollTop = target.scrollHeight;
      if (input) input.disabled = false;
      if (send) send.disabled = false;
      if (markRead) {
        await api("/api/social/conversations/" + encodeURIComponent(activeConversationId) + "/read", { method: "POST" });
        await loadConversations();
      }
    } catch (error) {
      empty(target, error.message);
      if (input) input.disabled = true;
      if (send) send.disabled = true;
    }
  }

  async function openConversation(id, displayName, type) {
    activeConversationId = String(id);
    activeConversationName = displayName || "Barracks Member";
    showConversationHeader(activeConversationName, type === "group" ? "Group conversation" : "Private conversation");
    await loadConversations();
    await loadConversationMessages(true);
  }

  async function startConversation(userId, displayName) {
    try {
      const data = await api("/api/social/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId })
      });
      document.querySelector('[data-tab="messages"]')?.click();
      await openConversation(data.conversationId, displayName);
    } catch (error) {
      window.alert(error.message);
    }
  }

  async function searchMessageFriends(term) {
    const target = $("socialMessageFriendResults");
    if (!target) return;
    if (term.trim().length < 2) {
      empty(target, "Enter at least two characters to search.");
      return;
    }
    try {
      const data = await api("/api/social/people?q=" + encodeURIComponent(term.trim()));
      const friends = data.people.filter(person => person.relation === "friends");
      target.replaceChildren();
      if (!friends.length) {
        empty(target, "No accepted friends matched. Add the member on the Friends page first.");
        return;
      }
      friends.forEach(person => {
        target.append(personCard(person, "Message", "primary", () => startConversation(person.id, person.displayName)));
      });
    } catch (error) {
      empty(target, error.message);
    }
  }

  const messageFriendSearch = $("socialMessageFriendSearch");
  if (messageFriendSearch) {
    messageFriendSearch.addEventListener("input", () => {
      window.clearTimeout(messageSearchTimer);
      const term = messageFriendSearch.value;
      messageSearchTimer = window.setTimeout(() => searchMessageFriends(term), 250);
    });
  }

  const groupSearch = $("socialGroupFriendSearch");
  const groupNameInput = $("socialGroupName");
  const createGroupButton = $("socialCreateGroup");
  const groupSelected = new Map();
  async function searchGroupFriends(term) {
    const target = $("socialGroupFriendResults");
    if (!target) return;
    if (term.trim().length < 2) { empty(target, "Enter at least two characters to search."); return; }
    try {
      const data = await api("/api/social/people?q=" + encodeURIComponent(term.trim()));
      const friends = data.people.filter(person => person.relation === "friends");
      target.replaceChildren();
      if (!friends.length) { empty(target, "No accepted friends matched."); return; }
      friends.forEach(person => {
        const label = make("label", "social-group-person");
        const check = make("input");
        check.type = "checkbox";
        check.checked = groupSelected.has(String(person.id));
        check.addEventListener("change", () => {
          if (check.checked) groupSelected.set(String(person.id), person.displayName);
          else groupSelected.delete(String(person.id));
          createGroupButton.disabled = !groupNameInput.value.trim() || groupSelected.size < 2 || groupSelected.size > 20;
        });
        label.append(check, avatar(person.avatarUrl, person.displayName));
        label.append(make("span", "", person.displayName));
        target.append(label);
      });
    } catch (error) { empty(target, error.message); }
  }
  if (groupSearch) groupSearch.addEventListener("input", () => {
    window.clearTimeout(messageSearchTimer);
    const term = groupSearch.value;
    messageSearchTimer = window.setTimeout(() => searchGroupFriends(term), 250);
  });
  if (groupNameInput) groupNameInput.addEventListener("input", () => {
    if (createGroupButton) createGroupButton.disabled = !groupNameInput.value.trim() || groupSelected.size < 2 || groupSelected.size > 20;
  });
  if (createGroupButton) createGroupButton.addEventListener("click", async () => {
    createGroupButton.disabled = true;
    try {
      const data = await api("/api/social/groups", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: groupNameInput.value.trim(), memberIds: [...groupSelected.keys()] })
      });
      groupSelected.clear();
      groupNameInput.value = "";
      groupSearch.value = "";
      $("socialGroupFriendResults").replaceChildren();
      empty($("socialGroupFriendResults"), "Search and select 2–20 friends.");
      document.querySelector('[data-tab="messages"]')?.click();
      await loadConversations();
      await openConversation(data.conversationId, "Group chat", "group");
    } catch (error) {
      window.alert(error.message);
      createGroupButton.disabled = false;
    }
  });

  const messageForm = $("socialMessageForm");
  if (messageForm) messageForm.addEventListener("submit", async event => {
    event.preventDefault();
    const input = $("socialMessageInput");
    const send = $("socialMessageSend");
    const body = input.value.trim();
    if (!activeConversationId || !body) return;
    send.disabled = true;
    try {
      await api("/api/social/conversations/" + encodeURIComponent(activeConversationId) + "/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body })
      });
      input.value = "";
      await loadConversationMessages(false);
      await loadConversations();
    } catch (error) {
      window.alert(error.message);
    } finally {
      send.disabled = false;
    }
  });

  showConversationHeader("Select a conversation", "Your private messages will appear here.");
  loadConversations();
  let messageRefreshRunning = false;
  window.setInterval(async () => {
    if (document.visibilityState !== "visible" || messageRefreshRunning) return;
    messageRefreshRunning = true;
    try {
      await loadConversations();
      if (activeConversationId) await loadConversationMessages(false);
    } finally {
      messageRefreshRunning = false;
    }
  }, 15000);

  loadFeed();
  loadFriends();
})();
