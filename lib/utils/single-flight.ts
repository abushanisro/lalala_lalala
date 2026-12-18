export function createSingleFlight(): <T>(
  fn: () => Promise<T>,
) => Promise<T | undefined> {
  let inFlight = false;
  return async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (inFlight) return undefined;
    inFlight = true;
    try {
      return await fn();
    } finally {
      inFlight = false;
    }
  };
}
