# Barracks Restaurant City

This is the Restaurant City game integrated into the Barracks Friends Market development branch as the Restaurant City section of **Barracks Restaurant Friends**.

## Build

From the repository root:

```bash
npm install
npm run build:restaurant-city
```

The Vite build is written to `public/restaurant-city` and is served by the existing Express static server at `/restaurant-city/`.

## Current integration boundaries

- The existing Friends Market homepage, API, database and routes remain in place.
- Restaurant City keeps its existing local browser save format.
- Discord sign-in uses the dedicated Restaurant City Neon Auth development configuration.
- Market login and Restaurant City login are not yet a unified identity session.
- Discord friends discovery, cloud save APIs and bCash recruitment are not enabled here.
- Friend hiring remains planned; regular NPC chefs and waiters continue to use Restaurant Coins.
- Real bCash debits are disabled until a trusted Barracks-Bot server integration is implemented and tested.
- Do not deploy this development branch until the combined experience is tested and approved.
