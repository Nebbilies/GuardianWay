function normalizeName(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd');
}

export function studentNameSearch(query: string) {
  const terms = normalizeName(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return null;

  return (name: string) => {
    const normalized = normalizeName(name);
    return terms.every((term) => normalized.includes(term));
  };
}
