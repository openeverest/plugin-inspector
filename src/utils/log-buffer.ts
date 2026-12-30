// Kubelet's fixed-width timestamp and the space before the message.
const TIMESTAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)) ?/;

/**
 * Collects timestamped log lines, keeping only the newest ones, and remembers
 * where it got to so a new connection can carry on without gaps or duplicates.
 */
export class LogBuffer {
  private lines: string[] = [];
  private size = 0;
  private partial = '';
  private lastTime?: string;
  private skipUpTo?: string;

  constructor(
    private readonly maxLines: number,
    private readonly maxChars: number
  ) {}

  /** Time of the newest line, to continue from. */
  get resumeFrom() {
    return this.lastTime;
  }

  get text() {
    return this.lines.length > 0 ? `${this.lines.join('\n')}\n` : '';
  }

  /** Call before each connection: its first lines may repeat the last ones. */
  startStream() {
    this.partial = '';
    this.skipUpTo = this.lastTime;
  }

  /** Adds a chunk and returns whether it held new lines. */
  push(chunk: string) {
    const parts = (this.partial + chunk).split('\n');
    this.partial = parts.pop() ?? '';
    return this.add(parts);
  }

  /** The stream ended, so a line without a newline is complete too. */
  endStream() {
    const rest = this.partial;
    this.partial = '';
    return rest !== '' && this.add([rest]);
  }

  private add(rawLines: string[]) {
    let added = false;
    rawLines.forEach((raw) => {
      const time = TIMESTAMP.exec(raw);
      if (time) {
        if (this.skipUpTo !== undefined && time[1] <= this.skipUpTo) {
          return;
        }
        // stdout and stderr can be slightly out of order, so only skip the repeated start.
        this.skipUpTo = undefined;
        if (this.lastTime === undefined || time[1] > this.lastTime) {
          this.lastTime = time[1];
        }
      }
      const line = time ? raw.slice(time[0].length) : raw;
      this.lines.push(line);
      this.size += line.length + 1;
      added = true;
    });
    this.trim();
    return added;
  }

  private trim() {
    let drop = Math.max(0, this.lines.length - this.maxLines);
    for (let i = 0; i < drop; i++) {
      this.size -= this.lines[i].length + 1;
    }
    while (this.size > this.maxChars && drop < this.lines.length - 1) {
      this.size -= this.lines[drop].length + 1;
      drop++;
    }
    if (drop > 0) {
      this.lines = this.lines.slice(drop);
    }
  }
}
