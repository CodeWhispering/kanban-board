import { beforeEach, describe, expect, it } from 'vitest';
import { createKanban } from '../server/kanban.js';
import { isRank, rankBetween, spreadRanks } from '../server/shared/rank.js';
import { seed } from '../scripts/exemplos.mjs';

process.emitWarning = () => {};
let clock, k, b, cols;
const at = (iso) => (clock.now = new Date(iso));
const err = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('não lançou');
};
const titles = (colId) => k.board(b).cards.filter((c) => c.columnId === colId).map((c) => c.title);
beforeEach(() => {
  clock = { now: new Date('2026-12-10T13:00:00Z') };
  k = createKanban(':memory:', { now: () => clock.now });
  const created = k.createBoard({ name: 'Teste' });
  b = created.board.id;
  cols = created.columns.map((c) => c.id); // A fazer, Fazendo (3), Concluído
});
const add = (title, col = cols[0], extra = {}) => k.createCard(b, { columnId: col, title, ...extra });

describe('chaves de ordem', () => {
  it('sempre existe uma chave entre duas, em qualquer ordem de inserção', () => {
    expect([rankBetween(null, null), rankBetween('i', null), rankBetween(null, 'i'), rankBetween('i', 'j')]).toEqual(['i', 'r', '9', 'ii']);
    const list = [];
    let seedN = 7;
    const rnd = () => (seedN = (seedN * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 3000; i += 1) {
      const p = Math.floor(rnd() * (list.length + 1));
      list.splice(p, 0, rankBetween(list[p - 1] ?? null, list[p] ?? null));
    }
    expect(list.every((r, i) => isRank(r) && (i === 0 || list[i - 1] < r))).toBe(true);
    const spread = spreadRanks(500);
    expect(spread.every((r, i) => isRank(r) && r.length <= 2 && (i === 0 || spread[i - 1] < r))).toBe(true);
    expect(() => rankBetween('j', 'i')).toThrow();
  });
});

describe('quadros e colunas', () => {
  it('quadro novo vem com A fazer, Fazendo (limite 3) e Concluído; nome é obrigatório', () => {
    const { columns } = k.board(b);
    expect(columns.map((c) => [c.name, c.wipLimit, c.done])).toEqual([['A fazer', null, false], ['Fazendo', 3, false], ['Concluído', null, true]]);
    expect(err(() => k.createBoard({ name: '  ' })).details.name).toBeTruthy();
    expect(err(() => k.updateColumn(cols[1], { wipLimit: 0 })).details.wipLimit).toBeTruthy();
  });

  it('apagar coluna com cartões exige destino; a última coluna não pode ser apagada', () => {
    add('um', cols[1]);
    add('dois', cols[1]);
    expect(err(() => k.deleteColumn(cols[1])).code).toBe('column_not_empty');
    expect(k.deleteColumn(cols[1], { moveTo: cols[0] }).moved).toBe(2);
    expect(titles(cols[0])).toEqual(['um', 'dois']);
    k.deleteColumn(cols[2]);
    expect(err(() => k.deleteColumn(cols[0])).code).toBe('last_column');
  });

  it('reordena colunas e só apaga o quadro digitando o nome', () => {
    k.moveColumn(cols[2], { afterId: null });
    expect(k.board(b).columns.map((c) => c.name)).toEqual(['Concluído', 'A fazer', 'Fazendo']);
    expect(err(() => k.deleteBoard(b, 'teste')).details.confirm).toMatch(/Teste/);
    expect(k.deleteBoard(b, 'Teste').ok).toBe(true);
    expect(k.boards()).toEqual([]);
  });
});

describe('cartões', () => {
  it('limite de WIP bloqueia criar e mover para a coluna cheia, mas reordenar dentro dela pode', () => {
    const [a1, , a3] = ['a', 'b', 'c'].map((t) => add(t, cols[1]));
    expect(err(() => add('d', cols[1])).code).toBe('wip_limit');
    const extra = add('extra');
    const e = err(() => k.moveCard(extra.id, { columnId: cols[1] }));
    expect([e.status, e.code, e.details.limit]).toEqual([409, 'wip_limit', 3]);
    k.moveCard(a3.id, { columnId: cols[1], beforeId: a1.id });
    expect(titles(cols[1])).toEqual(['c', 'a', 'b']);
  });

  it('move para logo abaixo (afterId) ou acima (beforeId); referência sumida dá 409', () => {
    const [x, y, z] = ['x', 'y', 'z'].map((t) => add(t));
    k.moveCard(x.id, { columnId: cols[0], afterId: z.id });
    expect(titles(cols[0])).toEqual(['y', 'z', 'x']);
    k.moveCard(x.id, { columnId: cols[0], beforeId: y.id });
    expect(titles(cols[0])).toEqual(['x', 'y', 'z']);
    k.archiveCard(y.id);
    expect(err(() => k.moveCard(z.id, { columnId: cols[0], afterId: y.id })).code).toBe('stale_position');
    expect(add('topo', cols[0], { position: 'top' }).title).toBe('topo');
    expect(titles(cols[0])[0]).toBe('topo');
  });

  it('chaves compridas renumeram a coluna sem mudar a ordem', () => {
    const first = add('base');
    let top = first;
    for (let i = 0; i < 250; i += 1) {
      const c = add(`n${i}`);
      k.moveCard(c.id, { columnId: cols[0], beforeId: top.id });
      top = c;
    }
    const cards = k.board(b).cards;
    expect(cards.every((c) => c.rank.length <= 41)).toBe(true);
    expect(cards.map((c) => c.title).slice(0, 3)).toEqual(['n249', 'n248', 'n247']);
    expect(cards.at(-1).title).toBe('base');
  });

  it('entrar na coluna concluída marca a data; sair dela limpa; histórico registra quem moveu', () => {
    const c = add('tarefa');
    at('2026-12-13T13:00:00Z');
    expect(k.moveCard(c.id, { columnId: cols[2] }, 'Ana').completedAt).toBe('2026-12-13T13:00:00.000Z');
    expect(k.board(b).stats).toMatchObject({ doneLast30: 1, avgLeadDays: 3 });
    expect(k.moveCard(c.id, { columnId: cols[0] }).completedAt).toBeNull();
    expect(k.activity(b, 5).map((a) => `${a.actor ?? '-'}: ${a.text}`)).toContain('Ana: moveu “tarefa” de “A fazer” para “Concluído”');
  });

  it('editar com versão antiga dá 409 com o cartão atual; sem mudança não sobe a versão', () => {
    const c = add('original');
    const v1 = k.updateCard(c.id, { version: c.version, title: 'primeira edição' });
    const conflict = err(() => k.updateCard(c.id, { version: c.version, title: 'edição atrasada' }));
    expect([conflict.status, conflict.code, conflict.details.card.title]).toEqual([409, 'version_conflict', 'primeira edição']);
    expect(k.updateCard(c.id, { version: v1.version, title: 'primeira edição' }).version).toBe(v1.version);
    expect(err(() => k.updateCard(c.id, { version: v1.version, dueDate: '2026-02-30' })).details.dueDate).toBeTruthy();
  });

  it('etiqueta e pessoa precisam ser do mesmo quadro', () => {
    const other = k.createBoard({ name: 'Outro' }).board.id;
    const foreign = k.addLabel(other, { name: 'Alheia', color: 'azul' });
    const mine = k.addLabel(b, { name: 'Minha', color: 'verde' });
    const c = add('x');
    expect(err(() => k.updateCard(c.id, { version: 1, labelIds: [foreign.id] })).details.labelIds).toBeTruthy();
    expect(k.updateCard(c.id, { version: 1, labelIds: [mine.id] }).labelIds).toEqual([mine.id]);
    expect(err(() => k.addLabel(b, { name: 'minha', color: 'azul' })).details.name).toMatch(/Já existe/);
    expect(err(() => k.addLabel(b, { name: 'X', color: 'turquesa' })).details.color).toBeTruthy();
  });

  it('arquivo: some do quadro, restaura no fim da coluna (avisando se passou do limite), apaga só arquivado', () => {
    const cs = ['a', 'b', 'c'].map((t) => add(t, cols[1]));
    expect(err(() => k.deleteCard(cs[0].id)).code).toBe('not_archived');
    k.archiveCard(cs[0].id);
    add('d', cols[1]);
    expect(k.restoreCard(cs[0].id).overLimit).toBe(true);
    expect(titles(cols[1])).toEqual(['b', 'c', 'd', 'a']);
    k.archiveCard(cs[1].id);
    expect(k.archived(b).map((c) => c.title)).toEqual(['b']);
    k.deleteCard(cs[1].id);
    expect(k.archived(b)).toEqual([]);
  });

  it('checklist conta feitos e prazo vencido conta como atrasado (exceto em coluna concluída)', () => {
    const c = add('com prazo');
    k.updateCard(c.id, { version: 1, dueDate: '2026-12-09' });
    const card = k.addItem(c.id, { text: 'passo 1' });
    k.addItem(c.id, { text: 'passo 2' });
    k.updateItem(card.items[0].id, { done: true });
    const now = k.board(b).cards[0];
    expect([now.overdue, now.checklist]).toEqual([true, { done: 1, total: 2 }]);
    expect(k.board(b).stats.overdue).toBe(1);
    k.moveCard(c.id, { columnId: cols[2] });
    expect([k.board(b).cards[0].overdue, k.board(b).stats.overdue]).toEqual([false, 0]);
  });
});

describe('exportar e importar', () => {
  it('ida e volta mantém colunas, etiquetas, pessoas, ordem, checklist e arquivados', () => {
    const c2 = { now: null };
    const demo = createKanban(':memory:', { now: () => c2.now ?? new Date('2026-12-10T13:00:00Z') });
    const ids = seed(demo, c2, new Date('2026-12-10T13:00:00Z'));
    const data = JSON.parse(JSON.stringify(demo.exportBoard(ids.board)));
    const copy = demo.importBoard(data);
    const orig = demo.board(ids.board);
    const strip = (d) => d.columns.map((col) => [col.name, col.wipLimit, d.cards.filter((c) => c.columnId === col.id).map((c) => [c.title, c.checklist.done, c.checklist.total, c.dueDate, c.labelIds.length])]);
    expect(strip(copy)).toEqual(strip(orig));
    expect(copy.labels.map((l) => l.name)).toEqual(orig.labels.map((l) => l.name));
    expect(demo.archived(copy.board.id)).toHaveLength(1);
  });

  it('arquivo inválido não cria nada e diz o motivo', () => {
    const before = k.boards().length;
    expect(err(() => k.importBoard({ format: 'outro' })).message).toMatch(/não é uma exportação/);
    const bad = { format: 'kanban-board', version: 1, name: 'X', columns: [{ key: 1, name: 'A' }], cards: [{ column: 9, title: 'órfão' }] };
    expect(err(() => k.importBoard(bad)).message).toMatch(/cartão 1 aponta para uma coluna que não existe/);
    const badLabel = { format: 'kanban-board', version: 1, name: 'X', columns: [{ key: 1, name: 'A' }], labels: [{ key: 1, name: 'L', color: 'neon' }], cards: [] };
    expect(err(() => k.importBoard(badLabel)).message).toMatch(/etiqueta/);
    expect(k.boards()).toHaveLength(before);
  });
});
