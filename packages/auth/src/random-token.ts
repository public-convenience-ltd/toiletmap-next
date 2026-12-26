/** `bytes` random bytes as lower-case hex: OAuth `state` and nonces, and CSP script nonces. */
export const randomToken = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
