# Barracks Restaurant City

This is the Restaurant City game integrated into the Barracks Friends Market development branch as the Restaurant City section of **Barracks Restaurant Friends**.

## Build

From the repository root:

```bash
npm install
npm run build:restaurant-city
```

The Vite build is written to `public/restaurant-city` and is served by the existing Express server at `/restaurant-city/`.

## Current integration

- The existing Friends Market homepage, API, database and routes remain in place.
- Restaurant City checks the existing Barracks website session through `GET /api/me`. Website sign-in uses the existing Discord OAuth flow and returns to the game.
- Authenticated cloud-save endpoints are implemented in the existing server. Save ownership is derived from the signed-in session; browser-local saves remain as a fallback.
- The Discord Embedded App SDK flow requests `identify` and the approved Social SDK `relationships.read` scope.
- Inside Discord, `getRelationships()` is used to display only relationships with type Friend. Blocked users and pending requests are not displayed. Friend data is read directly from Discord and is not sent to the game server.
- The older server endpoint that accepted friend IDs supplied by the browser has been removed.
- Friend invitations are implemented for Chef and Waiter roles. Only the Discord account addressed by an invitation can accept or decline it; invitations expire after seven days, duplicate pending invitations are blocked, and sending is rate-limited.
- Accepting an invitation records consent only. It does not add staff or charge bCash. Actual recruitment and payments remain disabled until the secure server-side hiring flow is implemented.
- NPC chefs and waiters continue to use Restaurant Coins. Real bCash debits remain disabled.

## Testing and release

The integration branch has a passing client build from earlier commits; the latest Social SDK changes still require a successful build and runtime testing inside Discord. Website authentication, Activity authorization, friends access, invitation delivery and acceptance across two accounts, cloud-save restore, and gameplay must be tested before release. Do not deploy this branch to production until those tests pass and the user approves.
