/**
 * Auth0's answer to an authorization-code exchange (`POST /oauth/token`), as both sign-in
 * callbacks read it. A separate entry point (`@toiletmap/auth/token-response`) so that
 * importing the token verifier does not pull zod in.
 */
import * as z from "zod";

/**
 * The two tokens the callbacks verify and store; other fields (`expires_in`, `scope`,
 * `token_type`) are dropped. The body holds credentials: never log it, a parsed value or a
 * failed parse's message. Issue paths (`id_token`) are safe.
 */
export const auth0TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  id_token: z.string().min(1),
});
