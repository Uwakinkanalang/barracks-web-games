# Barracks Restaurant Friends

A combined browser-game platform bringing together Barracks Friends Market and Barracks Restaurant City.

## Games

- **Friends Market** — keeps the existing market website, API, accounts and games.
- **Restaurant City** — build and decorate a restaurant, welcome guests, cook meals, serve customers, complete goals and hire NPC staff.

## Local development

Install dependencies and build the Restaurant City client:

```bash
npm install
npm run build
npm start
```

The existing Express server serves Friends Market from the site root. The Restaurant City client is built into `public/restaurant-city` and served at `/restaurant-city/`.

## Integration status

- The Restaurant City React/Vite client source is included under `restaurant-city/`.
- The existing Friends Market root site and Express server are preserved.
- Restaurant City currently keeps its existing browser-local save format.
- Discord sign-in is configured against the isolated Restaurant City Neon development Auth branch; the complete sign-in flow still needs end-to-end testing from the combined site origin.
- Friends Market and Restaurant City do not yet share one authenticated session.
- Live Discord friends discovery and cloud saves are not enabled.
- NPC chefs and waiters continue to use Restaurant Coins.
- Recruiting Discord friends as Chefs or Waiters will use bCash only after a secure Barracks-Bot server integration is built and tested.
- Real bCash transactions remain disabled.

## Release safety

This is a development integration branch. Do not deploy until the combined site, routes, login, saves, and gameplay have been tested. The existing production Friends Market service and main branch are not changed by this work.
