import { createAuthClient } from "@neon/auth";

// This is the isolated development branch Auth URL. Override it with
// VITE_NEON_AUTH_URL when configuring another environment.
const authUrl = import.meta.env.VITE_NEON_AUTH_URL ||
  "https://ep-patient-shadow-biv7hakw.neonauth.c-5.ap-southeast-1.aws.neon.tech/restaurant_city/auth";

export const authClient = createAuthClient(authUrl);
