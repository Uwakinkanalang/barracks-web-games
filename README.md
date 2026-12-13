# Barracks Restaurant Friends

A combined browser-game platform bringing together Barracks Friends Market and Barracks Restaurant City.

## Games

- **Friends Market** — preserves the existing market website, API, player accounts and games.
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

- Restaurant City source is included under `restaurant-city/` and is built as a separate client bundle.
- The existing Friends Market root page and Express server are retained.
- Restaurant City checks the existing Barracks session through `GET /api/me`; its website sign-in button uses the existing Discord OAuth route and returns to `/restaurant-city/`.
- Authenticated cloud-save endpoints are implemented at `GET /api/restaurant-city/save` and `PUT /api/restaurant-city/save`. The server derives the save owner from the signed-in session. Browser-local saves remain available as a fallback.
- The Discord Embedded App SDK connection flow is present and requests the basic `identify` scope. The Activity still needs Discord Developer Portal configuration and an end-to-end test inside Discord.
- Real Discord friend discovery is not enabled. It requires approved Social SDK access and the `relationships.read` permission.
- The friend-hiring UI is informational/locked until Discord friend eligibility can be verified securely.
- NPC chefs and waiters continue to use Restaurant Coins.
- Recruiting Discord friends as Chefs or Waiters may use bCash only after a trusted, server-side Barracks-Bot transaction integration is implemented and tested. No real bCash transactions are enabled.

## Verification still required

The development branch has a passing GitHub Actions build. Runtime testing is still required for website login, Discord Activity authorization, cloud-save creation/restoration, and actual gameplay on a running development environment.

## Release safety

This is a development integration branch. Do not merge or deploy until runtime testing is complete and the user approves. The existing production Friends Market service and `main` branch must remain untouched until then.
