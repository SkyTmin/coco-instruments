import type { Person } from '@/types';

/**
 * Порядок людей в быстрой записи (v2.177): избранные первыми, дальше — с кем
 * недавно что-то записывали (`updatedAt`), поиск — по любой части имени без
 * учёта регистра и «ё».
 */
export function quickPeopleOrder(people: Person[], query: string): Person[] {
  const norm = (s: string) => s.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').trim();
  const q = norm(query);
  return people
    .filter((p) => !q || norm(p.name).includes(q))
    .slice()
    .sort(
      (a, b) =>
        Number(b.favorite) - Number(a.favorite) ||
        b.updatedAt - a.updatedAt ||
        a.name.localeCompare(b.name, 'ru'),
    );
}
