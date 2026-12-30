import '@fontsource/schibsted-grotesk/400.css';
import '@fontsource/schibsted-grotesk/500.css';
import '@fontsource/schibsted-grotesk/700.css';
import '@fontsource/fragment-mono/400.css';
import './style.css';
import { $, $$, fill, h, toast } from './dom.js';
import { api, getWho, setKey, setWho, showErrors, store } from './api.js';
import { enableDrag } from './dnd.js';
import { formatDate, daysBetween } from '../server/shared/dates.js';

let dnd = null;
const S = {
  config: null,
  boards: [],
  boardId: null,
  data: null, // { board, columns, labels, people, cards, stats }
  filters: { q: '', labels: new Set(), person: '', late: false },
  openCard: null, // cartão aberto na gaveta (versão completa)
  adding: null, // coluna com o formulário de cartão novo aberto
  panel: null,
};
const announce = (t) => {
  $('#live').textContent = '';
  setTimeout(() => ($('#live').textContent = t), 30);
};
const label = (id) => S.data.labels.find((l) => l.id === id);
const person = (id) => S.data.people.find((p) => p.id === id);
const column = (id) => S.data.columns.find((c) => c.id === id);
const initials = (name) =>
  String(name)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
const shortDate = (iso) => formatDate(iso).slice(0, 5);

// ------------------------------------------------------------------ carregar
async function boot() {
  try {
    S.config = await api('/config');
    S.boards = await api('/quadros');
    const saved = Number(store.get('kanban:quadro'));
    const fromHash = Number(/^#q\/(\d+)/.exec(location.hash)?.[1]);
    const first = S.boards.find((b) => b.id === fromHash) ?? S.boards.find((b) => b.id === saved) ?? S.boards[0];
    if (first) await openBoard(first.id);
    else renderEmpty();
    document.body.dataset.state = 'pronto';
  } catch (err) {
    if (err.status !== 401) toast(err.message);
  }
}

$('#keybar').addEventListener('submit', (e) => {
  e.preventDefault();
  setKey($('#key').value.trim());
  $('#keybar').hidden = true;
  boot();
});

async function openBoard(id) {
  S.boardId = id;
  store.set('kanban:quadro', String(id));
  history.replaceState(null, '', `#q/${id}`);
  closeDrawer();
  await load();
}

/** Recarrega o quadro do servidor e desenha. */
async function load() {
  S.data = await api(`/quadros/${S.boardId}`);
  render();
}

function renderEmpty() {
  fill($('#board-select'));
  fill($('#board'), h('div', { class: 'empty' }, h('p', { class: 'empty__big' }, 'Nenhum quadro ainda.'), h('button', { type: 'button', class: 'btn', onclick: newBoardPanel }, 'Criar o primeiro quadro')));
}

// ------------------------------------------------------------------ desenhar
function render() {
  // no meio de um arrasto, redesenhar trocaria os elementos sob o dedo/teclado: espera soltar
  if (dnd?.busy) {
    S.renderLater = true;
    return;
  }
  S.renderLater = false;
  const { board, columns, cards, stats, people, labels } = S.data;
  fill(
    $('#board-select'),
    S.boards.map((b) => h('option', { value: String(b.id), selected: b.id === board.id }, b.name)),
  );
  document.title = `${board.name} · Kanban`;
  fill(
    $('#stats'),
    stat('Em aberto', stats.open),
    stat('Atrasados', stats.overdue, stats.overdue ? 'is-bad' : ''),
    stat('Concluídos (30 dias)', stats.doneLast30),
    stat('Tempo médio até concluir', stats.avgLeadDays === null ? '—' : `${String(stats.avgLeadDays).replace('.', ',')} d`),
  );
  const who = getWho();
  fill($('#who'), h('option', { value: '' }, '—'), people.map((p) => h('option', { value: p.name, selected: p.name === who }, p.name.split(' ')[0])));
  // filtros que dependem do quadro
  for (const id of [...S.filters.labels]) if (!label(id)) S.filters.labels.delete(id);
  fill(
    $('#f-labels'),
    labels.map((l) =>
      h('button', { type: 'button', class: `chip chip--${l.color}`, dataset: { label: String(l.id) }, 'aria-pressed': String(S.filters.labels.has(l.id)), onclick: () => toggleLabelFilter(l.id) }, l.name),
    ),
  );
  const fp = $('#f-person');
  const keep = fp.value;
  fill(fp, h('option', { value: '' }, 'Todas as pessoas'), h('option', { value: 'ninguem' }, 'Sem responsável'), people.map((p) => h('option', { value: String(p.id) }, p.name)));
  fp.value = [...fp.options].some((o) => o.value === keep) ? keep : '';
  $('#f-clear').hidden = !filtering();

  const focused = document.activeElement?.closest?.('.card')?.dataset.id;
  fill(
    $('#board'),
    columns.map((col) => renderColumn(col, cards.filter((c) => c.columnId === col.id))),
  );
  if (focused) $(`.card[data-id="${focused}"]`)?.focus();
  if (S.adding) $(`.col[data-col="${S.adding}"] .add textarea`)?.focus();
}

const stat = (name, value, cls = '') => h('div', { class: `stat ${cls}` }, h('dt', {}, name), h('dd', {}, String(value)));

const filtering = () => Boolean(S.filters.q || S.filters.labels.size || S.filters.person || S.filters.late);
function visible(card) {
  const f = S.filters;
  if (f.q && !card.title.toLowerCase().includes(f.q.toLowerCase())) return false;
  if (f.labels.size && ![...f.labels].every((l) => card.labelIds.includes(l))) return false;
  if (f.person === 'ninguem' && card.assigneeId) return false;
  if (f.person && f.person !== 'ninguem' && card.assigneeId !== Number(f.person)) return false;
  if (f.late && !card.overdue) return false;
  return true;
}

function renderColumn(col, cards) {
  const shown = cards.filter(visible);
  const hidden = cards.length - shown.length;
  const full = col.wipLimit !== null && cards.length >= col.wipLimit;
  const over = col.wipLimit !== null && cards.length > col.wipLimit;
  return h(
    'section',
    { class: ['col', full && 'is-full', over && 'is-over', col.done && 'is-done'].filter(Boolean).join(' '), dataset: { col: String(col.id), name: col.name }, 'aria-labelledby': `col-${col.id}` },
    h(
      'header',
      { class: 'col__head' },
      h('h2', { id: `col-${col.id}` }, col.name),
      h(
        'span',
        { class: 'col__count', title: col.wipLimit !== null ? `Limite de ${col.wipLimit} cartões em andamento` : 'Sem limite' },
        col.wipLimit !== null ? `${cards.length}/${col.wipLimit}` : String(cards.length),
      ),
      col.done && h('span', { class: 'col__done', title: 'Cartões que chegam aqui contam como concluídos' }, '✓'),
    ),
    h('div', { class: 'col__cards', role: 'list' }, shown.map(renderCard)),
    hidden > 0 && h('p', { class: 'col__hidden' }, `${hidden} oculto(s) pelo filtro`),
    S.adding === col.id ? addForm(col) : h('button', { type: 'button', class: 'col__add', disabled: full, title: full ? 'Coluna no limite' : null, onclick: () => ((S.adding = col.id), render()) }, full ? 'Coluna no limite' : '+ Adicionar cartão'),
  );
}

function renderCard(card) {
  const assignee = card.assigneeId && person(card.assigneeId);
  const late = card.overdue ? daysBetween(card.dueDate, S.data.board.today) : 0;
  return h(
    'article',
    {
      class: ['card', card.overdue && 'is-overdue', card.dueSoon && 'is-soon'].filter(Boolean).join(' '),
      dataset: { id: String(card.id) },
      tabindex: '0',
      role: 'listitem',
      'aria-describedby': 'dnd-help',
      onclick: () => openDrawer(card.id),
      onkeydown: (e) => e.key === 'Enter' && !document.body.classList.contains('dragging') && openDrawer(card.id),
    },
    card.labelIds.length > 0 && h('div', { class: 'card__labels' }, card.labelIds.map((id) => label(id) && h('span', { class: `tag tag--${label(id).color}` }, label(id).name))),
    h('h3', { class: 'card__title' }, card.title),
    h(
      'div',
      { class: 'card__meta' },
      card.dueDate &&
        h(
          'span',
          { class: `due ${card.overdue ? 'due--late' : card.dueSoon ? 'due--soon' : ''}`, title: card.overdue ? `Atrasado ${late} dia(s)` : 'Prazo' },
          card.overdue ? `${shortDate(card.dueDate)} · ${late}d atrasado` : shortDate(card.dueDate),
        ),
      card.checklist.total > 0 && h('span', { class: `check ${card.checklist.done === card.checklist.total ? 'check--done' : ''}`, title: 'Checklist' }, `☑ ${card.checklist.done}/${card.checklist.total}`),
      card.hasDescription && h('span', { class: 'desc', title: 'Tem descrição', 'aria-label': 'Tem descrição' }, '≡'),
      assignee && h('span', { class: 'avatar', title: assignee.name }, initials(assignee.name)),
    ),
  );
}

function addForm(col) {
  const area = h('textarea', { name: 'title', rows: '2', maxlength: String(S.config.limits.title), placeholder: 'Título do cartão', 'aria-label': `Novo cartão em ${col.name}` });
  const form = h(
    'form',
    { class: 'add' },
    area,
    h('div', { class: 'add__acts' }, h('button', { class: 'btn btn--sm' }, 'Adicionar'), h('button', { type: 'button', class: 'link', onclick: () => ((S.adding = null), render()) }, 'Cancelar')),
  );
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (form.requestSubmit) form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true }));
    } else if (e.key === 'Escape') {
      S.adding = null;
      render();
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = area.value.trim();
    if (!title) return;
    try {
      await api(`/quadros/${S.boardId}/cartoes`, { method: 'POST', body: { columnId: col.id, title } });
      area.value = '';
      await load();
    } catch (err) {
      toast(err.message);
    }
  });
  return form;
}

// ------------------------------------------------------------------ arrastar e soltar
dnd = enableDrag($('#board'), {
  describe: (el) => S.data.cards.find((c) => c.id === Number(el.dataset.id))?.title ?? 'cartão',
  announce,
  canDrop(cardId, columnId) {
    const col = column(columnId);
    const count = S.data.cards.filter((c) => c.columnId === columnId && c.id !== cardId).length;
    return col.wipLimit !== null && count >= col.wipLimit ? `A coluna ${col.name} está no limite (${col.wipLimit}).` : true;
  },
  onCancel(reason, opts) {
    if (reason) toast(reason);
    render();
    if (opts?.keyboard) $(`.card[data-id="${opts.cardId}"]`)?.focus();
  },
  async onDrop({ cardId, columnId, afterId, beforeId, keyboard }) {
    // otimista: mostra no lugar novo já; se o servidor recusar, volta
    const before = S.data.cards.map((c) => ({ ...c }));
    const card = S.data.cards.find((c) => c.id === cardId);
    const from = column(card.columnId);
    const to = column(columnId);
    S.data.cards.splice(S.data.cards.indexOf(card), 1);
    card.columnId = columnId;
    const ref = afterId ? S.data.cards.findIndex((c) => c.id === afterId) + 1 : beforeId ? S.data.cards.findIndex((c) => c.id === beforeId) : S.data.cards.length;
    S.data.cards.splice(ref, 0, card);
    render();
    $(`.card[data-id="${cardId}"]`)?.focus();
    announce(from.id === to.id ? `“${card.title}” reposicionado em ${to.name}.` : `“${card.title}” movido de ${from.name} para ${to.name}.`);
    try {
      await api(`/cartoes/${cardId}/mover`, { method: 'POST', body: { columnId, afterId, beforeId } });
      await load();
      if (keyboard) $(`.card[data-id="${cardId}"]`)?.focus();
    } catch (err) {
      S.data.cards = before;
      render();
      toast(err.message);
      announce(`Não deu para mover: ${err.message}`);
      if (err.code === 'stale_position') load();
    }
  },
});

// ------------------------------------------------------------------ gaveta do cartão
async function openDrawer(id) {
  try {
    S.openCard = await api(`/cartoes/${id}`);
  } catch (err) {
    return toast(err.message);
  }
  closePanel();
  $('#drawer').hidden = false;
  renderDrawer();
  $('#drawer-title')?.focus();
  return undefined;
}
function closeDrawer() {
  const id = S.openCard?.id;
  S.openCard = null;
  $('#drawer').hidden = true;
  if (id) $(`.card[data-id="${id}"]`)?.focus();
}

/** Salva campos do cartão aberto com a versão atual; 409 mostra a versão de quem mudou antes. */
async function saveCard(fields) {
  const card = S.openCard;
  try {
    S.openCard = await api(`/cartoes/${card.id}`, { method: 'PATCH', body: { version: card.version, ...fields } });
    renderDrawer();
    await load();
    return true;
  } catch (err) {
    if (err.code === 'version_conflict') {
      S.openCard = err.details.card;
      renderDrawer();
      toast(err.message);
      await load();
    } else if (err.status === 422) {
      toast(Object.values(err.details ?? {}).join(' ') || err.message);
    } else toast(err.message);
    return false;
  }
}

async function cardAction(path, opts = {}) {
  try {
    const card = await api(path, opts);
    if (card?.id && card.items) S.openCard = card;
    renderDrawer();
    await load();
    return card;
  } catch (err) {
    toast(err.message);
    return null;
  }
}

function renderDrawer() {
  const c = S.openCard;
  if (!c) return;
  const { columns, labels, people } = S.data;
  const title = h('textarea', { id: 'drawer-title', class: 'drawer__title', rows: '2', maxlength: String(S.config.limits.title), 'aria-label': 'Título', value: c.title });
  title.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), title.blur()));
  title.addEventListener('change', () => title.value.trim() && title.value.trim() !== c.title && saveCard({ title: title.value }));
  const desc = h('textarea', { class: 'drawer__desc', rows: '5', maxlength: String(S.config.limits.description), placeholder: 'Detalhes, links, critérios de aceite…', 'aria-label': 'Descrição', value: c.description });
  desc.addEventListener('change', () => desc.value !== c.description && saveCard({ description: desc.value }));
  const done = c.items.filter((i) => i.done).length;
  const newItem = h('input', { name: 'text', placeholder: 'Novo item', maxlength: String(S.config.limits.checkText), 'aria-label': 'Novo item do checklist' });
  const itemForm = h('form', { class: 'check-add' }, newItem, h('button', { class: 'btn btn--sm' }, 'Adicionar'));
  itemForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!newItem.value.trim()) return;
    await cardAction(`/cartoes/${c.id}/checklist`, { method: 'POST', body: { text: newItem.value } });
    $('.check-add input')?.focus();
  });
  fill(
    $('#drawer-body'),
    h(
      'header',
      { class: 'drawer__head' },
      h('span', { class: 'drawer__where' }, `#${c.id} · em `, h('strong', {}, column(c.columnId)?.name ?? '—'), c.archivedAt ? ' · arquivado' : ''),
      h('button', { type: 'button', class: 'icon', 'aria-label': 'Fechar', onclick: closeDrawer }, '×'),
    ),
    title,
    h(
      'div',
      { class: 'drawer__grid' },
      h(
        'label',
        {},
        'Coluna',
        h(
          'select',
          {
            disabled: Boolean(c.archivedAt),
            onchange: async (e) => {
              await cardAction(`/cartoes/${c.id}/mover`, { method: 'POST', body: { columnId: Number(e.target.value) } });
              S.openCard = await api(`/cartoes/${c.id}`);
              renderDrawer();
            },
          },
          columns.map((col) => h('option', { value: String(col.id), selected: col.id === c.columnId }, col.wipLimit !== null ? `${col.name} (${col.count}/${col.wipLimit})` : col.name)),
        ),
      ),
      h(
        'label',
        {},
        'Responsável',
        h('select', { onchange: (e) => saveCard({ assigneeId: e.target.value ? Number(e.target.value) : null }) }, h('option', { value: '' }, 'Ninguém'), people.map((p) => h('option', { value: String(p.id), selected: p.id === c.assigneeId }, p.name))),
      ),
      h('label', {}, 'Prazo', h('input', { type: 'date', value: c.dueDate ?? '', onchange: (e) => saveCard({ dueDate: e.target.value || null }) }), c.overdue && h('small', { class: 'late' }, `atrasado ${daysBetween(c.dueDate, S.data.board.today)} dia(s)`)),
    ),
    h(
      'fieldset',
      { class: 'drawer__labels' },
      h('legend', {}, 'Etiquetas'),
      labels.length
        ? labels.map((l) =>
            h(
              'button',
              {
                type: 'button',
                class: `chip chip--${l.color}`,
                'aria-pressed': String(c.labelIds.includes(l.id)),
                onclick: () => saveCard({ labelIds: c.labelIds.includes(l.id) ? c.labelIds.filter((x) => x !== l.id) : [...c.labelIds, l.id] }),
              },
              l.name,
            ),
          )
        : h('p', { class: 'muted' }, 'Crie etiquetas em Configurar.'),
    ),
    h('h3', { class: 'drawer__sub' }, 'Descrição'),
    desc,
    h('h3', { class: 'drawer__sub' }, `Checklist ${c.items.length ? `· ${done}/${c.items.length}` : ''}`),
    c.items.length > 0 && h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(c.items.length), 'aria-valuenow': String(done) }, h('span', { style: `width:${(done / c.items.length) * 100}%` })),
    h(
      'ul',
      { class: 'checklist' },
      c.items.map((i) =>
        h(
          'li',
          { class: i.done ? 'is-done' : '' },
          h('label', {}, h('input', { type: 'checkbox', checked: i.done, onchange: (e) => cardAction(`/checklist/${i.id}`, { method: 'PATCH', body: { done: e.target.checked } }) }), h('span', {}, i.text)),
          h('button', { type: 'button', class: 'icon icon--sm', 'aria-label': `Remover “${i.text}”`, onclick: () => cardAction(`/checklist/${i.id}`, { method: 'DELETE' }) }, '×'),
        ),
      ),
    ),
    itemForm,
    h('h3', { class: 'drawer__sub' }, 'Histórico'),
    h('ol', { class: 'feed' }, c.activity.length ? c.activity.map(feedItem) : h('li', { class: 'muted' }, 'Nada ainda.')),
    h(
      'footer',
      { class: 'drawer__foot' },
      c.archivedAt
        ? h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => cardAction(`/cartoes/${c.id}/restaurar`, { method: 'POST' }).then((r) => r && openDrawer(c.id)) }, 'Restaurar')
        : h(
            'button',
            {
              type: 'button',
              class: 'btn btn--ghost',
              onclick: async () => {
                if (await cardAction(`/cartoes/${c.id}/arquivar`, { method: 'POST' })) {
                  toast(`“${c.title}” foi para o arquivo.`);
                  closeDrawer();
                }
              },
            },
            'Arquivar',
          ),
      h('small', { class: 'muted' }, `Criado em ${new Date(c.createdAt).toLocaleDateString('pt-BR')}${c.completedAt ? ` · concluído em ${new Date(c.completedAt).toLocaleDateString('pt-BR')}` : ''}`),
    ),
  );
}

const when = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const feedItem = (a) => h('li', {}, h('span', {}, a.actor ? h('strong', {}, a.actor, ' ') : h('strong', {}, 'Alguém '), a.text), h('time', { datetime: a.createdAt }, when(a.createdAt)));

// ------------------------------------------------------------------ painéis laterais
function openPanel(name, title, ...content) {
  S.panel = name;
  closeDrawer();
  $('#panel-title').textContent = title;
  fill($('#panel-body'), content);
  $('#panel').hidden = false;
  $$('[data-panel]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.panel === name)));
}
function closePanel() {
  S.panel = null;
  $('#panel').hidden = true;
  $$('[data-panel]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
}
$('#panel-close').addEventListener('click', closePanel);
$$('[data-panel]').forEach((b) => b.addEventListener('click', () => (S.panel === b.dataset.panel ? closePanel() : showPanel(b.dataset.panel))));

async function showPanel(name) {
  try {
    if (name === 'atividade') {
      const items = await api(`/quadros/${S.boardId}/atividade`);
      openPanel(name, 'Atividade', h('ol', { class: 'feed' }, items.length ? items.map(feedItem) : h('li', { class: 'muted' }, 'Nada ainda.')));
    } else if (name === 'arquivo') {
      const items = await api(`/quadros/${S.boardId}/arquivo`);
      openPanel(name, 'Arquivo', items.length ? h('ul', { class: 'archive' }, items.map(archivedItem)) : h('p', { class: 'muted' }, 'Nenhum cartão arquivado.'));
    } else if (name === 'configurar') openPanel(name, 'Configurar quadro', ...settings());
  } catch (err) {
    toast(err.message);
  }
}

function archivedItem(c) {
  let confirm = false;
  const del = h('button', { type: 'button', class: 'btn btn--sm btn--danger-ghost' }, 'Apagar');
  del.addEventListener('click', async () => {
    if (!confirm) {
      confirm = true;
      del.textContent = 'Apagar de vez?';
      return;
    }
    try {
      await api(`/cartoes/${c.id}`, { method: 'DELETE' });
      await load();
      showPanel('arquivo');
    } catch (err) {
      toast(err.message);
    }
  });
  return h(
    'li',
    {},
    h('span', { class: 'archive__title' }, c.title, h('small', {}, `${column(c.columnId)?.name ?? ''} · arquivado em ${new Date(c.archivedAt).toLocaleDateString('pt-BR')}`)),
    h(
      'span',
      { class: 'archive__acts' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--sm',
          onclick: async () => {
            try {
              const r = await api(`/cartoes/${c.id}/restaurar`, { method: 'POST' });
              if (r.overLimit) toast(`Restaurado, mas ${column(r.columnId).name} passou do limite.`);
              await load();
              showPanel('arquivo');
            } catch (err) {
              toast(err.message);
            }
          },
        },
        'Restaurar',
      ),
      del,
    ),
  );
}

function settings() {
  const { board, columns, labels, people } = S.data;
  const rename = h('form', { class: 'row' }, h('label', {}, 'Nome do quadro', h('input', { name: 'name', value: board.name, maxlength: '80' })), h('button', { class: 'btn btn--sm' }, 'Salvar'));
  rename.addEventListener('submit', (e) => submitTo(e, rename, `/quadros/${board.id}`, 'PATCH', async () => ((S.boards = await api('/quadros')), toast('Nome salvo.'))));

  const colRows = columns.map((c, i) => {
    const f = h(
      'form',
      { class: 'colrow' },
      h('label', {}, 'Nome', h('input', { name: 'name', value: c.name, maxlength: '40' })),
      h('label', { class: 'narrow' }, 'Limite', h('input', { name: 'wipLimit', type: 'number', min: '1', max: '99', value: c.wipLimit ?? '', placeholder: '—' })),
      h('label', { class: 'check-inline' }, h('input', { type: 'checkbox', name: 'done', checked: c.done }), 'Concluída'),
      h(
        'span',
        { class: 'colrow__acts' },
        h('button', { class: 'btn btn--sm' }, 'Salvar'),
        h('button', { type: 'button', class: 'icon icon--sm', 'aria-label': `Mover ${c.name} para a esquerda`, disabled: i === 0, onclick: () => moveColumn(c.id, columns[i - 2]?.id ?? null) }, '←'),
        h('button', { type: 'button', class: 'icon icon--sm', 'aria-label': `Mover ${c.name} para a direita`, disabled: i === columns.length - 1, onclick: () => moveColumn(c.id, columns[i + 1].id) }, '→'),
        h('button', { type: 'button', class: 'icon icon--sm', 'aria-label': `Apagar a coluna ${c.name}`, onclick: () => deleteColumn(c) }, '🗑'),
      ),
    );
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = { name: f.elements.name.value, wipLimit: f.elements.wipLimit.value === '' ? null : Number(f.elements.wipLimit.value), done: f.elements.done.checked };
      api(`/colunas/${c.id}`, { method: 'PATCH', body })
        .then(async (r) => {
          toast(r.overLimit ? `Salvo. A coluna já tem mais cartões que o limite: novos cartões só entram quando sair algum.` : 'Coluna salva.');
          await load();
          showPanel('configurar');
        })
        .catch((err) => showErrors(f, err));
    });
    return f;
  });
  const newCol = h('form', { class: 'row' }, h('label', {}, 'Nova coluna', h('input', { name: 'name', maxlength: '40', placeholder: 'ex.: Testes' })), h('button', { class: 'btn btn--sm' }, 'Criar'));
  newCol.addEventListener('submit', (e) => submitTo(e, newCol, `/quadros/${board.id}/colunas`, 'POST'));

  const newLabel = h(
    'form',
    { class: 'row' },
    h('label', {}, 'Nova etiqueta', h('input', { name: 'name', maxlength: '30' })),
    h('label', { class: 'narrow' }, 'Cor', h('select', { name: 'color' }, S.config.colors.map((c) => h('option', { value: c }, c)))),
    h('button', { class: 'btn btn--sm' }, 'Criar'),
  );
  newLabel.addEventListener('submit', (e) => submitTo(e, newLabel, `/quadros/${board.id}/etiquetas`, 'POST'));
  const newPerson = h('form', { class: 'row' }, h('label', {}, 'Nova pessoa', h('input', { name: 'name', maxlength: '60' })), h('button', { class: 'btn btn--sm' }, 'Adicionar'));
  newPerson.addEventListener('submit', (e) => submitTo(e, newPerson, `/quadros/${board.id}/pessoas`, 'POST'));

  const del = h('form', { class: 'row' }, h('label', {}, `Para apagar, digite “${board.name}”`, h('input', { name: 'confirm', autocomplete: 'off' })), h('button', { class: 'btn btn--sm btn--danger-ghost' }, 'Apagar quadro'));
  del.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/quadros/${board.id}`, { method: 'DELETE', body: { confirm: del.elements.confirm.value } });
      closePanel();
      S.boards = await api('/quadros');
      if (S.boards[0]) await openBoard(S.boards[0].id);
      else renderEmpty();
      toast('Quadro apagado.');
    } catch (err) {
      showErrors(del, err);
    }
  });

  const importInput = h('input', { type: 'file', accept: 'application/json,.json', class: 'sr-only', id: 'import-file' });
  importInput.addEventListener('change', importFile);
  return [
    rename,
    h('h3', { class: 'panel__sub' }, 'Colunas'),
    h('p', { class: 'muted small' }, 'Limite = quantos cartões podem ficar na coluna ao mesmo tempo (WIP). "Concluída" conta o tempo até terminar.'),
    colRows,
    newCol,
    h('h3', { class: 'panel__sub' }, 'Etiquetas'),
    h('ul', { class: 'pills' }, labels.map((l) => h('li', {}, h('span', { class: `tag tag--${l.color}` }, l.name), h('button', { type: 'button', class: 'icon icon--sm', 'aria-label': `Apagar etiqueta ${l.name}`, onclick: () => removeThing(`/etiquetas/${l.id}`) }, '×')))),
    newLabel,
    h('h3', { class: 'panel__sub' }, 'Pessoas'),
    h('ul', { class: 'pills' }, people.map((p) => h('li', {}, h('span', { class: 'avatar' }, initials(p.name)), p.name, h('button', { type: 'button', class: 'icon icon--sm', 'aria-label': `Remover ${p.name}`, onclick: () => removeThing(`/pessoas/${p.id}`) }, '×')))),
    newPerson,
    h('h3', { class: 'panel__sub' }, 'Exportar e importar'),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--sm', onclick: exportBoard }, 'Exportar (.json)'),
      h('label', { class: 'btn btn--sm btn--ghost', for: 'import-file' }, 'Importar como quadro novo'),
      importInput,
    ),
    h('h3', { class: 'panel__sub' }, 'Apagar quadro'),
    del,
  ];
}

async function submitTo(e, form, path, method, after) {
  e.preventDefault();
  try {
    await api(path, { method, body: Object.fromEntries(new FormData(form)) });
    await load();
    await after?.();
    render();
    showPanel('configurar');
  } catch (err) {
    showErrors(form, err);
  }
}
async function removeThing(path) {
  try {
    await api(path, { method: 'DELETE' });
    await load();
    showPanel('configurar');
  } catch (err) {
    toast(err.message);
  }
}
async function moveColumn(id, afterId) {
  try {
    await api(`/colunas/${id}/mover`, { method: 'POST', body: { afterId } });
    await load();
    showPanel('configurar');
  } catch (err) {
    toast(err.message);
  }
}
async function deleteColumn(col) {
  const count = S.data.cards.filter((c) => c.columnId === col.id).length;
  const others = S.data.columns.filter((c) => c.id !== col.id);
  const doIt = async (dest) => {
    try {
      await api(`/colunas/${col.id}${dest ? `?destino=${dest}` : ''}`, { method: 'DELETE' });
      await load();
      showPanel('configurar');
    } catch (err) {
      toast(err.message);
    }
  };
  if (!count) return doIt(null);
  const sel = h('select', { name: 'dest' }, others.map((o) => h('option', { value: String(o.id) }, o.name)));
  const f = h('form', { class: 'confirm' }, h('p', {}, `“${col.name}” tem ${count} cartão(ões). Mandar para:`), sel, h('button', { class: 'btn btn--sm btn--danger-ghost' }, 'Apagar coluna'), h('button', { type: 'button', class: 'link', onclick: () => showPanel('configurar') }, 'Cancelar'));
  f.addEventListener('submit', (e) => (e.preventDefault(), doIt(sel.value)));
  $('#panel-body').prepend(f);
  sel.focus();
  return undefined;
}

async function exportBoard() {
  try {
    const res = await api(`/quadros/${S.boardId}/exportar`, { raw: true });
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'kanban.json';
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) {
    toast(err.message);
  }
}
async function importFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('Arquivo maior que 2 MB.');
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error('O arquivo não é um JSON válido.');
    }
    const created = await api('/quadros/importar', { method: 'POST', body: data });
    S.boards = await api('/quadros');
    closePanel();
    await openBoard(created.board.id);
    toast(`Quadro “${created.board.name}” importado.`);
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.value = '';
  }
}

function newBoardPanel() {
  const f = h('form', { class: 'row' }, h('label', {}, 'Nome', h('input', { name: 'name', maxlength: '80', placeholder: 'ex.: Site novo' })), h('button', { class: 'btn btn--sm' }, 'Criar quadro'));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const created = await api('/quadros', { method: 'POST', body: { name: f.elements.name.value } });
      S.boards = await api('/quadros');
      closePanel();
      await openBoard(created.board.id);
    } catch (err) {
      showErrors(f, err);
    }
  });
  openPanel('novo', 'Novo quadro', h('p', { class: 'muted small' }, 'Começa com as colunas A fazer, Fazendo (limite 3) e Concluído. Dá para mudar depois.'), f);
  f.elements.name.focus();
}

// ------------------------------------------------------------------ topo e filtros
$('#board-select').addEventListener('change', (e) => openBoard(Number(e.target.value)));
$('#new-board').addEventListener('click', newBoardPanel);
$('#who').addEventListener('change', (e) => setWho(e.target.value));
$('#q').addEventListener('input', (e) => ((S.filters.q = e.target.value.trim()), render()));
$('#f-person').addEventListener('change', (e) => ((S.filters.person = e.target.value), render()));
$('#f-late').addEventListener('change', (e) => ((S.filters.late = e.target.checked), render()));
$('#f-clear').addEventListener('click', () => {
  S.filters = { q: '', labels: new Set(), person: '', late: false };
  $('#q').value = '';
  $('#f-late').checked = false;
  $('#f-person').value = '';
  render();
});
function toggleLabelFilter(id) {
  if (S.filters.labels.has(id)) S.filters.labels.delete(id);
  else S.filters.labels.add(id);
  render();
  $(`#f-labels [data-label="${id}"]`)?.focus();
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || dnd.busy) return;
  if (!$('#drawer').hidden && !e.target.closest('.add')) closeDrawer();
  else if (!$('#panel').hidden) closePanel();
});

// Outra aba ou pessoa mexeu no quadro? Confere a revisão a cada 5 s (só com a aba visível
// e sem ninguém arrastando ou digitando na gaveta).
setInterval(async () => {
  if (!S.data || document.visibilityState === 'hidden' || dnd.busy || S.adding) return;
  if ($('#drawer').contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName)) return;
  try {
    const { revision } = await api(`/quadros/${S.boardId}/revisao`);
    if (revision === S.data.board.revision) return;
    await load();
    if (S.openCard) {
      S.openCard = await api(`/cartoes/${S.openCard.id}`);
      renderDrawer();
    }
  } catch {
    /* tenta de novo na próxima */
  }
}, 5000);

boot();
