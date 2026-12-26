// Byte-for-byte reproduction of the 1 MiB dense reader workload (Run01).
export function denseMarkdown(): string {
  const paragraph = 'This report describes the proposed change and its verification. Verify **the result** before shipping. 检查输入与输出。\n\n';
  const body = paragraph.repeat(4) + '- First item with a [link](#stress-test)\n- Second item to review.\n\n';
  const start = '# Stress test\n\nInitialBlock0001Run01\n\n', end = '\n\nEndBlock';
  const bytes = new TextEncoder();
  let text = start, remaining = 1024 * 1024 - bytes.encode(start + end).length;
  for (let i = 1; ; i++) {
    const section = `## Section ${i}\n\n${body}`, size = bytes.encode(section).length;
    if (size > remaining) return text + 'R'.repeat(remaining) + end;
    text += section;
    remaining -= size;
  }
}
