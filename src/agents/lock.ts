/**
 * Runs the work alone among all tabs of this origin. The callback hands the browser a promise made by
 * the page's own constructor, because Firefox forbids it to touch one from a content script.
 */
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
    navigator.locks
      .request(name, () => {
        let release = () => {};
        const held = new window.Promise<void>((done) => {
          release = done;
        });
        resolve(() => release());
        return held;
      })
      .catch(reject);
  });
}
