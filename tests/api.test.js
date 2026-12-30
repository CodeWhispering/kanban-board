import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKanban } from '../server/kanban.js';
import { createKanbanServer } from '../server/app.js';
import { seed } from '../scripts/exemplos.mjs';

process.emitWarning = () => {};
const KEY = 'chave-de-teste-kanban-1';
let server, base, ids;
const call = async (method, path, { body, key = KEY, who, raw } = {}) => {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (who) headers['X-Pessoa'] = encodeURIComponent(who);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  if (raw) return res;
  return { status: res.status, body: await res.json() };
};
beforeAll(async () => {
  const clock = { now: null };
  const k = createKanban(':memory:', { now: () => clock.now ?? new Date('2026-12-10T13:00:00Z') });
  ids = seed(k, clock, new Date('2026-12-10T13:00:00Z'));
  server = createKanbanServer({ kanban: k, apiKey: KEY, rateLimit: { limit: 10_000, windowMs: 60_000 } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

describe('API', () => {
  it('exige a chave e informa no /config', async () => {
    expect((await call('GET', '/api/quadros', { key: '' })).status).toBe(401);
    expect((await call('GET', '/api/quadros', { key: 'errada-errada-errada' })).body.error.code).toBe('invalid_key');
    expect((await call('GET', '/api/config')).body).toMatchObject({ keyRequired: true, today: '2026-12-10' });
  });

  it('quadro completo, mover com WIP (409) e autor pelo cabeçalho X-Pessoa (com acento)', async () => {
    const board = (await call('GET', `/api/quadros/${ids.board}`)).body;
    expect(board.columns.map((c) => `${c.name}:${c.count}`)).toEqual(['A fazer:5', 'Fazendo:3', 'Revisão:2', 'Concluído:4']);
    const dark = ids.cards['Modo escuro'];
    const blocked = await call('POST', `/api/cartoes/${dark}/mover`, { body: { columnId: ids.columns.doing } });
    expect([blocked.status, blocked.body.error.code]).toEqual([409, 'wip_limit']);
    const ok = await call('POST', `/api/cartoes/${dark}/mover`, { body: { columnId: ids.columns.done }, who: 'Conceição Araújo' });
    expect(ok.body.columnId).toBe(ids.columns.done);
    const feed = (await call('GET', `/api/quadros/${ids.board}/atividade?limite=1`)).body;
    expect(`${feed[0].actor}: ${feed[0].text}`).toBe('Conceição Araújo: moveu “Modo escuro” de “A fazer” para “Concluído”');
    const rev = (await call('GET', `/api/quadros/${ids.board}/revisao`)).body.revision;
    expect(rev).toBeGreaterThan(board.board.revision);
  });

  it('PATCH com versão antiga dá 409; 422 traz o campo; 404 para cartão inexistente', async () => {
    const id = ids.cards['Pagamento com Pix'];
    const card = (await call('GET', `/api/cartoes/${id}`)).body;
    expect(card.items.map((i) => i.text)).toEqual(['Gerar QR Code', 'Confirmar pagamento', 'Estorno']);
    await call('PATCH', `/api/cartoes/${id}`, { body: { version: card.version, title: 'Pix (QR Code)' } });
    const stale = await call('PATCH', `/api/cartoes/${id}`, { body: { version: card.version, title: 'outra coisa' } });
    expect([stale.status, stale.body.error.details.card.title]).toEqual([409, 'Pix (QR Code)']);
    const bad = await call('PATCH', `/api/cartoes/${id}`, { body: { version: stale.body.error.details.card.version, title: '' } });
    expect(bad.body.error.details.title).toBeTruthy();
    expect((await call('GET', '/api/cartoes/99999')).status).toBe(404);
  });

  it('exporta como anexo .json e importa de volta como quadro novo', async () => {
    const res = await call('GET', `/api/quadros/${ids.board}/exportar`, { raw: true });
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="kanban-lancamento-do-app.json"');
    const data = await res.json();
    const imported = await call('POST', '/api/quadros/importar', { body: data });
    expect([imported.status, imported.body.board.name, imported.body.cards.length]).toEqual([201, 'Lançamento do app', 14]);
    expect((await call('POST', '/api/quadros/importar', { body: '{"format":"kanban-board","version":2}' })).body.error.code).toBe('invalid_import');
  });

  it('apagar coluna com cartões pede destino; com ?destino move tudo', async () => {
    const created = (await call('POST', '/api/quadros', { body: { name: 'Temporário' } })).body;
    const [a, b] = created.columns;
    await call('POST', `/api/quadros/${created.board.id}/cartoes`, { body: { columnId: a.id, title: 'item' } });
    expect((await call('DELETE', `/api/colunas/${a.id}`)).body.error.code).toBe('column_not_empty');
    expect((await call('DELETE', `/api/colunas/${a.id}?destino=${b.id}`)).body.moved).toBe(1);
  });
});
