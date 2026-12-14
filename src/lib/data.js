import cities from '../data/cities.json';
import subsidies from '../data/subsidies.json';
import national from '../data/national.json';
import equipment from '../data/equipment.json';
import affiliates from '../data/affiliates.json';

// 人が確認済み（verified: true）のデータだけをサイトに出す
export const verifiedSubsidies = subsidies.filter((s) => s.verified);
export const verifiedNational = national.filter((n) => n.verified);
export { cities, equipment, affiliates };

export function cityBySlug(slug) {
  return cities.find((c) => c.slug === slug);
}
export function subsidiesForCity(slug) {
  return verifiedSubsidies.filter((s) => s.city === slug);
}
export const citiesWithData = cities.filter((c) => subsidiesForCity(c.slug).length > 0);

export function todayJST() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}
