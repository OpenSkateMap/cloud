// Deny by default (test/contract.test.ts). Adding an operation is a security decision: say why next to it.
export const PUBLIC_OPERATIONS = new Set([
  // Liveness only; reveals nothing but "ok".
  "getHealth",
  // Exchanges an Apple identity token for a session; AUTH_LIMITER caps it per address.
  "signInWithApple",
  // Exchanges a Google ID token for a session; AUTH_LIMITER caps it per address.
  "signInWithGoogle",
  // Mails a code; answered the same for any address, capped per address (AUTH_LIMITER) and per email (OUTREACH_LIMITER).
  "requestEmailSignInCode",
  // Exchanges a mailed code for a session; five tries a code, AUTH_LIMITER per address.
  "signInWithEmail",
  // Apple's notices that someone stopped using Sign in with Apple for us; only a JWT Apple signed for our apps counts.
  "receiveAppleNotification",
  // A shared spot link's preview: name, kind, city and cover only (`SpotCardSchema` is strict).
  "getSpotCard",
  // Every city's name and boundary, open data under the ODbL; read from `city` alone, never stored places or submissions.
  "getCityBoundaries",
  // The website's city pages and map: published public spots' name, kind, cover, point and obstacles only, as the
  // anonymous MCP tools already answer (`CityGuideSpotSchema` and `SpotPinSchema` are strict).
  "getCityGuides",
  "getCityGuide",
  "getSpotPins",
]);
