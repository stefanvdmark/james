import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.js";

/** Same-origin plus explicitly configured origins. Requests without an Origin header are rejected. */
export function originAllowed(req: FastifyRequest, config: Config): boolean {
  const origin = req.headers.origin;
  if (!origin || origin === "null") return false;
  let o: string;
  try {
    o = new URL(origin).origin;
  } catch {
    return false;
  }
  if (config.allowedOrigins.includes(o)) return true;
  try {
    // Normalise (e.g. drop default ports) before comparing with the request's own origin.
    return o === new URL(`${req.protocol}://${req.host}`).origin;
  } catch {
    return false;
  }
}

export function cookieSecure(req: FastifyRequest, config: Config): boolean {
  if (config.cookieSecure === "auto") return req.protocol === "https";
  return config.cookieSecure;
}

/** `imgOrigins`: extra origins for images (the journal CMS media host). */
export function securityHeaders(req: FastifyRequest, reply: FastifyReply, imgOrigins: string[] = []): void {
  const wsSelf = `${req.protocol === "https" ? "wss" : "ws"}://${req.host}`;
  reply.header(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      ["img-src 'self' data:", ...imgOrigins].join(" "),
      "font-src 'self'",
      `connect-src 'self' ${wsSelf}`,
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
  );
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
  reply.header("Cross-Origin-Opener-Policy", "same-origin");
}

export function apiError(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}
