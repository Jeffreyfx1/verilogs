/** Login, register and Google completion must not lose to an in-flight boot or tick. */
export function isSessionWrite(op: string) {
  return op === "login" || op === "register" || op === "completeGoogle";
}

export function claimRevision(rev: number) {
  const mine = rev + 1;
  return { mine, rev: mine };
}

/** A session write always wins. Anything that started before it finished is discarded. */
export function settleRevision(rev: number, mine: number, sticky: boolean) {
  if (!sticky) return { rev, adopt: mine === rev };
  return { rev: Math.max(rev, mine) + 1, adopt: true };
}
