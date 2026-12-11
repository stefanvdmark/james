/**
 * The VNC password lives only in this module's memory for the lifetime of the
 * page, so a reconnect does not ask again. It is never written to storage, a
 * URL, a cookie or a log, and is sent only inside the RFB handshake (where VNC
 * authentication is a challenge-response computed in the browser).
 */
let password: string | null = null;

export const vncSecret = {
  get: () => password,
  set: (p: string) => {
    password = p;
  },
  clear: () => {
    password = null;
  },
};

export function vncUrl(): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/api/v1/vnc`;
}

/** X11 keysyms for the on-screen key pad. */
export const KEYSYM = {
  Escape: 0xff1b,
  Tab: 0xff09,
  Return: 0xff0d,
  BackSpace: 0xff08,
  Left: 0xff51,
  Up: 0xff52,
  Right: 0xff53,
  Down: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  F11: 0xffc8,
  plus: 0x002b,
  minus: 0x002d,
  space: 0x0020,
} as const;

/** Keysym for a printable character (Latin-1 maps 1:1; other Unicode uses 0x01000000 + code point). */
export function keysymFor(ch: string): number {
  const cp = ch.codePointAt(0)!;
  return cp < 0x100 ? cp : 0x01000000 + cp;
}
