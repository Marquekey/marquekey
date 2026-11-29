export async function inBatches(size: number, step: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const done = await step();
    total += done;
    if (done < size) {
      return total;
    }
  }
}
