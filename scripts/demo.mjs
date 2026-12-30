// Demonstração: banco em memória com quadros, colunas e cartões de exemplo. npm run build && npm run demo
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));
const { createKanban } = await import('../server/kanban.js');
const { createKanbanServer } = await import('../server/app.js');
const { seed } = await import('./exemplos.mjs');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--porta');
const port = Number(i >= 0 ? process.argv[i + 1] : 3043);
const clock = { now: null };
const kanban = createKanban(':memory:', { now: () => clock.now ?? new Date() });
const ids = seed(kanban, clock);
const dist = resolve(root, 'dist');
const server = createKanbanServer({ kanban, staticDir: existsSync(dist) ? dist : null, rateLimit: { limit: 3000, windowMs: 60_000 } });
server.listen(port, '127.0.0.1', () => {
  console.log(`Demonstração em http://127.0.0.1:${port} — dados de exemplo, apagados ao sair`);
  process.send?.({ ready: true, port, ids });
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
