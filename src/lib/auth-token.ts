import { SignJWT, jwtVerify } from "jose";

export const SESSION_COOKIE = "lumintrack_session";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 days, in seconds

function getSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    throw new Error("AUTH_SECRET is not set. Copy .env.example to .env and fill it in.");
  }
  return new TextEncoder().encode(secret);
}

/** `pv` = a short stamp of the password hash at sign-in (see `passwordStamp`
 *  in session.ts): changing the password makes every older login stop working. */
export async function signSessionToken(userId: string, pv?: string): Promise<string> {
  return new SignJWT(pv ? { pv } : {})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE}s`)
    .sign(getSecret());
}

/** Returns the user id if the token is valid and unexpired, otherwise null. */
export async function verifySessionToken(token: string): Promise<string | null> {
  return (await readSessionToken(token))?.userId ?? null;
}

/** The token's user id plus its password stamp (absent on tokens issued before
 *  the stamp existed). */
export async function readSessionToken(
  token: string,
): Promise<{ userId: string; pv: string | null } | null> {
  try {
    // Pin the algorithm — without an allowlist jwtVerify accepts any alg the
    // header claims. Not currently exploitable (symmetric key rejects alg:none),
    // but defence-in-depth against algorithm-confusion.
    const { payload } = await jwtVerify(token, getSecret(), {
      algorithms: ["HS256"],
    });
    if (typeof payload.sub !== "string") return null;
    return { userId: payload.sub, pv: typeof payload.pv === "string" ? payload.pv : null };
  } catch {
    return null;
  }
}
