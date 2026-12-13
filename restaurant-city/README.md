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
- The Discord Embedded App SDK connection flow is present for launching inside Discord, but it still needs Developer Portal setup and end-to-end testing in the Discord client.
- The current Activity authorization asks for `identify` only. It does not yet request or read Discord relationships.
- Discord friend discovery and friend hiring remain locked until Social SDK access is approved and friend eligibility can be securely verified.
- NPC chefs and waiters continue to use Restaurant Coins.
- Real bCash debits are disabled until a trusted Barracks-Bot server integration is implemented and tested.

## Testing and release

The integration branch has a passing client build. Website authentication, Activity authorization, cloud-save restore, and gameplay still require runtime testing. Do not deploy this branch to production until those tests pass and the user approves.
