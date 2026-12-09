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

  function renderListings() {
    let listings = currentListings.filter(item => String(item.display_name || "").toLowerCase().includes(searchTerm));
    if (activeFilter === "popular") listings.sort((a, b) => Number(b.popularity || 0) - Number(a.popularity || 0));
    if (activeFilter === "new") listings.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    cards.replaceChildren();
    if (!listings.length) {
      empty(cards, currentListings.length ? "No members match your search." : "No Barracks members are registered yet.");
      return;
    }
    for (const member of listings) {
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
      button.disabled = Boolean(member.isMine);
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
          await Promise.all([loadMarket(), loadWallet(), loadCollection(), loadActivity(), loadProfile()]);
        } catch (error) {
          window.alert(error.message || "Your offer could not be completed.");
        } finally {
          button.disabled = false;
        }
      });
      bottom.append(button);
      body.append(top, meta, bottom);
      article.append(avatarFor(member.avatar_url, member.display_name), body);
      cards.append(article);
    }
  }

  document.addEventListener("market-filter", event => { activeFilter = event.detail; renderListings(); });
  document.addEventListener("market-search", event => { searchTerm = String(event.detail || "").toLowerCase().trim(); renderListings(); });

  async function loadMarket() {
    try {
      const response = await fetch("/api/marketplace", { cache: "no-store" });
      if (!response.ok) throw new Error("marketplace");
      const data = await response.json();
      currentListings = Array.isArray(data.listings) ? data.listings : [];
      renderListings();
      const total = document.getElementById("marketCount");
      if (total) total.textContent = money(currentListings.length);
    } catch {
      empty(cards, "The marketplace could not be loaded. Please refresh and try again.");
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

  async function loadActivity() {
    const section = document.getElementById("activity");
    if (!section) return;
    let target = document.getElementById("activityList");
    if (!target) {
      target = node("div", "cards"); target.id = "activityList";
      const placeholder = section.querySelector(".panel");
      if (placeholder) placeholder.replaceWith(target); else section.append(target);
    }
    try {
      const response = await fetch("/api/activity", { cache: "no-store" });
      if (response.status === 401) { empty(target, "Sign in to view your market activity."); return; }
      if (!response.ok) throw new Error("activity");
      const data = await response.json();
      target.replaceChildren();
      const items = Array.isArray(data.activity) ? data.activity : [];
      if (!items.length) { empty(target, "No marketplace activity yet."); return; }
      for (const item of items) {
        const card = node("article", "member");
        const body = node("div", "memberbody");
        body.append(
          node("h3", "", (item.direction === "purchase" ? "Acquired " : "Sold ") + item.characterName),
          node("div", "meta", new Date(item.createdAt).toLocaleString()),
          node("div", "price", "₱ " + money(item.amount)),
          node("span", "status", String(item.status).toUpperCase())
        );
        card.append(body); target.append(card);
      }
    } catch { empty(target, "Activity could not be loaded."); }
  }

  async function loadRankings() {
    const groups = [
      ["mostValuable", "rankMostValuable", item => "₱ " + money(item.value), "Current market value"],
      ["highestSale", "rankHighestSale", item => "₱ " + money(item.value), "Highest completed sale"],
      ["mostTraded", "rankMostTraded", item => money(item.value) + " trades", "Completed transfers"],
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
          info.append(node("small", "", key === "topOwners" ? detailText(item) : key === "mostTraded" ? detailText : detailText));
          row.append(info, node("span", "rank-value", valueText(item)));
          target.append(row);
        });
      }
    } catch {
      for (const id of ["rankMostValuable", "rankHighestSale", "rankMostTraded", "rankTopOwners"]) {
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
    try {
      const meResponse = await fetch("/api/me", { cache: "no-store" });
      if (!meResponse.ok) {
        panel.replaceChildren(
          node("h3", "", "Sign in with Discord"),
          node("p", "", "Your Barracks profile will automatically appear in the marketplace after you sign in. There is no listing or withdrawal step.")
        );
        return;
      }
      const response = await fetch("/api/profile", { cache: "no-store" });
      if (!response.ok) throw new Error("profile");
      const data = await response.json();
      const profile = data.profile;
      panel.replaceChildren();
      const title = node("h3", "", profile.displayName);
      title.style.marginTop = "0";
      const popularity = node("p", "", "♥ " + Number(profile.popularity || 0) + " popularity");
      popularity.style.color = "var(--muted)";
      const value = node("div", "price", "Current market price: ₱ " + money(profile.listing?.priceBcash || 10000));
      const help = node("p", "", "Your profile is always available in the market. If another member offers more than its current price, ownership transfers immediately and you receive the full offer in bCash.");
      help.style.cssText = "color:var(--muted);font-size:12px;max-width:540px";
      panel.append(title, popularity, value, help);
    } catch {
      panel.replaceChildren(node("p", "", "Your profile could not be loaded. Please refresh the page."));
    }
  }

  loadMarket();
  loadProfile();
  loadWallet();
  loadCollection();
  loadActivity();
  loadRankings();
  document.querySelectorAll('[data-tab="collection"]').forEach(button => button.addEventListener("click", loadCollection));
  document.querySelectorAll('[data-tab="activity"]').forEach(button => button.addEventListener("click", loadActivity));
  document.querySelectorAll('[data-tab="profile"]').forEach(button => button.addEventListener("click", loadProfile));
  document.querySelectorAll('[data-tab="rankings"]').forEach(button => button.addEventListener("click", loadRankings));
})();