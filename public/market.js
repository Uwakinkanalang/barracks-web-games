(() => {
  const cards = document.getElementById("marketCards");
  const panel = document.getElementById("profilePanel");
  let currentListings = [];
  let activeFilter = "all";
  let searchTerm = "";
  const money = value => new Intl.NumberFormat("en-PH").format(Number(value || 0));
  const walletDisplay = document.getElementById("walletDisplay");
  const walletAmount = document.getElementById("walletAmount");
  const walletPrefix = document.getElementById("walletPrefix");
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const empty = (parent, message) => parent.replaceChildren(node("div", "empty", message));

  function applyProfilePageBackground(url) {
    if (url) {
      document.body.style.backgroundImage = "linear-gradient(rgba(8,14,9,.78),rgba(8,14,9,.84)),url(" + JSON.stringify(url) + ")";
      document.body.style.backgroundSize = "cover";
      document.body.style.backgroundPosition = "center";
      document.body.style.backgroundAttachment = "fixed";
      document.body.style.backgroundRepeat = "no-repeat";
    } else {
      document.body.style.backgroundImage = "";
      document.body.style.backgroundSize = "";
      document.body.style.backgroundPosition = "";
      document.body.style.backgroundAttachment = "";
      document.body.style.backgroundRepeat = "";
    }
  }
  let ownProfileBackgroundUrl = "";

  function avatarFor(url, name) {
    const portrait = node("div", "portrait");
    if (url) {
      const img = node("img");
      img.src = url; img.alt = ""; img.width = 66; img.height = 66;
      img.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:18px";
      portrait.append(img);
    } else portrait.textContent = String(name || "?").slice(0, 1).toUpperCase();
    return portrait;
  }

  let marketPage = 1;
  let marketTotalPages = 1;
  let marketTotalCount = 0;
  let marketRequest = 0;

  function renderListings() {
    cards.replaceChildren();
    if (!currentListings.length) {
      empty(cards, searchTerm ? "No members match your search." : "No Barracks members are registered yet.");
    } else {
      for (const member of currentListings) {
        const article = node("article", "member");
        const body = node("div", "memberbody");
        const top = node("div", "membertop");
        top.append(node("h3", "", member.display_name || "Barracks Member"));
        top.append(node("span", "status", member.purchasePending ? "PURCHASE PROCESSING" : member.isMine ? "YOU OWN THIS" : "AVAILABLE"));
        const meta = node("div", "meta", "♥ " + Number(member.popularity || 0) + " popularity · Current owner: " + (member.owner_name || "Original owner"));
        const bottom = node("div", "memberbottom");
        bottom.append(node("span", "price", "₱ " + money(member.price_bcash)));
        const button = node("button", "buy", member.isMine ? "Your friend" : "Make higher offer");
        button.type = "button";
        button.disabled = Boolean(member.isMine || member.purchasePending);
        button.addEventListener("click", async () => {
          const currentPrice = Number(member.price_bcash || 0);
          const raw = window.prompt(
            "Enter your offer for " + (member.display_name || "this member") +
            ". It must be higher than ₱ " + money(currentPrice) + ".",
            String(currentPrice + 1)
          );
          if (raw === null) return;
          const offer = Number(raw);
          if (!Number.isSafeInteger(offer) || offer <= currentPrice || offer > 1000000000) {
            window.alert("Your offer must be a whole number higher than ₱ " + money(currentPrice) + ".");
            return;
          }
          if (!window.confirm("Offer ₱ " + money(offer) + " for " + (member.display_name || "this member") +
            "? Ownership transfers immediately and the current owner receives the full amount.")) return;
          button.disabled = true;
          try {
            const response = await fetch("/api/marketplace/purchase", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ listingId: Number(member.id), offerBcash: offer })
            });
            const result = await response.json();
            if (response.status === 202 || result.pending) {
              toast(result.message || "Your transaction is being verified. Please retry shortly.");
            } else if (!response.ok) {
              throw new Error(result.error || "Your offer could not be completed.");
            } else {
              toast("You now own " + (member.display_name || "this friend") + "! The previous owner was paid ₱ " + money(offer) + ".");
            }
            await Promise.all([loadMarket(), loadWallet(), loadCollection(), loadProfile()]);
          } catch (error) {
            window.alert(error.message || "Your offer could not be completed.");
          } finally {
            button.disabled = false;
          }
        });
        bottom.append(button);
        body.append(top, meta);
        const profileLink = node("a", "public-profile-actions", "View profile ↗");
        profileLink.href = "/" + encodeURIComponent(member.profile_slug || "");
        profileLink.style.cssText = "display:inline-flex;margin:0 0 9px;color:var(--green);font-size:10px;text-decoration:none";
        body.append(profileLink, bottom);
        article.append(avatarFor(member.avatar_url, member.display_name), body);
        cards.append(article);
      }
    }
    const pagination = document.getElementById("marketPagination");
    if (!pagination) return;
    pagination.replaceChildren();
    if (marketTotalCount > 0) {
      const summary = node("span", "market-page-summary",
        "Showing " + ((marketPage - 1) * 20 + 1) + "–" + Math.min(marketPage * 20, marketTotalCount) +
        " of " + money(marketTotalCount) + " members");
      const controls = node("div", "market-page-controls");
      const previous = node("button", "filter", "Previous");
      previous.type = "button";
      previous.disabled = marketPage <= 1;
      previous.addEventListener("click", () => { marketPage--; loadMarket(); });
      const pageLabel = node("span", "market-page-number", "Page " + marketPage + " of " + marketTotalPages);
      const next = node("button", "filter", "Next");
      next.type = "button";
      next.disabled = marketPage >= marketTotalPages;
      next.addEventListener("click", () => { marketPage++; loadMarket(); });
      controls.append(previous, pageLabel, next);
      pagination.append(summary, controls);
    }
  }

  document.addEventListener("market-filter", event => {
    activeFilter = event.detail;
    marketPage = 1;
    loadMarket();
  });
  document.addEventListener("market-search", event => {
    searchTerm = String(event.detail || "").toLowerCase().trim();
    marketPage = 1;
    loadMarket();
  });

  async function loadMarket() {
    const requestId = ++marketRequest;
    try {
      const params = new URLSearchParams({ page: String(marketPage), search: searchTerm, sort: activeFilter });
      const response = await fetch("/api/marketplace?" + params.toString(), { cache: "no-store" });
      if (!response.ok) throw new Error("marketplace");
      const data = await response.json();
      if (requestId !== marketRequest) return;
      currentListings = Array.isArray(data.listings) ? data.listings : [];
      const pagination = data.pagination || {};
      marketPage = Number(pagination.page || marketPage);
      marketTotalPages = Number(pagination.totalPages || 1);
      marketTotalCount = Number(pagination.totalCount || 0);
      renderListings();
      const total = document.getElementById("marketCount");
      if (total) total.textContent = money(marketTotalCount);
    } catch {
      if (requestId === marketRequest) empty(cards, "The marketplace could not be loaded. Please refresh and try again.");
    }
  }

    async function loadCollection() {
    const target = document.getElementById("collectionCards");
    if (!target) return;
    try {
      const response = await fetch("/api/collection", { cache: "no-store" });
      if (response.status === 401) { empty(target, "Sign in with Discord to see your friends."); return; }
      if (!response.ok) throw new Error("collection");
      const data = await response.json();
      target.replaceChildren();
      const items = Array.isArray(data.collection) ? data.collection : [];
      if (!items.length) { empty(target, "You do not own any friends yet. Make an offer in the marketplace."); return; }
      for (const item of items) {
        const article = node("article", "member");
        const body = node("div", "memberbody");
        const top = node("div", "membertop");
        top.append(node("h3", "", item.displayName));
        top.append(node("span", "status", item.isSelf ? "YOUR PROFILE" : "OWNED"));
        body.append(top, node("div", "meta", item.isSelf ? "Your Barracks game identity" : "In your collection"));
        const bottom = node("div", "memberbottom");
        bottom.append(node("span", "price", "₱ " + money(item.priceBcash)));
        body.append(bottom);
        article.append(avatarFor(item.avatarUrl, item.displayName), body);
        target.append(article);
      }
      const count = document.getElementById("ownedCount");
      if (count) count.textContent = String(items.filter(item => !item.isSelf).length);
    } catch { empty(target, "Your collection could not be loaded. Sign in and refresh."); }
  }

  async function loadRankings() {
    const groups = [
      ["mostValuable", "rankMostValuable", item => "₱ " + money(item.value), "Current market value"],
      ["highestSale", "rankHighestSale", item => "₱ " + money(item.value), "Highest completed sale"],
      ["mostPopular", "rankMostPopular", item => money(item.value) + " hearts", "Profile hearts received"],
      ["topOwners", "rankTopOwners", item => "₱ " + money(item.value), money(item.friends) + " friends owned"]
    ];
    try {
      const response = await fetch("/api/rankings", { cache: "no-store" });
      if (!response.ok) throw new Error("rankings");
      const data = await response.json();
      for (const [key, id, valueText, detailText] of groups) {
        const target = document.getElementById(id);
        if (!target) continue;
        target.replaceChildren();
        const items = Array.isArray(data.rankings?.[key]) ? data.rankings[key] : [];
        if (!items.length) { empty(target, "No ranking data yet."); continue; }
        items.forEach((item, index) => {
          const row = node("div", "rank-row");
          row.append(node("span", "rank-number", "#" + (index + 1)));
          row.append(avatarFor(item.avatarUrl, item.displayName));
          const info = node("div", "rank-info");
          info.append(node("strong", "", item.displayName));
          info.append(node("small", "", key === "topOwners" ? detailText(item) : detailText));
          row.append(info, node("span", "rank-value", valueText(item)));
          target.append(row);
        });
      }
    } catch {
      for (const id of ["rankMostValuable", "rankHighestSale", "rankMostPopular", "rankTopOwners"]) {
        const target = document.getElementById(id);
        if (target) empty(target, "Rankings could not be loaded.");
      }
    }
  }

  function showJoinBarracks(show) {
    const notice = document.getElementById("joinBarracksNotice");
    if (notice) notice.classList.toggle("show", Boolean(show));
  }

  async function loadWallet() {
    if (!walletDisplay || !walletAmount) return;
    try {
      const me = await fetch("/api/me", { cache: "no-store" });
      if (!me.ok) { walletDisplay.hidden = true; return; }
      walletDisplay.hidden = false;
      walletPrefix.hidden = true;
      walletAmount.textContent = "Loading…";
      const response = await fetch("/api/wallet", { cache: "no-store" });
      const data = await response.json();
      if (response.status === 403) { showJoinBarracks(true); throw new Error(data.error || "Join the Barracks Discord server."); }
      if (!response.ok) throw new Error(data.error || "wallet");
      showJoinBarracks(false);
      if (!Number.isSafeInteger(Number(data.wallet)) || Number(data.wallet) < 0) throw new Error("Invalid wallet response");
      walletAmount.textContent = money(data.wallet);
      walletPrefix.hidden = false;
      walletDisplay.hidden = false;
    } catch {
      walletPrefix.hidden = true;
      walletAmount.textContent = "Wallet unavailable";
      walletDisplay.hidden = false;
    }
  }

  async function loadProfile() {
    if (!panel) return;
    const ownerPanel = document.getElementById("myOwnerPanel");
    const ownedCards = document.getElementById("profileOwnedCards");
    const ownedCount = document.getElementById("profileOwnedCount");
    try {
      const meResponse = await fetch("/api/me", { cache: "no-store" });
      if (!meResponse.ok) {
        panel.replaceChildren(node("h3", "", "Sign in with Discord"), node("p", "profile-sub", "Sign in to view your Barracks profile."));
        if (ownerPanel) empty(ownerPanel, "Your owner information will appear here after login.");
        if (ownedCards) empty(ownedCards, "Sign in to see members you own.");
        if (ownedCount) ownedCount.textContent = "0 MEMBERS";
        return;
      }
      const [profileResponse, collectionResponse] = await Promise.all([
        fetch("/api/profile", { cache: "no-store" }),
        fetch("/api/collection", { cache: "no-store" })
      ]);
      if (!profileResponse.ok || !collectionResponse.ok) throw new Error("profile");
      const [{ profile }, collectionData] = await Promise.all([profileResponse.json(), collectionResponse.json()]);
      ownProfileBackgroundUrl = profile.backgroundUrl || "";
      panel.replaceChildren();
      const main = node("div", "profile-main");
      main.append(avatarFor(profile.avatarUrl, profile.displayName));
      const identity = node("div");
      identity.append(node("h3", "profile-name", profile.displayName));
      const tags = node("div", "profile-tags");
      tags.append(node("span", "profile-tag", "♥ " + Number(profile.popularity || 0) + " POPULARITY"));
      const clanLabel = profile.clan
        ? "" + (profile.clan.tag ? profile.clan.tag + " " : "") + profile.clan.name + " · " + profile.clan.role
        : "No clan";
      tags.append(node("span", "profile-tag profile-clan-tag", clanLabel));
      identity.append(tags); main.append(identity);
      const value = node("div", "profile-value");
      const valueInfo = node("div");
      valueInfo.append(node("span", "", "Current market value"), node("strong", "", "₱ " + money(profile.listing?.priceBcash || 10000)));
      value.append(valueInfo);

      panel.append(main, value);

      const aboutEditor = node("section", "about-editor");
      const aboutHead = node("div", "about-editor-head");
      aboutHead.append(node("strong", "", "About Me"));
      const editAbout = node("button", "about-edit", "Edit");
      editAbout.type = "button";
      aboutHead.append(editAbout);
      aboutEditor.append(aboutHead);

      const aboutDisplay = node("p", "about-display", profile.aboutMe || "You haven't added an About Me yet.");
      aboutEditor.append(aboutDisplay);
      const aboutForm = node("div", "about-form");
      aboutForm.hidden = true;
      aboutForm.append(node("p", "profile-sub", "Tell other Barracks members a little about yourself. This appears on your public profile."));
      const aboutInput = node("textarea", "about-input");
      aboutInput.maxLength = 500;
      aboutInput.placeholder = "Write something about yourself…";
      aboutInput.value = profile.aboutMe || "";
      const aboutFooter = node("div", "about-editor-footer");
      const aboutCount = node("small", "about-count", aboutInput.value.length + "/500");
      const aboutActions = node("div", "about-editor-actions");
      const aboutCancel = node("button", "about-cancel", "Cancel");
      aboutCancel.type = "button";
      const aboutSave = node("button", "about-save", "Save");
      aboutSave.type = "button";
      aboutInput.addEventListener("input", () => { aboutCount.textContent = aboutInput.value.length + "/500"; });
      editAbout.addEventListener("click", () => {
        aboutInput.value = profile.aboutMe || "";
        aboutCount.textContent = aboutInput.value.length + "/500";
        aboutDisplay.hidden = true;
        aboutForm.hidden = false;
        editAbout.hidden = true;
        aboutInput.focus();
      });
      aboutCancel.addEventListener("click", () => {
        aboutForm.hidden = true;
        aboutDisplay.hidden = false;
        editAbout.hidden = false;
        aboutInput.value = profile.aboutMe || "";
      });
      aboutSave.addEventListener("click", async () => {
        aboutSave.disabled = true;
        aboutSave.textContent = "Saving…";
        try {
          const saved = await fetch("/api/profile/about-me", {
            method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ aboutMe: aboutInput.value })
          });
          const result = await saved.json();
          if (!saved.ok) throw new Error(result.error || "Could not save About Me.");
          profile.aboutMe = result.aboutMe;
          aboutDisplay.textContent = result.aboutMe || "You haven't added an About Me yet.";
          aboutForm.hidden = true;
          aboutDisplay.hidden = false;
          editAbout.hidden = false;
          toast("About Me saved.");
        } catch (error) {
          window.alert(error.message || "Could not save About Me.");
        } finally {
          aboutSave.disabled = false;
          aboutSave.textContent = "Save";
        }
      });
      aboutActions.append(aboutCancel, aboutSave);
      aboutFooter.append(aboutCount, aboutActions);
      aboutForm.append(aboutInput, aboutFooter);
      aboutEditor.append(aboutForm);
      panel.append(aboutEditor);
      const musicEditor = node("section", "about-editor profile-music-editor");
      const musicHead = node("div", "about-editor-head");
      musicHead.append(node("strong", "", "Profile Music"));
      const editMusic = node("button", "about-edit", "Edit");
      editMusic.type = "button";
      musicHead.append(editMusic);
      musicEditor.append(musicHead);
      const musicForm = node("div");
      musicForm.hidden = true;
      musicForm.append(node("p", "profile-sub", "Add a Spotify link or a direct HTTPS audio-file URL (.mp3, .m4a, .aac, .ogg, .opus, .wav, or .flac). Direct audio files appear in a compact audio player."));
      const musicInput = node("input");
      musicInput.type = "url"; musicInput.className = "about-input";
      musicInput.placeholder = "Paste a Spotify or direct audio-file URL…";
      musicInput.value = profile.music?.sourceUrl || ""; musicInput.maxLength = 500;
      musicForm.append(musicInput);
      const musicActions = node("div", "about-editor-actions"); musicActions.style.marginTop = "10px";
      const musicCancel = node("button", "about-cancel", "Cancel"); musicCancel.type = "button";
      const musicRemove = node("button", "about-cancel", "Remove"); musicRemove.type = "button";
      const musicSave = node("button", "about-save", "Save Music"); musicSave.type = "button";
      musicActions.append(musicCancel, musicRemove, musicSave); musicForm.append(musicActions);
      const musicHint = node("small", "profile-sub", profile.music ? "Current source: " + (profile.music.provider === "spotify" ? "Spotify" : profile.music.provider === "audio" ? "Direct audio file" : "YouTube") : "No profile music selected.");
      musicForm.append(musicHint);
      editMusic.addEventListener("click", () => {
        musicInput.value = profile.music?.sourceUrl || "";
        musicForm.hidden = false;
        editMusic.hidden = true;
        musicInput.focus();
      });
      musicCancel.addEventListener("click", () => {
        musicForm.hidden = true;
        editMusic.hidden = false;
        musicInput.value = profile.music?.sourceUrl || "";
      });
      async function saveProfileMusic(url) {
        musicSave.disabled = true; musicRemove.disabled = true; musicSave.textContent = "Saving…";
        try {
          const response = await fetch("/api/profile/music", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Could not save profile music.");
          profile.music = result.music; musicInput.value = result.music?.sourceUrl || "";
          musicHint.textContent = result.music ? "Current source: " + (result.music.provider === "spotify" ? "Spotify" : result.music.provider === "audio" ? "Direct audio file" : "YouTube") : "No profile music selected.";
          musicForm.hidden = true;
          editMusic.hidden = false;
          toast(result.message || "Profile music updated.");
        } catch (error) { window.alert(error.message || "Could not save profile music."); }
        finally { musicSave.disabled = false; musicRemove.disabled = false; musicSave.textContent = "Save Music"; }
      }
      musicSave.addEventListener("click", () => saveProfileMusic(musicInput.value.trim()));
      musicRemove.addEventListener("click", () => saveProfileMusic(""));
      musicEditor.append(musicForm);
      panel.append(musicEditor);

      const backgroundEditor = node("section", "about-editor profile-background-editor");
      const backgroundHead = node("div", "about-editor-head");
      backgroundHead.append(node("strong", "", "Profile Background"));
      const editBackground = node("button", "about-edit", "Edit");
      editBackground.type = "button";
      backgroundHead.append(editBackground);
      backgroundEditor.append(backgroundHead);
      const backgroundForm = node("div");
      backgroundForm.hidden = true;
      backgroundForm.append(node("p", "profile-sub", "Paste a public HTTPS image link. The image is hosted externally; only its URL is saved here."));
      const backgroundInput = node("input");
      backgroundInput.type = "url";
      backgroundInput.className = "about-input";
      backgroundInput.style.minHeight = "44px";
      backgroundInput.placeholder = "https://example.com/your-background.jpg";
      backgroundInput.value = profile.backgroundUrl || "";
      backgroundInput.maxLength = 2048;
      const backgroundPreview = node("div", "profile-background-preview");
      backgroundPreview.textContent = "Background preview";
      const updateBackgroundPreview = () => {
        const value = backgroundInput.value.trim();
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== "https:") throw new Error("https");
          backgroundPreview.style.backgroundImage = "linear-gradient(#07100a66,#07100a66),url(" + JSON.stringify(parsed.href) + ")";
          backgroundPreview.textContent = "";
        } catch {
          backgroundPreview.style.backgroundImage = "";
          backgroundPreview.textContent = "Paste a valid HTTPS image URL to preview it.";
        }
      };
      backgroundInput.addEventListener("input", updateBackgroundPreview);
      backgroundForm.append(backgroundInput, backgroundPreview);
      const backgroundActions = node("div", "about-editor-actions");
      backgroundActions.style.marginTop = "10px";
      const backgroundCancel = node("button", "about-cancel", "Cancel");
      backgroundCancel.type = "button";
      const backgroundRemove = node("button", "about-cancel", "Remove");
      backgroundRemove.type = "button";
      const backgroundSave = node("button", "about-save", "Save Background");
      backgroundSave.type = "button";
      backgroundActions.append(backgroundCancel, backgroundRemove, backgroundSave);
      backgroundForm.append(backgroundActions);
      editBackground.addEventListener("click", () => {
        backgroundInput.value = profile.backgroundUrl || "";
        updateBackgroundPreview();
        backgroundForm.hidden = false;
        editBackground.hidden = true;
        backgroundInput.focus();
      });
      backgroundCancel.addEventListener("click", () => {
        backgroundForm.hidden = true;
        editBackground.hidden = false;
        backgroundInput.value = profile.backgroundUrl || "";
      });
      async function saveProfileBackground(url) {
        backgroundSave.disabled = true;
        backgroundRemove.disabled = true;
        backgroundSave.textContent = "Saving…";
        try {
          const response = await fetch("/api/profile/background", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url })
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Could not save profile background.");
          profile.backgroundUrl = result.backgroundUrl || "";
          backgroundInput.value = profile.backgroundUrl;
          backgroundForm.hidden = true;
          editBackground.hidden = false;
          toast(result.message || "Profile background updated.");
        } catch (error) {
          window.alert(error.message || "Could not save profile background.");
        } finally {
          backgroundSave.disabled = false;
          backgroundRemove.disabled = false;
          backgroundSave.textContent = "Save Background";
        }
      }
      backgroundSave.addEventListener("click", () => saveProfileBackground(backgroundInput.value.trim()));
      backgroundRemove.addEventListener("click", () => saveProfileBackground(""));
      backgroundEditor.append(backgroundForm);
      panel.append(backgroundEditor);

      if (ownerPanel) {
        ownerPanel.replaceChildren(node("div", "owner-kicker", "My owner"));
        const owner = profile.owner;
        const person = node("div", "owner-person");
        if (owner) {
          const ownerLink = node("a", "owner-person");
          ownerLink.href = "/" + encodeURIComponent(owner.profileSlug || profile.profileSlug);
          ownerLink.style.cssText = "display:flex;align-items:center;gap:12px;color:inherit;text-decoration:none";
          ownerLink.append(avatarFor(owner.avatarUrl, owner.displayName));
          const info = node("div");
          info.append(node("strong", "", owner.isSelf ? "You" : owner.displayName));
          ownerLink.append(info);
          person.append(ownerLink);
        } else {
          person.append(node("div", "profile-loading", "Owner information unavailable"));
        }
        ownerPanel.append(person);
      }

      const items = (Array.isArray(collectionData.collection) ? collectionData.collection : []).filter(item => !item.isSelf);
      if (ownedCount) ownedCount.textContent = items.length + (items.length === 1 ? " MEMBER" : " MEMBERS");
      if (ownedCards) {
        ownedCards.replaceChildren();
        if (!items.length) {
          const message = node("div", "empty profile-empty", "You have not bought any members yet. Visit Member Marketplace to collect your first friend.");
          ownedCards.append(message);
        } else {
          for (const item of items) {
            const article = node("article", "member profile-owned-card");
            const body = node("div", "memberbody");
            const top = node("div", "membertop");
            const memberLink = node("a", "");
            memberLink.href = "/" + encodeURIComponent(item.profileSlug || "");
            memberLink.style.cssText = "color:inherit;text-decoration:none";
            memberLink.append(node("h3", "", item.displayName || "Barracks Member"));
            top.append(memberLink, node("span", "status", "YOU OWN"));
            body.append(top, node("div", "meta", "Your collected member · View profile"));
            const bottom = node("div", "memberbottom");
            bottom.append(node("span", "price", "₱ " + money(item.priceBcash)));
            body.append(bottom);
            article.append(avatarFor(item.avatarUrl, item.displayName), body);
            ownedCards.append(article);
          }
        }
      }

      const commentsPanel = document.getElementById("profileCommentsPanel");
      const commentsList = document.getElementById("profileCommentsList");
      if (commentsPanel && commentsList) {
        commentsPanel.hidden = false;
        commentsList.replaceChildren(node("div", "profile-loading", "Loading profile comments…"));
        try {
          const response = await fetch("/api/profiles/" + encodeURIComponent(profile.profileSlug) + "/comments", { cache: "no-store" });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "Comments unavailable.");
          commentsList.replaceChildren();
          const comments = Array.isArray(data.comments) ? data.comments : [];
          const count = document.getElementById("profileCommentsCount");
          if (count) count.textContent = String(comments.length);
          if (!comments.length) {
            commentsList.append(node("div", "empty", "No one has commented on your profile yet."));
          } else {
            for (const comment of comments) {
              const card = node("article", "profile-comment");
              const authorLink = node("a", "comment-author-link");
              authorLink.href = comment.authorUrl || "#";
              authorLink.setAttribute("aria-label", "View " + comment.authorName + "'s profile");
              authorLink.append(avatarFor(comment.authorAvatar, comment.authorName));
              card.append(authorLink);
              const content = node("div", "comment-content");
              const head = node("div", "comment-head");
              const authorNameLink = node("a", "comment-author-name", comment.authorName);
              authorNameLink.href = comment.authorUrl || "#";
              head.append(authorNameLink);
              head.append(node("small", "", new Date(comment.createdAt).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })));
              content.append(head, node("div", "comment-message", comment.message));
              card.append(content);
              commentsList.append(card);
            }
          }
        } catch (error) {
          commentsList.replaceChildren(node("div", "empty", error.message || "Could not load profile comments."));
        }
      }
    } catch {
      panel.replaceChildren(node("p", "profile-loading", "Your profile could not be loaded. Please refresh the page."));
      if (ownerPanel) empty(ownerPanel, "Owner information could not be loaded.");
      if (ownedCards) empty(ownedCards, "Your members could not be loaded.");
    }
  }

  async function loadPublicProfile(slug) {
    const main = document.querySelector("main.wrap");
    if (!main) return;
    main.replaceChildren();
    const page = node("section", "public-profile-page");
    page.append(node("div", "profile-loading", "Loading Barracks profile…"));
    main.append(page);
    try {
      const response = await fetch("/api/profiles/" + encodeURIComponent(slug), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Profile not found.");
      if (data.redirectTo) {
        window.location.replace(data.redirectTo);
        return;
      }
      const profile = data.profile;
      applyProfilePageBackground(profile.backgroundUrl || "");
      document.title = profile.displayName + " | Barracks Friends Market";
      page.replaceChildren();
      const top = node("div", "toolbar");
      const topInfo = node("div");
      topInfo.append(node("div", "eyebrow", "Barracks member profile"));
      topInfo.append(node("p", "public-profile-sub", "A member of the Barracks Friends Market community."));
      top.append(topInfo);
      if (profile.isOwnProfile) {
        const editProfile = node("a", "buy", "Edit Profile");
        editProfile.href = "/profile?edit=1";
        editProfile.style.cssText = "display:inline-flex;align-items:center;text-decoration:none";
        top.append(editProfile);
      }
      const hero = node("div", "public-profile-hero");
      hero.append(avatarFor(profile.avatarUrl, profile.displayName));
      const identity = node("div");
      identity.append(node("h1", "", profile.displayName));
      identity.append(node("p", "public-profile-sub", "♥ " + Number(profile.popularity || 0) + " popularity · Market value ₱ " + money(profile.listing?.priceBcash || 10000)));
      const publicClanLabel = profile.clan
        ? "" + (profile.clan.tag ? profile.clan.tag + " " : "") + profile.clan.name + " · " + profile.clan.role
        : "No clan";
      identity.append(node("span", "profile-tag profile-clan-tag", publicClanLabel));
      const heartButton = node("button", "heart-button", (profile.heartedByMe ? "♥ Hearted · " : "♥ Give a heart · ") + Number(profile.popularity || 0));
      heartButton.type = "button";
      heartButton.disabled = Boolean(profile.isOwnProfile);
      if (profile.isOwnProfile) heartButton.textContent = "♥ Your profile · " + Number(profile.popularity || 0);
      heartButton.addEventListener("click", async () => {
        if (profile.isOwnProfile || heartButton.dataset.busy === "true") return;
        heartButton.dataset.busy = "true";
        heartButton.disabled = true;
        try {
          const heartResponse = await fetch("/api/profiles/" + encodeURIComponent(slug) + "/heart", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
          });
          const heartResult = await heartResponse.json();
          if (!heartResponse.ok) throw new Error(heartResult.error || "Could not update this profile heart.");
          profile.heartedByMe = Boolean(heartResult.hearted);
          profile.popularity = Number(heartResult.popularity || 0);
          if (profile.listing && heartResult.marketValue !== null && heartResult.marketValue !== undefined) {
            profile.listing.priceBcash = Number(heartResult.marketValue);
          }
          heartButton.textContent = (profile.heartedByMe ? "♥ Hearted · " : "♡ Give a heart · ") + profile.popularity;
          identity.querySelector(".public-profile-sub").textContent = "♥ " + profile.popularity + " popularity · Market value ₱ " + money(profile.listing?.priceBcash || 10000);
          toast(profile.heartedByMe ? "You gave " + profile.displayName + " a heart!" : "You removed your heart from " + profile.displayName + ".");
        } catch (error) {
          window.alert(error.message || "Could not update this profile heart.");
        } finally {
          heartButton.dataset.busy = "false";
          heartButton.disabled = Boolean(profile.isOwnProfile);
        }
      });
      identity.append(heartButton);
      hero.append(identity);
      page.append(top, hero);
      if (String(profile.aboutMe || "").trim()) {
        const aboutPanel = node("section", "public-profile-panel public-about-panel");
        aboutPanel.append(node("h2", "", "About Me"));
        const aboutText = node("p", "public-about-text");
        const urlPattern = /(https?:\/\/[^\s<]+|www\.[^\s<]+)/gi;
        const content = String(profile.aboutMe);
        let last = 0;
        for (const match of content.matchAll(urlPattern)) {
          const index = match.index;
          if (index > last) aboutText.append(document.createTextNode(content.slice(last, index)));
          let rawUrl = match[0];
          let trailing = "";
          while (/[),.!?;:]$/.test(rawUrl)) {
            trailing = rawUrl.slice(-1) + trailing;
            rawUrl = rawUrl.slice(0, -1);
          }
          const href = /^https?:\/\//i.test(rawUrl) ? rawUrl : "https://" + rawUrl;
          try {
            const parsed = new URL(href);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") {
              const link = node("a", "about-link", rawUrl);
              link.href = parsed.href;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              aboutText.append(link);
            } else aboutText.append(document.createTextNode(rawUrl));
          } catch {
            aboutText.append(document.createTextNode(rawUrl));
          }
          if (trailing) aboutText.append(document.createTextNode(trailing));
          last = index + match[0].length;
        }
        if (last < content.length) aboutText.append(document.createTextNode(content.slice(last)));
        aboutPanel.append(aboutText);
        page.append(aboutPanel);
      }
      if (profile.music?.provider === "spotify" && profile.music?.embedUrl || profile.music?.provider === "audio" && profile.music?.sourceUrl) {
        const musicPanel = node("section", "public-profile-panel public-music-panel");
        musicPanel.append(node("h2", "", "🎵 Profile Music"));
        if (profile.music.provider === "audio") {
          const audio = node("audio", "profile-audio-player");
          audio.controls = true;
          audio.preload = "none";
          audio.src = profile.music.sourceUrl;
          audio.setAttribute("aria-label", profile.displayName + "'s profile music");
          audio.style.cssText = "display:block;width:100%;height:48px;position:relative;z-index:2;pointer-events:auto";
          musicPanel.append(audio);
          const playbackHint = node("p", "profile-sub", "Press Play to listen. Your browser may block automatic playback.");
          musicPanel.append(playbackHint);
          audio.addEventListener("error", () => {
            playbackHint.textContent = "The audio could not be loaded. Check that the file is publicly accessible.";
          });
          audio.addEventListener("playing", () => {
            playbackHint.textContent = "Now playing " + profile.displayName + "'s profile music.";
          });
          audio.addEventListener("pause", () => {
            if (audio.currentTime > 0 && !audio.ended) playbackHint.textContent = "Playback paused.";
          });
        } else {
          const frame = node("iframe", "profile-music-frame");
          const embed = new URL(profile.music.embedUrl);
          embed.searchParams.set("utm_source", "generator");
          frame.src = embed.toString();
          frame.title = profile.displayName + "'s profile music";
          frame.loading = "eager";
          frame.allow = "autoplay; encrypted-media";
          frame.referrerPolicy = "strict-origin-when-cross-origin";
          frame.style.cssText = "display:block;width:100%;border:0;border-radius:12px;min-height:152px";
          musicPanel.append(frame);
          musicPanel.append(node("p", "profile-sub", "Spotify audio player. Press Play if playback does not start automatically."));
        }
        page.append(musicPanel);
      }

      const columns = node("div", "public-profile-columns");
      const left = node("section", "public-profile-panel");
      left.append(node("h2", "", "Current owner"));
      const owner = node("div", "public-profile-owner");
      if (profile.owner) {
        owner.append(avatarFor(profile.owner.avatarUrl, profile.owner.displayName));
        const ownerInfo = node("div");
        ownerInfo.append(node("strong", "", profile.owner.isSelf ? "Original owner" : profile.owner.displayName));
        ownerInfo.append(node("p", "public-profile-sub", profile.owner.isSelf ? "This member is not currently owned by another player." : "Owns this member right now."));
        owner.append(ownerInfo);
      } else owner.append(node("p", "public-profile-sub", "Owner information unavailable."));
      left.append(owner);
      left.append(node("p", "public-profile-sub", "Current market value: ₱ " + money(profile.listing?.priceBcash || 10000)));
      const right = node("section", "public-profile-panel");
      right.append(node("h2", "", "Members bought · " + profile.ownedMembers.length));
      const ownedList = node("div", "public-profile-list");
      if (!profile.ownedMembers.length) ownedList.append(node("div", "empty", "No members owned yet."));
      for (const member of profile.ownedMembers) {
        const item = node("article", "member");
        item.append(avatarFor(member.avatarUrl, member.displayName));
        const info = node("div", "memberbody");
        const link = node("a", "", member.displayName);
        link.href = member.profileUrl;
        const price = node("div", "price", "₱ " + money(member.priceBcash));
        info.append(link, price);
        item.append(info);
        ownedList.append(item);
      }
      right.append(ownedList);
      columns.append(left, right);
      page.append(columns);

      const commentsPanel = node("section", "public-profile-panel");
      commentsPanel.style.marginTop = "15px";
      commentsPanel.append(node("h2", "", "Profile comments"));
      const signedIn = await fetch("/api/me", { cache: "no-store" });
      if (signedIn.ok) {
        const form = node("form", "comment-form");
        const textarea = node("textarea");
        textarea.maxLength = 500;
        textarea.placeholder = "Write a message on " + profile.displayName + "'s profile…";
        textarea.required = true;
        const submit = node("button", "", "Post comment");
        submit.type = "submit";
        form.append(textarea, submit);
        form.addEventListener("submit", async event => {
          event.preventDefault();
          const message = textarea.value.trim();
          if (!message) return;
          submit.disabled = true;
          try {
            const posted = await fetch("/api/profiles/" + encodeURIComponent(slug) + "/comments", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ message })
            });
            const result = await posted.json();
            if (!posted.ok) throw new Error(result.error || "Could not post comment.");
            textarea.value = "";
            await renderComments();
            toast("Comment posted.");
          } catch (error) { window.alert(error.message); }
          finally { submit.disabled = false; }
        });
        commentsPanel.append(form);
      } else {
        const login = node("p", "public-profile-sub", "Sign in with Discord to leave a comment.");
        commentsPanel.append(login);
      }
      const commentList = node("div", "comment-list");
      commentsPanel.append(commentList);
      page.append(commentsPanel);

      async function renderComments() {
        const commentsResponse = await fetch("/api/profiles/" + encodeURIComponent(slug) + "/comments", { cache: "no-store" });
        if (!commentsResponse.ok) throw new Error("Comments could not be loaded.");
        const commentData = await commentsResponse.json();
        commentList.replaceChildren();
        if (!commentData.comments.length) {
          commentList.append(node("div", "empty", "No comments yet. Be the first to leave a message."));
          return;
        }
        for (const comment of commentData.comments) {
          const card = node("article", "profile-comment");
          const authorLink = node("a", "comment-author-link");
          authorLink.href = comment.authorUrl || "#";
          authorLink.setAttribute("aria-label", "View " + comment.authorName + "'s profile");
          authorLink.append(avatarFor(comment.authorAvatar, comment.authorName));
          card.append(authorLink);
          const content = node("div", "comment-content");
          const head = node("div", "comment-head");
          const author = node("a", "comment-author-name", comment.authorName);
          author.href = comment.authorUrl || "#";
          const date = node("small", "", new Date(comment.createdAt).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
          head.append(author, date);
          if (comment.canDelete) {
            const remove = node("button", "comment-delete", "Delete");
            remove.type = "button";
            remove.addEventListener("click", async () => {
              if (!window.confirm("Delete this comment?")) return;
              const deleted = await fetch("/api/profile-comments/" + encodeURIComponent(comment.id), { method: "DELETE" });
              const result = await deleted.json();
              if (!deleted.ok) { window.alert(result.error || "Could not delete comment."); return; }
              await renderComments();
            });
            head.append(remove);
          }
          content.append(head, node("div", "comment-message", comment.message));
          card.append(content);
          commentList.append(card);
        }
      }
      await renderComments();
    } catch (error) {
      page.replaceChildren(node("h2", "", "Profile unavailable"), node("p", "public-profile-sub", error.message));
    }
  }

  

  const notificationWrap = document.getElementById("notificationWrap");
  const notificationBtn = document.getElementById("notificationBtn");
  const notificationPanel = document.getElementById("notificationPanel");
  const notificationCount = document.getElementById("notificationCount");
  const notificationList = document.getElementById("notificationList");
  const markNotificationsRead = document.getElementById("markNotificationsRead");

  function notificationTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  async function loadNotifications() {
    if (!notificationWrap) return;
    try {
      const response = await fetch("/api/notifications", { cache: "no-store" });
      if (response.status === 401) { notificationWrap.hidden = true; return; }
      if (!response.ok) throw new Error("notifications");
      const data = await response.json();
      notificationWrap.hidden = false;
      const unread = Number(data.unreadCount || 0);
      notificationCount.hidden = unread < 1;
      notificationCount.textContent = unread > 99 ? "99+" : String(unread);
      notificationList.replaceChildren();
      const items = Array.isArray(data.notifications) ? data.notifications : [];
      if (!items.length) {
        notificationList.append(node("div", "notification-empty", "You're all caught up."));
        return;
      }
      for (const item of items) {
        const link = node("a", "notification-item" + (item.read ? "" : " unread"));
        link.href = item.link || "#";
        const title = node("strong", "", item.title || "Notification");
        const message = node("p", "", item.message || "");
        const time = node("small", "", notificationTime(item.createdAt));
        link.append(title, message, time);
        link.addEventListener("click", async event => {
          event.preventDefault();
          if (!item.read) {
            try {
              await fetch("/api/notifications/" + encodeURIComponent(item.id) + "/read", {
                method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
              });
            } catch {}
          }
          if (item.link) window.location.assign(item.link);
          else await loadNotifications();
        });
        notificationList.append(link);
      }
    } catch {
      notificationWrap.hidden = false;
      notificationList.replaceChildren(node("div", "notification-empty", "Notifications are temporarily unavailable."));
    }
  }

  if (notificationBtn && notificationPanel) {
    notificationBtn.addEventListener("click", async () => {
      const opening = notificationPanel.hidden;
      notificationPanel.hidden = !opening;
      notificationBtn.setAttribute("aria-expanded", String(opening));
      if (opening) await loadNotifications();
    });
    document.addEventListener("click", event => {
      if (!notificationWrap?.contains(event.target)) {
        notificationPanel.hidden = true;
        notificationBtn.setAttribute("aria-expanded", "false");
      }
    });
  }
  if (markNotificationsRead) {
    markNotificationsRead.addEventListener("click", async () => {
      markNotificationsRead.disabled = true;
      try {
        const response = await fetch("/api/notifications/read-all", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
        });
        if (!response.ok) throw new Error("Could not update notifications.");
        await loadNotifications();
      } catch (error) { toast(error.message); }
      finally { markNotificationsRead.disabled = false; }
    });
  }
  loadNotifications();
  window.setInterval(loadNotifications, 60000);

  const pathSlug = decodeURIComponent(window.location.pathname.split("/").filter(Boolean).join("/"));
  const mainRoutes = ["marketplace", "friends", "profile", "rankings", "friends-market"];
  const isPublicProfile = Boolean(pathSlug && !mainRoutes.includes(pathSlug) && !pathSlug.includes("/"));
  const editOwnProfile = pathSlug === "profile" && new URLSearchParams(window.location.search).get("edit") === "1";
  if (isPublicProfile) {
    loadPublicProfile(pathSlug);
  } else if (pathSlug === "profile" && !editOwnProfile) {
    (async () => {
      try {
        const response = await fetch("/api/profile", { cache: "no-store" });
        if (!response.ok) throw new Error("Sign in to view your profile.");
        const data = await response.json();
        if (!data.profile?.profileSlug) throw new Error("Your profile is not available.");
        await loadPublicProfile(data.profile.profileSlug);
      } catch (error) {
        const main = document.querySelector("main.wrap");
        if (main) main.replaceChildren(node("section", "public-profile-page", error.message || "Your profile could not be loaded."));
      }
    })();
  } else {
    loadMarket();
    loadProfile();
    loadWallet();
    loadCollection();
    loadRankings();
    document.querySelectorAll('[data-tab="collection"]').forEach(button => button.addEventListener("click", loadCollection));
    document.querySelectorAll('[data-tab="profile"]').forEach(button => button.addEventListener("click", () => window.location.assign("/profile")));
    document.querySelectorAll('[data-tab="market"], [data-tab="collection"], [data-tab="rankings"]').forEach(button => button.addEventListener("click", () => applyProfilePageBackground("")));
  }
})();
