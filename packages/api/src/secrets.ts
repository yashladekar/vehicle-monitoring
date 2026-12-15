import { createHash, randomBytes } from "node:crypto";

/** 256 random bits, so a plain hash is enough to store it safely. */
export const newToken = (prefix = "") => prefix + randomBytes(32).toString("base64url");

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
