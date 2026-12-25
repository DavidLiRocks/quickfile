import { expect, it } from 'vitest';
import { historyTimeFormatter } from '../../src/ui/document-history-popup';

const now = new Date(2026, 11, 17, 12).getTime();
const minute = 60_000, hour = 60 * minute, day = 24 * hour;

it('uses completed minutes, hours and days until exactly one week has passed', () => {
  const format = historyTimeFormatter('zh-Hans', now, '刚刚');
  expect(format(now + minute)).toBe('刚刚');
  expect(format(now - minute + 1)).toBe('刚刚');
  expect(format(now - minute)).toBe('1分钟前');
  expect(format(now - hour + 1)).toBe('59分钟前');
  expect(format(now - hour)).toBe('1小时前');
  expect(format(now - day + 1)).toBe('23小时前');
  expect(format(now - day)).toBe('1天前');
  expect(format(now - 7 * day + 1)).toBe('6天前');
  expect(format(now - 7 * day)).toBe('12月10日');
  expect(format(new Date(2025, 11, 10).getTime())).toBe('2025/12/10');
});

it('keeps recent dates relative across New Year and uses the selected locale', () => {
  const format = historyTimeFormatter('en', new Date(2027, 0, 2, 12).getTime(), 'Just now');
  expect(format(new Date(2026, 11, 31, 12).getTime())).toBe('2 days ago');
  expect(format(new Date(2026, 11, 25, 12).getTime())).toBe('12/25/26');
});
