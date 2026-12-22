/** Через сколько минут без касаний кошелёк снова спросит PIN. Хранится на этом телефоне. */
const KEY = 'auto_lock_min';
export const AUTO_LOCK_OPTIONS = [1, 5, 15, 30];

export function getAutoLockMin(): number {
  const v = Number(localStorage.getItem(KEY));
  return AUTO_LOCK_OPTIONS.includes(v) ? v : 5;
}
export function setAutoLockMin(v: number) {
  localStorage.setItem(KEY, String(v));
}
