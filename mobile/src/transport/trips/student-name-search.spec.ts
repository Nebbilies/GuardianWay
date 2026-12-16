import { expect, it } from 'vitest';

import { studentNameSearch } from './student-name-search';

it('matches names with or without Vietnamese diacritics', () => {
  expect(studentNameSearch('  NGUYEN   duc ')?.('Nguyễn Văn Đức')).toBe(true);
  expect(studentNameSearch('ĐỨC')?.('Nguyễn Văn Đức')).toBe(true);
  expect(studentNameSearch('Nguyên Linh')?.('Nguyễn Văn Đức')).toBe(false);
});

it('matches several words and numbers without requiring adjacent words', () => {
  expect(studentNameSearch('mau 40')?.('Học sinh mẫu lớp 40')).toBe(true);
  expect(studentNameSearch('mau 40')?.('Học sinh mẫu 14')).toBe(false);
});

it('leaves the full roster visible for blank input', () => {
  expect(studentNameSearch('  ')).toBeNull();
});
