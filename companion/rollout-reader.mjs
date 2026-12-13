// Codex appends JSON lines. Reuse a snapshot only across the same file,
// a complete newline and matching bytes at the previous end of the log.
const LIMIT = 16_000_000;
const OVERLAP = 256;

export async function readRolloutTail(handle, info, cached) {
  const prior = cached?.size;
  const append =
    cached?.suffix?.length &&
    cached.ino === info.ino &&
    cached.birth === info.birthtimeMs &&
    info.size > prior &&
    info.size - prior < LIMIT;
  const start = append ? prior - cached.suffix.length : Math.max(0, info.size - LIMIT);
  const bytes = Buffer.alloc(info.size - start);
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
  if (bytesRead !== bytes.length) throw Error('Transcript changed during read');
  if (append && !bytes.subarray(0, cached.suffix.length).equals(cached.suffix)) {
    return readRolloutTail(handle, info, null);
  }
  const skip = append ? cached.suffix.length : start ? bytes.indexOf(10) + 1 : 0;
  const suffix = bytes.at(-1) === 10 ? Buffer.from(bytes.subarray(-OVERLAP)) : null;
  return {
    append: Boolean(append),
    offset: start + skip,
    lines: bytes.toString('utf8', skip).split('\n'),
    checkpoint: { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino, birth: info.birthtimeMs, suffix },
  };
}
