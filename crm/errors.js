// Shared HTTP error type so every module (CRM, finance) throws the same class the router understands.
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = m => new HttpError(400, m);
module.exports = { HttpError, bad };
