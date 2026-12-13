# Original Restaurant City Integration

## Goal

Run the original Restaurant City 0.9.143a client in a browser first. Keep the existing Friends Market website, authentication, and APIs intact. Barracks branding, bCash, friend hiring, and other custom changes come later.

## Upstream projects

- Client source: https://github.com/Dippys/Restaurant-City-client
- Companion server: https://github.com/Dippys/Restaurant-City-Server

Keep upstream history and attribution. The client repository describes a 760x600, 25fps ActionScript 3 SWF. Its `game.swf` is code-only: it loads separate game, indoor, avatar, sound, and data assets. The companion server provides those assets, the Playfish binary RPC endpoints, PostgreSQL persistence, and a browser page using Ruffle.

## Important architecture decision

Do not copy only `game.swf` into this Vite app and call the game integrated. The client cannot play without its asset files and compatible RPC backend.

Run the companion server as a separate service first, with its own database and environment variables. Keep its static asset paths and binary RPC routes together. The Barracks Friends Market Express server remains the public entry point and can later reverse-proxy a dedicated game hostname/path after the original service is proven healthy.

## First playable milestone

1. Build and run the companion server independently using its documented Node.js 20+, Prisma, and PostgreSQL setup.
2. Verify its health/readiness endpoints and asset index.
3. Open its original `/game` launcher in a browser with Ruffle.
4. Verify login, a new restaurant, a save/reload, cooking, serving, and furniture placement.
5. Confirm the deployed client accepts the intended Barracks game hostname. The upstream README states the served client is domain-locked to `rc-reborn.uk` and localhost; do not bypass this by rewriting arbitrary SWF bytes. Review the documented source patch and rebuild from source for the Barracks host.
6. Only after the standalone game works, connect the existing Barracks Discord identity and shared account/session model.
7. Add bCash and friend recruitment later, through server-authoritative transactions. Never trust client-supplied balances or friend IDs.

## Deployment and data safety

- Use a separate development database for the Restaurant City service.
- Do not point it at the Friends Market database or reuse its tables.
- Keep all secrets in the hosting provider's environment variables; never commit `.env`.
- Do not change the existing Friends Market production service or the repository `main` branch during this integration.
- Do not merge or deploy the Barracks integration until the original game passes runtime tests.

## Current status

This file records the integration plan only. The original SWF, its external asset SWFs/data, Ruffle runtime, and companion RPC server have not yet been deployed into Barracks. A successful Vite build of the current Friends integration does not prove the original game works.
