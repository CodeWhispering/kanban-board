/**
 * Regras do Kanban: quadros, colunas (com limite de WIP), etiquetas, pessoas, cartões,
 * checklist, arquivo, histórico, métricas e exportação/importação.
 *
 * - Ordem com chaves fracionárias (shared/rank.js): mover grava só o cartão movido.
 * - Cada cartão tem `version`; editar com versão antiga dá 409 (alguém mudou antes).
 * - Cada quadro tem `revision`, que sobe a cada mudança: a interface consulta e recarrega
 *   quando outra aba ou pessoa mexeu.
 */
import { openDatabase, transaction } from './db.js';
import { HttpError } from './http.js';
import { addDays, daysBetween, isDate, todayAt } from './shared/dates.js';
import { byRank, isRank, rankBetween, spreadRanks } from './shared/rank.js';

export const COLORS = ['vermelho', 'laranja', 'amarelo', 'verde', 'azul', 'roxo', 'rosa', 'cinza'];
export const LIMITS = { title: 200, description: 10_000, checklist: 50, checkText: 200, columns: 12, labels: 20, people: 30, cardsPerBoard: 2000 };
const MAX_RANK = 40;

const MIGRATIONS = [
  `CREATE TABLE boards (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     revision INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL
   );
   CREATE TABLE columns (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     wip_limit INTEGER CHECK (wip_limit IS NULL OR wip_limit BETWEEN 1 AND 99),
     done INTEGER NOT NULL DEFAULT 0,
     rank TEXT NOT NULL
   );
   CREATE TABLE labels (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     color TEXT NOT NULL
   );
   CREATE TABLE people (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     name TEXT NOT NULL
   );
   CREATE TABLE cards (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     column_id INTEGER NOT NULL REFERENCES columns(id),
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     rank TEXT NOT NULL,
     assignee_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
     due_date TEXT,
     version INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     completed_at TEXT,
     archived_at TEXT
   );
   CREATE INDEX cards_column ON cards(column_id, rank);
   CREATE TABLE card_labels (
     card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
     label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
     PRIMARY KEY (card_id, label_id)
   );
   CREATE TABLE checklist (
     id INTEGER PRIMARY KEY,
     card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
     text TEXT NOT NULL,
     done INTEGER NOT NULL DEFAULT 0,
     position INTEGER NOT NULL
   );
   CREATE TABLE activity (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     card_id INTEGER,
     actor TEXT,
     kind TEXT NOT NULL,
     text TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE INDEX activity_board ON activity(board_id, id);`,
];

const clean = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max + 1) : '');
const invalid = (details) => new HttpError(422, 'validation_failed', 'Confira os campos destacados.', details);
const quote = (s) => `“${s.length > 60 ? `${s.slice(0, 57)}…` : s}”`;

export function createKanban(file = ':memory:', { now = () => new Date(), utcOffsetMinutes = -180 } = {}) {
  const db = openDatabase(file, MIGRATIONS);
  const iso = () => now().toISOString();
  const today = () => todayAt(utcOffsetMinutes, now().getTime());

  // ------------------------------------------------------------ leitura
  const boardRow = (id) => {
    const b = db.prepare('SELECT * FROM boards WHERE id = ?').get(Number(id));
    if (!b) throw new HttpError(404, 'not_found', 'Quadro não encontrado.');
    return b;
  };
  const columnRow = (id) => {
    const c = db.prepare('SELECT * FROM columns WHERE id = ?').get(Number(id));
    if (!c) throw new HttpError(404, 'not_found', 'Coluna não encontrada.');
    return c;
  };
  const cardRow = (id) => {
    const c = db.prepare('SELECT * FROM cards WHERE id = ?').get(Number(id));
    if (!c) throw new HttpError(404, 'not_found', 'Cartão não encontrado.');
    return c;
  };
  const touch = (boardId) => db.prepare('UPDATE boards SET revision = revision + 1 WHERE id = ?').run(Number(boardId));
  const log = (boardId, cardId, kind, text, actor) =>
    db.prepare('INSERT INTO activity (board_id, card_id, actor, kind, text, created_at) VALUES (?,?,?,?,?,?)').run(boardId, cardId ?? null, actor ?? null, kind, text, iso());

  const toColumn = (c) => ({ id: c.id, boardId: c.board_id, name: c.name, wipLimit: c.wip_limit, done: Boolean(c.done), rank: c.rank });
  const activeIn = (columnId, except = null) => db.prepare('SELECT COUNT(*) AS n FROM cards WHERE column_id = ? AND archived_at IS NULL AND id IS NOT ?').get(Number(columnId), except).n;

  function toCard(c, { full = false } = {}) {
    const labelIds = db.prepare('SELECT label_id FROM card_labels WHERE card_id = ? ORDER BY label_id').all(c.id).map((r) => r.label_id);
    const items = db.prepare('SELECT * FROM checklist WHERE card_id = ? ORDER BY position, id').all(c.id);
    const col = db.prepare('SELECT done FROM columns WHERE id = ?').get(c.column_id);
    const card = {
      id: c.id,
      boardId: c.board_id,
      columnId: c.column_id,
      title: c.title,
      hasDescription: c.description.length > 0,
      rank: c.rank,
      assigneeId: c.assignee_id,
      dueDate: c.due_date,
      overdue: Boolean(c.due_date && !col?.done && c.due_date < today()),
      dueSoon: Boolean(c.due_date && !col?.done && c.due_date >= today() && c.due_date <= addDays(today(), 2)),
      labelIds,
      checklist: { done: items.filter((i) => i.done).length, total: items.length },
      version: c.version,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      completedAt: c.completed_at,
      archivedAt: c.archived_at,
    };
    if (!full) return card;
    return {
      ...card,
      description: c.description,
      items: items.map((i) => ({ id: i.id, text: i.text, done: Boolean(i.done) })),
      activity: db.prepare('SELECT * FROM activity WHERE card_id = ? ORDER BY id DESC LIMIT 30').all(c.id).map(toActivity),
    };
  }
  const toActivity = (a) => ({ id: a.id, cardId: a.card_id, actor: a.actor, kind: a.kind, text: a.text, createdAt: a.created_at });

  function stats(boardId) {
    const t = today();
    const open = db.prepare('SELECT c.* FROM cards c JOIN columns k ON k.id = c.column_id WHERE c.board_id = ? AND c.archived_at IS NULL AND k.done = 0').all(boardId);
    const since = new Date(now().getTime() - 30 * 86_400_000).toISOString();
    const finished = db.prepare('SELECT created_at, completed_at FROM cards WHERE board_id = ? AND completed_at IS NOT NULL AND completed_at >= ?').all(boardId, since);
    const lead = finished.map((f) => (Date.parse(f.completed_at) - Date.parse(f.created_at)) / 86_400_000);
    return {
      open: open.length,
      overdue: open.filter((c) => c.due_date && c.due_date < t).length,
      doneLast30: finished.length,
      // tempo médio do cartão criado até chegar numa coluna "concluída", em dias
      avgLeadDays: lead.length ? Math.round((lead.reduce((a, b) => a + b, 0) / lead.length) * 10) / 10 : null,
    };
  }

  // ------------------------------------------------------------ validação
  const validColumnFields = (body, { partial = false } = {}) => {
    const d = {};
    const out = {};
    if (!partial || body.name !== undefined) {
      out.name = clean(body.name, 40);
      if (!out.name) d.name = 'Dê um nome à coluna.';
      else if (out.name.length > 40) d.name = 'Até 40 caracteres.';
    }
    if (!partial || body.wipLimit !== undefined) {
      const w = body.wipLimit === null || body.wipLimit === '' || body.wipLimit === undefined ? null : Number(body.wipLimit);
      if (w !== null && !(Number.isInteger(w) && w >= 1 && w <= 99)) d.wipLimit = 'Use um número de 1 a 99, ou deixe vazio para sem limite.';
      out.wipLimit = w;
    }
    if (!partial || body.done !== undefined) out.done = Boolean(body.done);
    if (Object.keys(d).length) throw invalid(d);
    return out;
  };

  const sameBoard = (boardId, table, ids, field) => {
    for (const id of ids) {
      const r = db.prepare(`SELECT board_id FROM ${table} WHERE id = ?`).get(Number(id));
      if (!r || r.board_id !== boardId) throw invalid({ [field]: 'Escolha uma opção deste quadro.' });
    }
  };

  /** Chave nova para inserir entre `beforeId` e `afterId` (ou no fim/começo) numa coluna. */
  function rankIn(columnId, { beforeId = null, afterId = null, position = 'bottom', exceptId = null } = {}) {
    const siblings = db.prepare('SELECT id, rank FROM cards WHERE column_id = ? AND archived_at IS NULL AND id IS NOT ? ORDER BY rank, id').all(Number(columnId), exceptId);
    let index;
    // afterId = o cartão que fica logo acima; beforeId = o que fica logo abaixo
    if (afterId) {
      index = siblings.findIndex((s) => s.id === Number(afterId));
      if (index < 0) throw new HttpError(409, 'stale_position', 'A coluna mudou: recarregue e tente de novo.');
      index += 1;
    } else if (beforeId) {
      index = siblings.findIndex((s) => s.id === Number(beforeId));
      if (index < 0) throw new HttpError(409, 'stale_position', 'A coluna mudou: recarregue e tente de novo.');
    } else index = position === 'top' ? 0 : siblings.length;
    const rank = rankBetween(siblings[index - 1]?.rank ?? null, siblings[index]?.rank ?? null);
    if (rank.length <= MAX_RANK) return rank;
    // chaves compridas demais: renumera a coluna toda e calcula de novo
    const fresh = spreadRanks(siblings.length);
    siblings.forEach((s, i) => db.prepare('UPDATE cards SET rank = ? WHERE id = ?').run(fresh[i], s.id));
    return rankBetween(fresh[index - 1] ?? null, fresh[index] ?? null);
  }

  // ------------------------------------------------------------ API pública do módulo
  const k = {
    COLORS,
    LIMITS,
    today,

    boards: () =>
      db
        .prepare('SELECT b.*, (SELECT COUNT(*) FROM cards c WHERE c.board_id = b.id AND c.archived_at IS NULL) AS n FROM boards b ORDER BY b.name COLLATE NOCASE')
        .all()
        .map((b) => ({ id: b.id, name: b.name, cardCount: b.n, revision: b.revision })),

    createBoard({ name, columns } = {}) {
      const n = clean(name, 80);
      if (!n) throw invalid({ name: 'Dê um nome ao quadro.' });
      if (n.length > 80) throw invalid({ name: 'Até 80 caracteres.' });
      return transaction(db, () => {
        const id = Number(db.prepare('INSERT INTO boards (name, created_at) VALUES (?,?)').run(n, iso()).lastInsertRowid);
        const cols = columns ?? [{ name: 'A fazer' }, { name: 'Fazendo', wipLimit: 3 }, { name: 'Concluído', done: true }];
        const ranks = spreadRanks(cols.length);
        cols.forEach((c, i) => {
          const v = validColumnFields(c);
          db.prepare('INSERT INTO columns (board_id, name, wip_limit, done, rank) VALUES (?,?,?,?,?)').run(id, v.name, v.wipLimit, v.done ? 1 : 0, ranks[i]);
        });
        return k.board(id);
      });
    },

    renameBoard(id, name) {
      const b = boardRow(id);
      const n = clean(name, 80);
      if (!n || n.length > 80) throw invalid({ name: 'Use de 1 a 80 caracteres.' });
      db.prepare('UPDATE boards SET name = ?, revision = revision + 1 WHERE id = ?').run(n, b.id);
      return k.board(b.id);
    },

    /** Apagar exige digitar o nome do quadro (evita apagar o quadro errado). */
    deleteBoard(id, confirmName) {
      const b = boardRow(id);
      if (String(confirmName ?? '').trim() !== b.name) throw invalid({ confirm: `Digite “${b.name}” para confirmar.` });
      transaction(db, () => {
        db.prepare('DELETE FROM card_labels WHERE card_id IN (SELECT id FROM cards WHERE board_id = ?)').run(b.id);
        db.prepare('DELETE FROM cards WHERE board_id = ?').run(b.id);
        db.prepare('DELETE FROM boards WHERE id = ?').run(b.id);
      });
      return { ok: true };
    },

    revision: (id) => ({ revision: boardRow(id).revision }),

    /** Quadro inteiro, como a interface precisa: colunas em ordem, cartões ativos em ordem. */
    board(id) {
      const b = boardRow(id);
      const columns = db.prepare('SELECT * FROM columns WHERE board_id = ? ORDER BY rank, id').all(b.id).map(toColumn);
      const cards = db.prepare('SELECT * FROM cards WHERE board_id = ? AND archived_at IS NULL ORDER BY rank, id').all(b.id).map((c) => toCard(c));
      return {
        board: { id: b.id, name: b.name, revision: b.revision, today: today() },
        columns: columns.map((c) => ({ ...c, count: cards.filter((x) => x.columnId === c.id).length })),
        labels: db.prepare('SELECT * FROM labels WHERE board_id = ? ORDER BY name COLLATE NOCASE').all(b.id).map((l) => ({ id: l.id, name: l.name, color: l.color })),
        people: db.prepare('SELECT * FROM people WHERE board_id = ? ORDER BY name COLLATE NOCASE').all(b.id).map((p) => ({ id: p.id, name: p.name })),
        cards,
        stats: stats(b.id),
      };
    },

    // ---------------- colunas
    addColumn(boardId, body = {}, actor) {
      const b = boardRow(boardId);
      const v = validColumnFields(body);
      const cols = db.prepare('SELECT rank FROM columns WHERE board_id = ? ORDER BY rank').all(b.id);
      if (cols.length >= LIMITS.columns) throw new HttpError(409, 'too_many_columns', `Um quadro pode ter até ${LIMITS.columns} colunas.`);
      const id = Number(db.prepare('INSERT INTO columns (board_id, name, wip_limit, done, rank) VALUES (?,?,?,?,?)').run(b.id, v.name, v.wipLimit, v.done ? 1 : 0, rankBetween(cols.at(-1)?.rank ?? null, null)).lastInsertRowid);
      touch(b.id);
      log(b.id, null, 'column_created', `criou a coluna ${quote(v.name)}`, actor);
      return toColumn(columnRow(id));
    },

    updateColumn(id, body = {}, actor) {
      const c = columnRow(id);
      const v = validColumnFields(body, { partial: true });
      if (v.wipLimit !== undefined && v.wipLimit !== null && activeIn(c.id) > v.wipLimit) {
        // limite abaixo do que já está na coluna é permitido, mas avisa
        v.overLimit = true;
      }
      db.prepare('UPDATE columns SET name = COALESCE(?, name), wip_limit = CASE WHEN ? THEN ? ELSE wip_limit END, done = COALESCE(?, done) WHERE id = ?').run(
        v.name ?? null,
        v.wipLimit !== undefined ? 1 : 0,
        v.wipLimit ?? null,
        v.done === undefined ? null : v.done ? 1 : 0,
        c.id,
      );
      if (v.name && v.name !== c.name) log(c.board_id, null, 'column_renamed', `renomeou a coluna ${quote(c.name)} para ${quote(v.name)}`, actor);
      touch(c.board_id);
      return { ...toColumn(columnRow(c.id)), overLimit: Boolean(v.overLimit) };
    },

    moveColumn(id, { afterId = null } = {}) {
      const c = columnRow(id);
      const cols = db.prepare('SELECT id, rank FROM columns WHERE board_id = ? AND id <> ? ORDER BY rank, id').all(c.board_id, c.id);
      let index = 0;
      if (afterId) {
        index = cols.findIndex((x) => x.id === Number(afterId)) + 1;
        if (index === 0) throw invalid({ afterId: 'Coluna de referência não está neste quadro.' });
      }
      db.prepare('UPDATE columns SET rank = ? WHERE id = ?').run(rankBetween(cols[index - 1]?.rank ?? null, cols[index]?.rank ?? null), c.id);
      touch(c.board_id);
      return toColumn(columnRow(c.id));
    },

    /** Apaga a coluna; se tiver cartões, eles vão para `moveTo` (outra coluna do quadro). */
    deleteColumn(id, { moveTo = null } = {}, actor) {
      const c = columnRow(id);
      const total = db.prepare('SELECT COUNT(*) AS n FROM columns WHERE board_id = ?').get(c.board_id).n;
      if (total <= 1) throw new HttpError(409, 'last_column', 'O quadro precisa de pelo menos uma coluna.');
      const cards = db.prepare('SELECT id FROM cards WHERE column_id = ? ORDER BY archived_at IS NOT NULL, rank').all(c.id);
      return transaction(db, () => {
        if (cards.length) {
          if (!moveTo) throw new HttpError(409, 'column_not_empty', `A coluna tem ${cards.length} cartão(ões). Escolha para onde mandá-los.`, { count: cards.length });
          const target = columnRow(moveTo);
          if (target.board_id !== c.board_id || target.id === c.id) throw invalid({ moveTo: 'Escolha outra coluna deste quadro.' });
          for (const card of cards) {
            db.prepare('UPDATE cards SET column_id = ?, rank = ?, version = version + 1 WHERE id = ?').run(target.id, rankIn(target.id, { exceptId: card.id }), card.id);
          }
        }
        db.prepare('DELETE FROM columns WHERE id = ?').run(c.id);
        log(c.board_id, null, 'column_deleted', `apagou a coluna ${quote(c.name)}`, actor);
        touch(c.board_id);
        return { ok: true, moved: cards.length };
      });
    },

    // ---------------- etiquetas e pessoas
    addLabel(boardId, { name, color } = {}) {
      const b = boardRow(boardId);
      const n = clean(name, 30);
      const d = {};
      if (!n || n.length > 30) d.name = 'Use de 1 a 30 caracteres.';
      if (!COLORS.includes(color)) d.color = 'Escolha uma das cores.';
      if (Object.keys(d).length) throw invalid(d);
      if (db.prepare('SELECT COUNT(*) AS n FROM labels WHERE board_id = ?').get(b.id).n >= LIMITS.labels) throw new HttpError(409, 'too_many_labels', `Até ${LIMITS.labels} etiquetas por quadro.`);
      if (db.prepare('SELECT 1 FROM labels WHERE board_id = ? AND name = ? COLLATE NOCASE').get(b.id, n)) throw invalid({ name: 'Já existe uma etiqueta com esse nome.' });
      const id = Number(db.prepare('INSERT INTO labels (board_id, name, color) VALUES (?,?,?)').run(b.id, n, color).lastInsertRowid);
      touch(b.id);
      return { id, name: n, color };
    },
    deleteLabel(id) {
      const l = db.prepare('SELECT * FROM labels WHERE id = ?').get(Number(id));
      if (!l) throw new HttpError(404, 'not_found', 'Etiqueta não encontrada.');
      db.prepare('DELETE FROM labels WHERE id = ?').run(l.id);
      touch(l.board_id);
      return { ok: true };
    },
    addPerson(boardId, { name } = {}) {
      const b = boardRow(boardId);
      const n = clean(name, 60).replace(/\s+/g, ' ');
      if (!n || n.length > 60) throw invalid({ name: 'Use de 1 a 60 caracteres.' });
      if (db.prepare('SELECT COUNT(*) AS n FROM people WHERE board_id = ?').get(b.id).n >= LIMITS.people) throw new HttpError(409, 'too_many_people', `Até ${LIMITS.people} pessoas por quadro.`);
      if (db.prepare('SELECT 1 FROM people WHERE board_id = ? AND name = ? COLLATE NOCASE').get(b.id, n)) throw invalid({ name: 'Essa pessoa já está no quadro.' });
      const id = Number(db.prepare('INSERT INTO people (board_id, name) VALUES (?,?)').run(b.id, n).lastInsertRowid);
      touch(b.id);
      return { id, name: n };
    },
    deletePerson(id) {
      const p = db.prepare('SELECT * FROM people WHERE id = ?').get(Number(id));
      if (!p) throw new HttpError(404, 'not_found', 'Pessoa não encontrada.');
      db.prepare('DELETE FROM people WHERE id = ?').run(p.id);
      touch(p.board_id);
      return { ok: true };
    },

    // ---------------- cartões
    card: (id) => toCard(cardRow(id), { full: true }),

    createCard(boardId, { columnId, title, position = 'bottom', actor } = {}) {
      const b = boardRow(boardId);
      const t = clean(title, LIMITS.title);
      if (!t) throw invalid({ title: 'Escreva um título.' });
      if (t.length > LIMITS.title) throw invalid({ title: `Até ${LIMITS.title} caracteres.` });
      const col = columnRow(columnId);
      if (col.board_id !== b.id) throw invalid({ columnId: 'Coluna de outro quadro.' });
      if (col.wip_limit !== null && activeIn(col.id) >= col.wip_limit) {
        throw new HttpError(409, 'wip_limit', `A coluna ${quote(col.name)} está no limite (${col.wip_limit}). Termine algo antes de começar outro.`, { columnId: col.id, limit: col.wip_limit });
      }
      if (db.prepare('SELECT COUNT(*) AS n FROM cards WHERE board_id = ?').get(b.id).n >= LIMITS.cardsPerBoard) throw new HttpError(409, 'too_many_cards', 'O quadro chegou ao limite de cartões.');
      return transaction(db, () => {
        const at = iso();
        const id = Number(
          db
            .prepare('INSERT INTO cards (board_id, column_id, title, rank, created_at, updated_at, completed_at) VALUES (?,?,?,?,?,?,?)')
            .run(b.id, col.id, t, rankIn(col.id, { position }), at, at, col.done ? at : null).lastInsertRowid,
        );
        log(b.id, id, 'card_created', `criou ${quote(t)} em ${quote(col.name)}`, actor);
        touch(b.id);
        return toCard(cardRow(id));
      });
    },

    /**
     * Edita campos do cartão. Exige a `version` que a pessoa estava vendo: se alguém mudou
     * o cartão nesse meio tempo, responde 409 com o cartão atual em vez de sobrescrever.
     */
    updateCard(id, body = {}, actor) {
      const c = cardRow(id);
      if (body.version === undefined || Number(body.version) !== c.version) {
        throw new HttpError(409, 'version_conflict', 'Este cartão foi alterado em outro lugar. Mostrei a versão atual.', { card: toCard(c, { full: true }) });
      }
      const d = {};
      const set = {};
      if (body.title !== undefined) {
        set.title = clean(body.title, LIMITS.title);
        if (!set.title) d.title = 'O título não pode ficar vazio.';
        else if (set.title.length > LIMITS.title) d.title = `Até ${LIMITS.title} caracteres.`;
      }
      if (body.description !== undefined) {
        set.description = typeof body.description === 'string' ? body.description.replace(/\r\n?/g, '\n').slice(0, LIMITS.description + 1) : '';
        if (set.description.length > LIMITS.description) d.description = `Até ${LIMITS.description} caracteres.`;
      }
      if (body.dueDate !== undefined) {
        set.due_date = body.dueDate === null || body.dueDate === '' ? null : body.dueDate;
        if (set.due_date !== null && !isDate(set.due_date)) d.dueDate = 'Data inválida.';
      }
      if (body.assigneeId !== undefined) {
        set.assignee_id = body.assigneeId === null || body.assigneeId === '' ? null : Number(body.assigneeId);
        if (set.assignee_id !== null) {
          try {
            sameBoard(c.board_id, 'people', [set.assignee_id], 'assigneeId');
          } catch (e) {
            Object.assign(d, e.details);
          }
        }
      }
      let labelIds;
      if (body.labelIds !== undefined) {
        labelIds = Array.isArray(body.labelIds) ? [...new Set(body.labelIds.map(Number))] : null;
        if (!labelIds) d.labelIds = 'Lista de etiquetas inválida.';
        else {
          try {
            sameBoard(c.board_id, 'labels', labelIds, 'labelIds');
          } catch (e) {
            Object.assign(d, e.details);
          }
        }
      }
      if (Object.keys(d).length) throw invalid(d);
      const changed = [];
      return transaction(db, () => {
        for (const [col, value] of Object.entries(set)) {
          if (c[col] === value) continue;
          db.prepare(`UPDATE cards SET ${col} = ? WHERE id = ?`).run(value, c.id);
          changed.push({ title: 'título', description: 'descrição', due_date: 'prazo', assignee_id: 'responsável' }[col]);
        }
        if (labelIds) {
          const old = db.prepare('SELECT label_id FROM card_labels WHERE card_id = ? ORDER BY label_id').all(c.id).map((r) => r.label_id);
          if (old.join() !== [...labelIds].sort((a, b) => a - b).join()) {
            db.prepare('DELETE FROM card_labels WHERE card_id = ?').run(c.id);
            for (const l of labelIds) db.prepare('INSERT INTO card_labels (card_id, label_id) VALUES (?,?)').run(c.id, l);
            changed.push('etiquetas');
          }
        }
        if (changed.length) {
          db.prepare('UPDATE cards SET version = version + 1, updated_at = ? WHERE id = ?').run(iso(), c.id);
          log(c.board_id, c.id, 'card_edited', `mudou ${changed.join(', ')} de ${quote(set.title ?? c.title)}`, actor);
          touch(c.board_id);
        }
        return toCard(cardRow(c.id), { full: true });
      });
    },

    /**
     * Move o cartão para a coluna `columnId`, logo abaixo de `afterId` (ou acima de `beforeId`;
     * sem nenhum dos dois, vai para o fim). Respeita o limite de WIP da coluna de destino.
     */
    moveCard(id, { columnId, afterId = null, beforeId = null } = {}, actor) {
      const c = cardRow(id);
      if (c.archived_at) throw new HttpError(409, 'archived', 'Restaure o cartão antes de movê-lo.');
      const target = columnRow(columnId ?? c.column_id);
      if (target.board_id !== c.board_id) throw invalid({ columnId: 'Coluna de outro quadro.' });
      if ([afterId, beforeId].some((x) => x !== null && Number(x) === c.id)) throw invalid({ afterId: 'Referência inválida.' });
      if (target.id !== c.column_id && target.wip_limit !== null && activeIn(target.id, c.id) >= target.wip_limit) {
        throw new HttpError(409, 'wip_limit', `A coluna ${quote(target.name)} está no limite (${target.wip_limit}). Termine algo antes de puxar outro.`, { columnId: target.id, limit: target.wip_limit });
      }
      return transaction(db, () => {
        const rank = rankIn(target.id, { afterId, beforeId, exceptId: c.id });
        const from = columnRow(c.column_id);
        let completed = c.completed_at;
        if (target.id !== from.id) completed = target.done ? (from.done ? c.completed_at : iso()) : null;
        db.prepare('UPDATE cards SET column_id = ?, rank = ?, completed_at = ?, version = version + 1, updated_at = ? WHERE id = ?').run(target.id, rank, completed, iso(), c.id);
        if (target.id !== from.id) log(c.board_id, c.id, 'card_moved', `moveu ${quote(c.title)} de ${quote(from.name)} para ${quote(target.name)}`, actor);
        touch(c.board_id);
        return toCard(cardRow(c.id));
      });
    },

    archiveCard(id, actor) {
      const c = cardRow(id);
      if (c.archived_at) return toCard(c);
      db.prepare('UPDATE cards SET archived_at = ?, version = version + 1 WHERE id = ?').run(iso(), c.id);
      log(c.board_id, c.id, 'card_archived', `arquivou ${quote(c.title)}`, actor);
      touch(c.board_id);
      return toCard(cardRow(c.id));
    },

    /** Volta para o fim da coluna original (se ela estiver no limite, mesmo assim volta: avisa). */
    restoreCard(id, actor) {
      const c = cardRow(id);
      if (!c.archived_at) return toCard(c);
      const col = columnRow(c.column_id);
      const over = col.wip_limit !== null && activeIn(col.id) >= col.wip_limit;
      db.prepare('UPDATE cards SET archived_at = NULL, rank = ?, version = version + 1 WHERE id = ?').run(rankIn(col.id, { exceptId: c.id }), c.id);
      log(c.board_id, c.id, 'card_restored', `restaurou ${quote(c.title)}`, actor);
      touch(c.board_id);
      return { ...toCard(cardRow(c.id)), overLimit: over };
    },

    /** Só apaga de vez o que já está no arquivo. */
    deleteCard(id, actor) {
      const c = cardRow(id);
      if (!c.archived_at) throw new HttpError(409, 'not_archived', 'Arquive o cartão antes de apagar de vez.');
      db.prepare('DELETE FROM cards WHERE id = ?').run(c.id);
      log(c.board_id, null, 'card_deleted', `apagou ${quote(c.title)}`, actor);
      touch(c.board_id);
      return { ok: true };
    },

    archived: (boardId) =>
      db
        .prepare('SELECT * FROM cards WHERE board_id = ? AND archived_at IS NOT NULL ORDER BY archived_at DESC')
        .all(boardRow(boardId).id)
        .map((c) => toCard(c)),

    // ---------------- checklist
    addItem(cardId, { text } = {}) {
      const c = cardRow(cardId);
      const t = clean(text, LIMITS.checkText);
      if (!t || t.length > LIMITS.checkText) throw invalid({ text: `Use de 1 a ${LIMITS.checkText} caracteres.` });
      const n = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS p FROM checklist WHERE card_id = ?').get(c.id);
      if (n.n >= LIMITS.checklist) throw new HttpError(409, 'too_many_items', `Até ${LIMITS.checklist} itens por cartão.`);
      db.prepare('INSERT INTO checklist (card_id, text, position) VALUES (?,?,?)').run(c.id, t, n.p + 1);
      db.prepare('UPDATE cards SET version = version + 1 WHERE id = ?').run(c.id);
      touch(c.board_id);
      return k.card(c.id);
    },
    updateItem(itemId, { text, done } = {}, actor) {
      const i = db.prepare('SELECT * FROM checklist WHERE id = ?').get(Number(itemId));
      if (!i) throw new HttpError(404, 'not_found', 'Item não encontrado.');
      const c = cardRow(i.card_id);
      if (text !== undefined) {
        const t = clean(text, LIMITS.checkText);
        if (!t || t.length > LIMITS.checkText) throw invalid({ text: `Use de 1 a ${LIMITS.checkText} caracteres.` });
        db.prepare('UPDATE checklist SET text = ? WHERE id = ?').run(t, i.id);
      }
      if (done !== undefined && Boolean(done) !== Boolean(i.done)) {
        db.prepare('UPDATE checklist SET done = ? WHERE id = ?').run(done ? 1 : 0, i.id);
        if (done) log(c.board_id, c.id, 'item_done', `concluiu ${quote(i.text)} em ${quote(c.title)}`, actor);
      }
      db.prepare('UPDATE cards SET version = version + 1 WHERE id = ?').run(c.id);
      touch(c.board_id);
      return k.card(c.id);
    },
    deleteItem(itemId) {
      const i = db.prepare('SELECT * FROM checklist WHERE id = ?').get(Number(itemId));
      if (!i) throw new HttpError(404, 'not_found', 'Item não encontrado.');
      const c = cardRow(i.card_id);
      db.prepare('DELETE FROM checklist WHERE id = ?').run(i.id);
      db.prepare('UPDATE cards SET version = version + 1 WHERE id = ?').run(c.id);
      touch(c.board_id);
      return k.card(c.id);
    },

    activity: (boardId, limit = 50) =>
      db
        .prepare('SELECT * FROM activity WHERE board_id = ? ORDER BY id DESC LIMIT ?')
        .all(boardRow(boardId).id, Math.min(Math.max(Number(limit) || 50, 1), 200))
        .map(toActivity),

    // ---------------- exportar / importar
    exportBoard(id) {
      const full = k.board(id);
      const all = db.prepare('SELECT * FROM cards WHERE board_id = ? ORDER BY column_id, rank').all(full.board.id);
      return {
        format: 'kanban-board',
        version: 1,
        exportedAt: iso(),
        name: full.board.name,
        columns: full.columns.map((c) => ({ key: c.id, name: c.name, wipLimit: c.wipLimit, done: c.done })),
        labels: full.labels.map((l) => ({ key: l.id, name: l.name, color: l.color })),
        people: full.people.map((p) => ({ key: p.id, name: p.name })),
        cards: all.map((c) => {
          const card = k.card(c.id);
          return {
            column: c.column_id,
            title: c.title,
            description: c.description,
            dueDate: c.due_date,
            assignee: c.assignee_id,
            labels: card.labelIds,
            checklist: card.items.map((i) => ({ text: i.text, done: i.done })),
            archived: Boolean(c.archived_at),
            createdAt: c.created_at,
            completedAt: c.completed_at,
          };
        }),
      };
    },

    /** Cria um quadro novo a partir de uma exportação. Valida tudo antes de gravar. */
    importBoard(data) {
      const fail = (msg) => {
        throw new HttpError(422, 'invalid_import', `Arquivo inválido: ${msg}`);
      };
      if (!data || data.format !== 'kanban-board' || data.version !== 1) fail('não é uma exportação deste Kanban (versão 1).');
      const arr = (v, name, max) => {
        if (!Array.isArray(v)) fail(`"${name}" deveria ser uma lista.`);
        if (v.length > max) fail(`"${name}" tem itens demais (máximo ${max}).`);
        return v;
      };
      const cols = arr(data.columns, 'columns', LIMITS.columns);
      if (!cols.length) fail('o quadro precisa de pelo menos uma coluna.');
      const labels = arr(data.labels ?? [], 'labels', LIMITS.labels);
      const people = arr(data.people ?? [], 'people', LIMITS.people);
      const cards = arr(data.cards ?? [], 'cards', LIMITS.cardsPerBoard);
      const colKeys = new Set(cols.map((c) => c.key));
      for (const [i, c] of cards.entries()) {
        if (!colKeys.has(c.column)) fail(`o cartão ${i + 1} aponta para uma coluna que não existe.`);
        if (typeof c.title !== 'string' || !c.title.trim()) fail(`o cartão ${i + 1} não tem título.`);
        if (c.dueDate != null && !isDate(c.dueDate)) fail(`o cartão ${i + 1} tem prazo inválido.`);
        if (c.checklist !== undefined) arr(c.checklist, `checklist do cartão ${i + 1}`, LIMITS.checklist);
      }
      return transaction(db, () => {
        let created;
        try {
          created = k.createBoard({ name: String(data.name ?? 'Quadro importado'), columns: cols.map((c) => ({ name: c.name, wipLimit: c.wipLimit ?? null, done: Boolean(c.done) })) });
        } catch (e) {
          if (e.status === 422) fail(`coluna ou nome inválido (${Object.values(e.details ?? {}).join(' ')})`);
          throw e;
        }
        const boardId = created.board.id;
        const colMap = new Map(cols.map((c, i) => [c.key, created.columns[i].id]));
        const labelMap = new Map();
        for (const l of labels) {
          try {
            labelMap.set(l.key, k.addLabel(boardId, { name: l.name, color: l.color }).id);
          } catch (e) {
            fail(`etiqueta ${quote(String(l.name))}: ${Object.values(e.details ?? {}).join(' ') || e.message}`);
          }
        }
        const personMap = new Map();
        for (const p of people) {
          try {
            personMap.set(p.key, k.addPerson(boardId, { name: p.name }).id);
          } catch (e) {
            fail(`pessoa ${quote(String(p.name))}: ${Object.values(e.details ?? {}).join(' ') || e.message}`);
          }
        }
        const ranks = new Map();
        for (const c of cards) {
          const colId = colMap.get(c.column);
          const prev = ranks.get(colId) ?? null;
          const rank = rankBetween(prev, null);
          ranks.set(colId, rank);
          const at = typeof c.createdAt === 'string' && !Number.isNaN(Date.parse(c.createdAt)) ? new Date(c.createdAt).toISOString() : iso();
          const title = c.title.trim().slice(0, LIMITS.title);
          const cardId = Number(
            db
              .prepare('INSERT INTO cards (board_id, column_id, title, description, rank, assignee_id, due_date, created_at, updated_at, completed_at, archived_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
              .run(
                boardId,
                colId,
                title,
                String(c.description ?? '').slice(0, LIMITS.description),
                rank,
                personMap.get(c.assignee) ?? null,
                c.dueDate ?? null,
                at,
                at,
                typeof c.completedAt === 'string' && !Number.isNaN(Date.parse(c.completedAt)) ? new Date(c.completedAt).toISOString() : null,
                c.archived ? iso() : null,
              ).lastInsertRowid,
          );
          for (const l of c.labels ?? []) if (labelMap.has(l)) db.prepare('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?,?)').run(cardId, labelMap.get(l));
          (c.checklist ?? []).forEach((it, idx) => {
            const t = String(it?.text ?? '').trim().slice(0, LIMITS.checkText);
            if (t) db.prepare('INSERT INTO checklist (card_id, text, done, position) VALUES (?,?,?,?)').run(cardId, t, it.done ? 1 : 0, idx + 1);
          });
        }
        log(boardId, null, 'board_imported', `importou o quadro com ${cards.length} cartão(ões)`, null);
        return k.board(boardId);
      });
    },

    daysLate: (card) => (card.dueDate ? daysBetween(card.dueDate, today()) : null),
    byRank,
    isRank,
    db,
    close: () => db.close(),
  };
  return k;
}
