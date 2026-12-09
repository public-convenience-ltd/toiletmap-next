/**
 * Compares two strings in time that does not depend on where they first differ, so a
 * caller cannot find a secret one character at a time. Strings of different lengths are
 * unequal at once: the length is not the secret. (`crypto.subtle.timingSafeEqual` exists
 * in Workers but not in Node, where the tests run.)
 */
export const constantTimeEquals = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};
