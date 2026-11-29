interface PollState<T> {
  state: { status: "pending" | "error" | "success"; data: T | undefined };
}

export function pollUntil<T>(isDone: (data: T) => boolean, intervalMs: number) {
  return (query: PollState<T>): number | false =>
    query.state.status === "error" || (query.state.data !== undefined && isDone(query.state.data)) ? false : intervalMs;
}

interface ListPollState<T> {
  state: { status: "pending" | "error" | "success"; data: { pages: { data: T[] }[] } | undefined };
}

export function pollWhileAny<T>(isActive: (item: T) => boolean, intervalMs: number) {
  return (query: ListPollState<T>): number | false =>
    query.state.status !== "error" && query.state.data?.pages.some((page) => page.data.some(isActive))
      ? intervalMs
      : false;
}

export function pollUnlessError(intervalMs: number) {
  return (query: { state: { status: "pending" | "error" | "success" } }): number | false =>
    query.state.status === "error" ? false : intervalMs;
}
