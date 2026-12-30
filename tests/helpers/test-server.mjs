// Servidor para os testes de interface: banco em memória com os dados da demonstração.
process.emitWarning = () => {};
const { createKanban } = await import('../../server/kanban.js');
const { createKanbanServer } = await import('../../server/app.js');
const { seed } = await import('../../scripts/exemplos.mjs');

const clock = { now: null };
const kanban = createKanban(':memory:', { now: () => clock.now ?? new Date() });
const ids = seed(kanban, clock);
const server = createKanbanServer({ kanban, rateLimit: { limit: 10_000, windowMs: 60_000 } });
server.listen(0, '127.0.0.1', () => {
  const c = ids.cards;
  console.log(`PORT=${server.address().port} BOARD=${ids.board} DARK=${c['Modo escuro']} PIX=${c['Pagamento com Pix']} TODO=${ids.columns.todo} DOING=${ids.columns.doing} REVIEW=${ids.columns.review} DONE=${ids.columns.done}`);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
