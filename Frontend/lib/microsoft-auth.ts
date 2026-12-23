/**
 * "Continue with Microsoft", in the browser, without MSAL.
 *
 * The OAuth 2.0 authorization-code flow with PKCE, run in a popup against the
 * Microsoft identity platform (v2.0). The app registration is a
 * "Single-page application", which is what lets the browser redeem the code
 * itself (Microsoft allows the cross-origin token request for SPA redirect
 * URIs) with no client secret anywhere.
 *
 *   1. open a popup on Microsoft's authorize endpoint with a fresh state,
 *      nonce and PKCE challenge;
 *   2. Microsoft redirects the popup to /auth/microsoft/callback on this
 *      origin, which hands the query string back here and closes;
 *   3. check the state, redeem the code with the PKCE verifier, check the
 *      nonce in the ID token, and return the ID token.
 *
 * The API then verifies that ID token properly (signature, audience, issuer,
 * verified email) in Backend/src/modules/auth/microsoft.verifier.ts. Nothing
 * here is trusted by the server; these checks only stop a forged or replayed
 * response from being forwarded in the first place.
 */

const CLIENT_ID = process.env.NEXT_PUBLIC_MICROSOFT_CLIENT_ID ?? "";
// "common" admits work, school and personal accounts. A tenant id restricts
// the sign-in page to one organisation.
const TENANT = process.env.NEXT_PUBLIC_MICROSOFT_TENANT || "common";
const AUTHORITY = `https://login.microsoftonline.com/${encodeURIComponent(TENANT)}/oauth2/v2.0`;
const SCOPE = "openid profile email";

export const MICROSOFT_CALLBACK_PATH = "/auth/microsoft/callback";
/** The BroadcastChannel / postMessage tag the callback page answers on. */
export const MICROSOFT_AUTH_CHANNEL = "zoiko:microsoft-auth";

/** False until an Entra app is registered and its id is configured. */
export const microsoftSignInConfigured = CLIENT_ID.length > 0;

/** The person closed the popup or declined consent: not worth an error message. */
export class MicrosoftSignInCancelled extends Error {
  constructor() {
    super("Microsoft sign-in was cancelled.");
    this.name = "MicrosoftSignInCancelled";
  }
}

/** Long enough to sign in with a password and an authenticator prompt. */
const POPUP_TIMEOUT_MS = 5 * 60 * 1000;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(byteLength = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const json = decodeURIComponent(
      Array.from(atob(padded), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("")
    );
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function openCentredPopup(): Window | null {
  const width = 500;
  const height = 640;
  const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
  const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2.5);
  return window.open(
    "about:blank",
    "zoiko-microsoft-signin",
    `popup=yes,width=${width},height=${height},left=${Math.round(left)},top=${Math.round(top)}`
  );
}

/**
 * Waits for the callback page's query string. Listens on a BroadcastChannel
 * (same origin, needs no window.opener, so it survives Microsoft's pages
 * severing the opener) and on postMessage as a fallback.
 */
function awaitCallback(popup: Window): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(MICROSOFT_AUTH_CHANNEL) : null;
    let settled = false;

    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      channel?.close();
      window.removeEventListener("message", onMessage);
      window.clearInterval(closedPoll);
      window.clearTimeout(timeout);
      outcome();
    };

    const accept = (data: unknown) => {
      if (!data || typeof data !== "object") return;
      const message = data as { type?: unknown; search?: unknown };
      if (message.type !== MICROSOFT_AUTH_CHANNEL || typeof message.search !== "string") return;
      finish(() => resolve(new URLSearchParams(message.search as string)));
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      accept(event.data);
    };

    if (channel) channel.onmessage = (event) => accept(event.data);
    window.addEventListener("message", onMessage);

    // Closing the popup before it reports back is a cancellation. A short
    // grace period covers the callback's message racing its own close.
    const closedPoll = window.setInterval(() => {
      if (popup.closed) {
        window.clearInterval(closedPoll);
        window.setTimeout(() => finish(() => reject(new MicrosoftSignInCancelled())), 600);
      }
    }, 400);

    const timeout = window.setTimeout(() => {
      finish(() => reject(new Error("Microsoft sign-in timed out. Please try again.")));
      try {
        popup.close();
      } catch {
        /* already gone */
      }
    }, POPUP_TIMEOUT_MS);
  });
}

/**
 * Run the Microsoft sign-in popup and resolve with the ID token.
 *
 * Must be called straight from a click handler: the popup is opened before
 * the first await, or browsers block it.
 */
export async function signInWithMicrosoft(): Promise<string> {
  if (!microsoftSignInConfigured) {
    throw new Error("Microsoft sign-in is not configured.");
  }

  const popup = openCentredPopup();
  if (!popup) {
    throw new Error("Your browser blocked the Microsoft sign-in window. Allow pop-ups for this site and try again.");
  }

  const redirectUri = `${window.location.origin}${MICROSOFT_CALLBACK_PATH}`;
  const state = randomString();
  const nonce = randomString();
  const verifier = randomString(48);

  try {
    const challenge = await pkceChallenge(verifier);
    const authorize = new URL(`${AUTHORITY}/authorize`);
    authorize.search = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: "code",
      response_mode: "query",
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    popup.location.href = authorize.toString();
  } catch (error) {
    popup.close();
    throw error;
  }

  const params = await awaitCallback(popup);

  const errorCode = params.get("error");
  if (errorCode) {
    // access_denied is the person declining or backing out; say nothing.
    if (errorCode === "access_denied" || errorCode === "user_cancelled") throw new MicrosoftSignInCancelled();
    const description = params.get("error_description")?.split(/\r?\n/)[0];
    throw new Error(description ? `Microsoft sign-in failed: ${description}` : "Microsoft sign-in failed. Please try again.");
  }
  if (params.get("state") !== state) {
    throw new Error("Microsoft sign-in could not be verified. Please try again.");
  }
  const code = params.get("code");
  if (!code) throw new Error("Microsoft sign-in did not complete. Please try again.");

  const response = await fetch(`${AUTHORITY}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      scope: SCOPE,
    }),
  }).catch(() => null);

  if (!response) throw new Error("Could not reach Microsoft. Check your connection and try again.");
  const body = (await response.json().catch(() => ({}))) as { id_token?: string; error_description?: string };
  if (!response.ok || !body.id_token) {
    const description = body.error_description?.split(/\r?\n/)[0];
    throw new Error(description ? `Microsoft sign-in failed: ${description}` : "Microsoft sign-in failed. Please try again.");
  }

  const claims = decodeJwtPayload(body.id_token);
  if (!claims || claims.nonce !== nonce) {
    throw new Error("Microsoft sign-in could not be verified. Please try again.");
  }

  return body.id_token;
}
