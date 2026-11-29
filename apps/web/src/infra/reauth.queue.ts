interface Waiter {
  resolve: (password: string | undefined) => void;
  reject: (error: unknown) => void;
}

export function createReauthQueue() {
  let waiters: Waiter[] = [];
  return {
    wait() {
      return new Promise<string | undefined>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    finish(error?: unknown, password?: string) {
      const current = waiters;
      waiters = [];
      for (const waiter of current) {
        if (error === undefined) {
          waiter.resolve(password);
        } else {
          waiter.reject(error);
        }
      }
    },
  };
}

export function cancelledReauth() {
  return new DOMException(undefined, "AbortError");
}
