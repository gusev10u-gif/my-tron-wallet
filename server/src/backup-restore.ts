/**
 * Расшифровать резервную копию: node dist/backup-restore.js <файл.wbk> <куда.db>
 * Пароль берётся из BACKUP_PASSWORD (.env или переменная окружения).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { decryptBackup } from './backup.js';

for (const p of ['.env', '../.env']) if (existsSync(p)) { process.loadEnvFile(p); break; }
const [src, dst] = process.argv.slice(2);
const password = process.env.BACKUP_PASSWORD;
if (!src || !dst || !password) {
  console.error('Использование: BACKUP_PASSWORD=… node dist/backup-restore.js <файл.wbk> <куда.db>');
  process.exit(1);
}
if (existsSync(dst)) {
  console.error(`Файл ${dst} уже существует. Укажите другое имя, чтобы не затереть рабочую базу.`);
  process.exit(1);
}
try {
  writeFileSync(dst, decryptBackup(readFileSync(src), password), { mode: 0o600 });
  console.log(`Готово: ${dst}`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
