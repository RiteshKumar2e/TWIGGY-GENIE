/**
 * `p`'s value as `{ value }`, or `null` once `ms` has passed without an answer. The work itself is
 * not cancelled (a database query cannot be): it keeps running and a later rejection is swallowed.
 * A rejection within the budget is passed on. Used where a hung query must not freeze a live loop.
 */
export function within<T>(p: Promise<T>, ms: number): Promise<{ value: T } | null> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      resolve(null);
    }, ms);
    p.then(
      (value) => {
        if (late) return;
        clearTimeout(timer);
        resolve({ value });
      },
      (err) => {
        if (late) return;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
