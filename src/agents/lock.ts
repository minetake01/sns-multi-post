declare const exportFunction: <T>(run: T, scope: Window) => T;

/** Runs the work alone among all tabs of this origin. */
export async function exclusively<T>(name: string, work: () => Promise<T>): Promise<T> {
  const release = await acquire(name);
  try {
    return await work();
  } finally {
    release();
  }
}

export function acquire(name: string): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const hold = () => {
      let release = () => {};
      const held = new window.Promise<void>((done) => {
        release = done;
      });
      resolve(() => release());
      return held;
    };
    // Firefox may not read what a content script's own callback returns, and would drop the lock at once.
    navigator.locks
      .request(name, import.meta.env.FIREFOX ? exportFunction(hold, window) : hold)
      .catch(reject);
  });
}
