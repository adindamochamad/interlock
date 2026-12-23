// Server-side validation of WorkOS AuthKit access tokens.
// Convex fetches WorkOS' public JWKS and verifies the JWT on every
// authenticated function call — so identity is trusted server-side, not just
// WORKOS_CLIENT_ID is set as a Convex deployment env var.
declare const process: { env: Record<string, string | undefined> };
const clientId = process.env.WORKOS_CLIENT_ID;

export default {
  providers: [
    {
      type: "customJwt",
      issuer: "https://api.workos.com/",
      algorithm: "RS256",
      jwks: `https://api.workos.com/sso/jwks/${clientId}`,
      applicationID: clientId,
    },
    {
      type: "customJwt",
      issuer: `https://api.workos.com/user_management/${clientId}`,
      algorithm: "RS256",
      jwks: `https://api.workos.com/sso/jwks/${clientId}`,
    },
  ],
};
