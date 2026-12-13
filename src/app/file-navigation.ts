/** Per-window file visits. Store only live document IDs, never paths or registrations. */
export class FileNavigation {
  private previous: string[] = [];
  private next: string[] = [];
  private current: string | null = null;

  target(direction: -1 | 1): string | undefined {
    return (direction === -1 ? this.previous : this.next).at(-1);
  }

  visit(id: string | null): void {
    if (id === this.current) return;
    if (this.current) {
      this.previous.push(this.current);
      if (this.previous.length > 100) this.previous.shift();
      this.next.length = 0;
    }
    this.current = id;
    this.skipCurrent();
  }

  /** Called only after composition/fullscreen guards have allowed activation. */
  move(direction: -1 | 1): void {
    const from = direction === -1 ? this.previous : this.next;
    const to = direction === -1 ? this.next : this.previous;
    if (!from.length || !this.current) return;
    to.push(this.current);
    this.current = from.pop()!;
    this.skipCurrent();
  }

  replace(id: string, replacement: string | null): void {
    const update = (ids: string[]) => replacement
      ? ids.map(value => value === id ? replacement : value)
      : ids.filter(value => value !== id);
    this.previous = update(this.previous);
    this.next = update(this.next);
    if (this.current === id) this.current = replacement;
    this.skipCurrent();
  }

  private skipCurrent(): void {
    // Removing or merging a file can leave consecutive visits to the same file.
    for (const stack of [this.previous, this.next]) {
      while (stack.at(-1) === this.current) stack.pop();
    }
  }
}
