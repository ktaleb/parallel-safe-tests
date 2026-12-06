// Every message pst prints goes through here, so no password ever reaches a
// terminal or a log: URL passwords (scheme://user:secret@host) and libpq
// key=value passwords (password=secret) are replaced with ***.

const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]*:)([^@\s/]*)@/gi;
const KV_PASSWORD = /(\bpassword\s*=\s*)('[^']*'|\S+)/gi;

/** @param {unknown} text */
export function redact(text) {
  return String(text).replace(URL_PASSWORD, '$1***@').replace(KV_PASSWORD, '$1***');
}

export class PstError extends Error {
  /** @param {string} message @param {{ code?: string, exitCode?: number, hint?: string }} [opts] */
  constructor(message, opts = {}) {
    super(redact(message));
    this.name = 'PstError';
    this.code = opts.code ?? 'PST_ERROR';
    this.exitCode = opts.exitCode ?? 1;
    this.hint = opts.hint ? redact(opts.hint) : undefined;
  }
}

let quiet = false;
export function setQuiet(q) { quiet = q; }

/** One line to stderr, redacted. */
export function log(message) {
  if (!quiet) process.stderr.write(`pst: ${redact(message)}\n`);
}

/** One line to stderr, redacted, even when quiet. */
export function warn(message) {
  process.stderr.write(`pst: ${redact(message)}\n`);
}
