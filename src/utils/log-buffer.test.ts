import { describe, expect, it } from 'vitest';
import { LogBuffer } from './log-buffer';

const at = (second: number, message: string) =>
  `2026-01-02T03:04:0${second}.000000000Z ${message}\n`;

describe('LogBuffer', () => {
  it('strips timestamps and joins lines split across chunks', () => {
    const buffer = new LogBuffer(10, 1000);
    const chunk = at(1, 'one') + at(2, '  two');

    buffer.push(chunk.slice(0, 40));
    buffer.push(chunk.slice(40));

    expect(buffer.text).toBe('one\n  two\n');
  });

  it('continues a new stream without gaps or duplicates', () => {
    const buffer = new LogBuffer(10, 1000);
    buffer.push(at(1, 'one') + at(2, 'two'));
    expect(buffer.resumeFrom).toBe('2026-01-02T03:04:02.000000000Z');

    buffer.startStream();
    expect(buffer.push(at(1, 'one') + at(2, 'two'))).toBe(false);
    expect(buffer.push(at(3, 'three'))).toBe(true);

    expect(buffer.text).toBe('one\ntwo\nthree\n');
  });

  it('keeps out-of-order lines, before and after continuing', () => {
    const buffer = new LogBuffer(10, 1000);
    buffer.push(at(2, 'stdout') + at(1, 'stderr'));

    buffer.startStream();
    buffer.push(at(2, 'stdout') + at(1, 'stderr') + at(5, 'stdout 2') + at(4, 'stderr 2'));
    buffer.push(at(2, 'late'));

    expect(buffer.text).toBe('stdout\nstderr\nstdout 2\nstderr 2\nlate\n');
  });

  it('drops the oldest lines beyond either cap', () => {
    const byLines = new LogBuffer(2, 1000);
    byLines.push(at(1, 'a') + at(2, 'b') + at(3, 'c'));
    expect(byLines.text).toBe('b\nc\n');

    const byChars = new LogBuffer(10, 8);
    byChars.push(at(1, 'aaaa') + at(2, 'bbb') + at(3, 'ccc'));
    expect(byChars.text).toBe('bbb\nccc\n');
  });

  it('keeps a last line that has no newline', () => {
    const buffer = new LogBuffer(10, 1000);
    buffer.push(at(1, 'panic').trimEnd());
    expect(buffer.text).toBe('');
    expect(buffer.endStream()).toBe(true);
    expect(buffer.text).toBe('panic\n');
  });
});
