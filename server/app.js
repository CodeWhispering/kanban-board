/**
 * API do Kanban. Com API_KEY definida, toda rota exige o cabeçalho X-Api-Key.
 * O cabeçalho opcional X-Pessoa (nome, codificado com encodeURIComponent) aparece no histórico.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError, createHttpServer, createRouter, intParam, readJson, sendJson } from './http.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();

export function createKanbanServer({ kanban, apiKey = '', staticDir = null, corsOrigins = [], rateLimit = { limit: 600, windowMs: 60_000 } }) {
  const expected = apiKey ? digest(apiKey) : null;
  const guard = (handler) => async (ctx) => {
    if (expected) {
      const given = ctx.req.headers['x-api-key'];
      if (!given) throw new HttpError(401, 'missing_key', 'Informe a chave de acesso (cabeçalho X-Api-Key).');
      if (!timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'invalid_key', 'Chave de acesso inválida.');
    }
    let actor = null;
    const raw = ctx.req.headers['x-pessoa'];
    if (raw) {
      try {
        actor = decodeURIComponent(String(raw)).trim().slice(0, 60) || null;
      } catch {
        actor = null;
      }
    }
    return handler({ ...ctx, actor });
  };
  const json = (status, fn) => guard(async (ctx) => sendJson(ctx.res, status, await fn(ctx)));
  const body = (fn) => async (ctx) => fn({ ...ctx, body: await readJson(ctx.req, { limit: 64 * 1024 }) });

  const router = createRouter()
    .get('/api/config', json(200, () => ({ colors: kanban.COLORS, limits: kanban.LIMITS, today: kanban.today(), keyRequired: Boolean(expected) })))
    .get('/api/quadros', json(200, () => kanban.boards()))
    .post('/api/quadros', json(201, body(({ body: b }) => kanban.createBoard({ name: b.name }))))
    .post(
      '/api/quadros/importar',
      guard(async ({ req, res }) => sendJson(res, 201, kanban.importBoard(await readJson(req, { limit: 2 * 1024 * 1024 })))),
    )
    .get('/api/quadros/:id', json(200, ({ params }) => kanban.board(params.id)))
    .get('/api/quadros/:id/revisao', json(200, ({ params }) => kanban.revision(params.id)))
    .patch('/api/quadros/:id', json(200, body(({ params, body: b }) => kanban.renameBoard(params.id, b.name))))
    .delete('/api/quadros/:id', json(200, body(({ params, body: b }) => kanban.deleteBoard(params.id, b.confirm))))
    .get('/api/quadros/:id/arquivo', json(200, ({ params }) => kanban.archived(params.id)))
    .get('/api/quadros/:id/atividade', json(200, ({ params, query }) => kanban.activity(params.id, intParam(query, 'limite', { min: 1, max: 200, fallback: 50 }))))
    .get(
      '/api/quadros/:id/exportar',
      guard(({ res, params }) => {
        const data = kanban.exportBoard(params.id);
        const name = data.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'quadro';
        sendJson(res, 200, data, { 'Content-Disposition': `attachment; filename="kanban-${name}.json"` });
      }),
    )
    .post('/api/quadros/:id/colunas', json(201, body(({ params, body: b, actor }) => kanban.addColumn(params.id, b, actor))))
    .patch('/api/colunas/:id', json(200, body(({ params, body: b, actor }) => kanban.updateColumn(params.id, b, actor))))
    .post('/api/colunas/:id/mover', json(200, body(({ params, body: b }) => kanban.moveColumn(params.id, { afterId: b.afterId ?? null }))))
    .delete('/api/colunas/:id', json(200, ({ params, query, actor }) => kanban.deleteColumn(params.id, { moveTo: query.get('destino') ? Number(query.get('destino')) : null }, actor)))
    .post('/api/quadros/:id/etiquetas', json(201, body(({ params, body: b }) => kanban.addLabel(params.id, b))))
    .delete('/api/etiquetas/:id', json(200, ({ params }) => kanban.deleteLabel(params.id)))
    .post('/api/quadros/:id/pessoas', json(201, body(({ params, body: b }) => kanban.addPerson(params.id, b))))
    .delete('/api/pessoas/:id', json(200, ({ params }) => kanban.deletePerson(params.id)))
    .post('/api/quadros/:id/cartoes', json(201, body(({ params, body: b, actor }) => kanban.createCard(params.id, { columnId: b.columnId, title: b.title, position: b.position, actor }))))
    .get('/api/cartoes/:id', json(200, ({ params }) => kanban.card(params.id)))
    .patch('/api/cartoes/:id', json(200, body(({ params, body: b, actor }) => kanban.updateCard(params.id, b, actor))))
    .post('/api/cartoes/:id/mover', json(200, body(({ params, body: b, actor }) => kanban.moveCard(params.id, { columnId: b.columnId, afterId: b.afterId ?? null, beforeId: b.beforeId ?? null }, actor))))
    .post('/api/cartoes/:id/arquivar', json(200, ({ params, actor }) => kanban.archiveCard(params.id, actor)))
    .post('/api/cartoes/:id/restaurar', json(200, ({ params, actor }) => kanban.restoreCard(params.id, actor)))
    .delete('/api/cartoes/:id', json(200, ({ params, actor }) => kanban.deleteCard(params.id, actor)))
    .post('/api/cartoes/:id/checklist', json(201, body(({ params, body: b }) => kanban.addItem(params.id, b))))
    .patch('/api/checklist/:id', json(200, body(({ params, body: b, actor }) => kanban.updateItem(params.id, b, actor))))
    .delete('/api/checklist/:id', json(200, ({ params }) => kanban.deleteItem(params.id)));

  return createHttpServer({ router, staticDir, corsOrigins, rateLimit });
}
