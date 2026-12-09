(() => {
  const cards = document.getElementById("marketCards");
  const panel = document.getElementById("profilePanel");
  const money = value => new Intl.NumberFormat("en-PH").format(Number(value || 0));
  const walletDisplay = document.getElementById("walletDisplay");
  const walletAmount = document.getElementById("walletAmount");
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const empty = (parent, message) => {
    parent.replaceChildren(node("div", "empty", message));
  };
  async function loadMarket() {
    try {
      const response = await fetch("/api/marketplace");
      if (!response.ok) throw new Error("marketplace");
      const data = await response.json();
      cards.replaceChildren();
      if (!data.listings.length) {
        empty(cards, "No members have listed themselves yet. Be the first to join the market.");
        return;
      }
      for (const listing of data.listings) {
        const article = node("article", "member");
        const portrait = node("div", "portrait");
        if (listing.avatar_url) {
          const img = node("img");
          img.src = listing.avatar_url;
          img.alt = "";
          img.width = 66;
          img.height = 66;
          img.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:18px";
          portrait.append(img);
        } else {
          portrait.textContent = String(listing.display_name || "?").slice(0, 1).toUpperCase();
        }
        const body = node("div", "memberbody");
        const top = node("div", "membertop");
        top.append(node("h3", "", listing.display_name || "Barracks Member"));
        top.append(node("span", "status", "OPTED IN"));
        const meta = node("div", "meta", "♥ " + Number(listing.popularity || 0) + " popularity");
        const bottom = node("div", "memberbottom");
        bottom.append(node("span", "price", "₱ " + money(listing.price_bcash)));
        const buy = node("button", "buy", listing.isMine ? "Your listing" : "Buy member");
        buy.type = "button";
        buy.disabled = Boolean(listing.isMine);
        buy.addEventListener("click", async () => {
          const me = await fetch("/api/me");
          if (!me.ok) { window.alert("Please sign in with Discord before buying."); return; }
          if (!window.confirm("Buy " + (listing.display_name || "this member") + " for ₱" + money(listing.price_bcash) + "? The amount will be transferred from your Barracks wallet to the seller.")) return;
          buy.disabled = true;
          try {
            const result = await fetch("/api/marketplace/purchase", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ listingId: Number(listing.id) })
            });
            const body = await result.json();
            if (result.status === 202 || body.pending) {
              window.alert(body.message || "Purchase is processing safely. Please retry shortly.");
            } else if (!result.ok) {
              throw new Error(body.error || "Purchase failed.");
            } else {
              window.alert("Purchase complete! ₱" + money(body.priceBcash) + " was transferred to the seller.");
            }
            await loadWallet();
            await loadMarket();
          } catch (error) {
            window.alert(error.message || "Purchase could not be completed.");
          } finally {
            buy.disabled = false;
          }
        });
        bottom.append(buy);
        body.append(top, meta, bottom);
        article.append(portrait, body);
        cards.append(article);
      }
    } catch {
      empty(cards, "The marketplace could not be loaded. Please refresh and try again.");
    }
  }
  async function loadWallet() {
    if (!walletDisplay || !walletAmount) return;
    try {
      const me = await fetch("/api/me");
      if (!me.ok) { walletDisplay.hidden = true; return; }
      const response = await fetch("/api/wallet");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "wallet");
      walletAmount.textContent = money(data.wallet);
      walletDisplay.hidden = false;
    } catch {
      walletDisplay.hidden = true;
    }
  }
  async function loadProfile() {
    if (!panel) return;
    try {
      const meResponse = await fetch("/api/me");
      if (!meResponse.ok) {
        panel.replaceChildren(
          node("h3", "", "Sign in to manage your profile"),
          node("p", "", "Use Login with Discord at the top of the page. Your profile will only appear in the marketplace when you choose to list it.")
        );
        return;
      }
      const response = await fetch("/api/profile");
      if (!response.ok) throw new Error("profile");
      const data = await response.json();
      const profile = data.profile;
      panel.replaceChildren();
      const title = node("h3", "", profile.displayName);
      title.style.marginTop = "0";
      const popularity = node("p", "", "♥ " + Number(profile.popularity || 0) + " popularity");
      popularity.style.color = "var(--muted)";
      const label = node("label", "", "Your listing price (bCash)");
      label.style.cssText = "display:block;font-size:12px;font-weight:800;margin:18px 0 7px";
      const price = node("input", "search");
      price.type = "number";
      price.min = "1";
      price.max = "1000000000";
      price.step = "1";
      price.required = true;
      price.value = profile.listing ? profile.listing.priceBcash : "10000";
      price.style.width = "100%";
      const help = node("p", "", "Listing is free. When another member buys you, the full listed amount is transferred from their Barracks wallet to yours.");
      help.style.cssText = "color:var(--muted);font-size:11px";
      const actions = node("div");
      actions.style.cssText = "display:flex;gap:9px;flex-wrap:wrap;margin-top:14px";
      const save = node("button", "buy", profile.listing ? "Update my listing" : "List me in the marketplace");
      save.type = "button";
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          const result = await fetch("/api/listings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ priceBcash: Number(price.value) })
          });
          const body = await result.json();
          if (!result.ok) throw new Error(body.error || "Could not save listing.");
          window.alert("Your marketplace listing is saved.");
          await loadProfile();
          await loadMarket();
        } catch (error) {
          window.alert(error.message || "Could not save listing.");
        } finally {
          save.disabled = false;
        }
      });
      actions.append(save);
      if (profile.listing) {
        const withdraw = node("button", "filter", "Withdraw listing");
        withdraw.type = "button";
        withdraw.addEventListener("click", async () => {
          if (!window.confirm("Remove your profile from the marketplace?")) return;
          withdraw.disabled = true;
          try {
            const result = await fetch("/api/listings/me", { method: "DELETE" });
            const body = await result.json();
            if (!result.ok) throw new Error(body.error || "Could not withdraw listing.");
            await loadProfile();
            await loadMarket();
          } catch (error) {
            window.alert(error.message || "Could not withdraw listing.");
          } finally {
            withdraw.disabled = false;
          }
        });
        actions.append(withdraw);
      }
      panel.append(title, popularity, label, price, help, actions);
    } catch {
      panel.replaceChildren(node("p", "", "Your profile could not be loaded. Please refresh the page."));
    }
  }
  loadMarket();
  loadProfile();
  loadWallet();
  document.querySelectorAll('[data-tab="profile"]').forEach(button => {
    button.addEventListener("click", loadProfile);
  });
})();