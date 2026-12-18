const TECHNICAL = /relation |column |syntax error|violates |duplicate key|ECONN|password authentication|permission denied|JWT|stack|at Object\.|invalid input syntax|does not exist/i;

export function publicErrorMessage(error, fallback = "Erreur serveur") {
  const status = Number(error?.status || error?.statusCode || 500);
  const message = String(error?.message || "").trim();
  if (status >= 500 || !message || message.length > 240 || TECHNICAL.test(message)) {
    return fallback;
  }
  return message;
}
