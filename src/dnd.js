/**
 * Arrastar e soltar cartões entre colunas — mouse, toque e teclado.
 *
 * Não usa a API de drag and drop do HTML (que não funciona com toque): usa Pointer Events.
 * - Mouse/caneta: começa ao mover 5 px com o botão apertado.
 * - Toque: segure ~0,25 s (antes disso, o dedo rola a tela normalmente).
 * - Teclado: Espaço pega o cartão; setas movem (↑↓ na coluna, ←→ entre colunas);
 *   Espaço ou Enter solta; Esc cancela. Cada passo é anunciado para leitores de tela.
 *
 * O módulo só cuida do gesto e devolve onde o cartão caiu: { cardId, columnId, afterId, beforeId }.
 * Quem chama decide (e desenha de novo).
 */
const INTERACTIVE = 'button, a, input, textarea, select, label, [data-nodrag]';
const HOLD_MS = 250;

export function enableDrag(board, { onDrop, onCancel, canDrop = () => true, announce = () => {}, describe }) {
  let pending = null; // pointerdown que ainda pode virar arrasto
  let drag = null; // arrasto em andamento
  let lifted = null; // arrasto pelo teclado
  let suppressClick = false;

  const cardsIn = (list, except) => [...list.querySelectorAll('.card')].filter((c) => c !== except && !c.hidden);
  const colOf = (el) => el.closest('.col');
  const idOf = (el) => (el ? Number(el.dataset.id) : null);
  const where = (card) => {
    const col = colOf(card);
    const list = col.querySelector('.col__cards');
    const siblings = cardsIn(list, null);
    return { col, index: siblings.indexOf(card), total: siblings.length };
  };
  const neighbors = (node, except) => {
    let prev = node.previousElementSibling;
    while (prev && (!prev.classList.contains('card') || prev === except || prev.hidden)) prev = prev.previousElementSibling;
    let next = node.nextElementSibling;
    while (next && (!next.classList.contains('card') || next === except || next.hidden)) next = next.nextElementSibling;
    return { afterId: idOf(prev), beforeId: idOf(next) };
  };

  // ------------------------------------------------ ponteiro (mouse, caneta, toque)
  board.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || lifted || drag) return;
    const card = e.target.closest('.card');
    if (!card || e.target.closest(INTERACTIVE)) return;
    pending = { card, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType === 'touch' };
    if (pending.touch) {
      pending.timer = setTimeout(() => pending && start(pending.x, pending.y), HOLD_MS);
    }
  });

  const onMove = (e) => {
    if (pending && e.pointerId === pending.id && !drag) {
      const dist = Math.hypot(e.clientX - pending.x, e.clientY - pending.y);
      if (pending.touch) {
        // mexeu antes de segurar o tempo: é rolagem, não arrasto
        if (dist > 8) cancelPending();
      } else if (dist > 5) start(e.clientX, e.clientY);
      return;
    }
    if (!drag || e.pointerId !== drag.pointer) return;
    e.preventDefault();
    drag.x = e.clientX;
    drag.y = e.clientY;
    position();
  };
  const onUp = (e) => {
    if (pending && !drag) return cancelPending();
    if (!drag || e.pointerId !== drag.pointer) return undefined;
    return finish(e.type === 'pointercancel');
  };
  document.addEventListener('pointermove', onMove, { passive: false });
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);
  // com o arrasto por toque ativo, o dedo não pode rolar a página
  document.addEventListener('touchmove', (e) => drag && e.cancelable && e.preventDefault(), { passive: false });
  board.addEventListener('click', (e) => {
    if (suppressClick) {
      e.stopPropagation();
      e.preventDefault();
      suppressClick = false;
    }
  }, true);

  function cancelPending() {
    clearTimeout(pending?.timer);
    pending = null;
  }

  function start(x, y) {
    const { card } = pending;
    clearTimeout(pending.timer);
    const rect = card.getBoundingClientRect();
    const ghost = card.cloneNode(true);
    ghost.classList.add('card--ghost');
    ghost.removeAttribute('id');
    Object.assign(ghost.style, { width: `${rect.width}px`, left: `${rect.left}px`, top: `${rect.top}px` });
    document.body.append(ghost);
    const placeholder = document.createElement('div');
    placeholder.className = 'card-placeholder';
    placeholder.style.height = `${rect.height}px`;
    card.after(placeholder);
    card.classList.add('is-dragging');
    document.body.classList.add('dragging');
    const origin = where(card);
    drag = { card, ghost, placeholder, pointer: pending.id, x, y, dx: x - rect.left, dy: y - rect.top, originCol: origin.col, originNeighbors: neighbors(card, card) };
    pending = null;
    navigator.vibrate?.(10);
    announce(`Arrastando “${describe(card)}”.`);
    loop();
  }

  function position() {
    const { ghost, placeholder, card, x, y } = drag;
    ghost.style.transform = `translate(${x - drag.dx - parseFloat(ghost.style.left)}px, ${y - drag.dy - parseFloat(ghost.style.top)}px) rotate(2deg)`;
    const under = document.elementsFromPoint(x, y).find((el) => el.classList?.contains('col'));
    if (!under) return;
    const list = under.querySelector('.col__cards');
    const cards = cardsIn(list, card);
    const before = cards.find((c) => {
      const r = c.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    if (before) {
      if (placeholder.nextElementSibling !== before) list.insertBefore(placeholder, before);
    } else if (placeholder.parentElement !== list || placeholder !== list.lastElementChild) list.append(placeholder);
    const verdict = under === drag.originCol ? true : canDrop(idOf(card), Number(under.dataset.col));
    board.querySelectorAll('.col.is-blocked').forEach((c) => c !== under && c.classList.remove('is-blocked'));
    under.classList.toggle('is-blocked', verdict !== true);
    drag.blocked = verdict === true ? null : verdict;
  }

  // rolagem automática perto das bordas do quadro e da coluna
  function loop() {
    if (!drag) return;
    const r = board.getBoundingClientRect();
    const edge = 60;
    if (drag.x < r.left + edge) board.scrollLeft -= 12;
    else if (drag.x > r.right - edge) board.scrollLeft += 12;
    const list = drag.placeholder.parentElement;
    if (list) {
      const lr = list.getBoundingClientRect();
      if (drag.y < lr.top + 40) list.scrollTop -= 10;
      else if (drag.y > lr.bottom - 40) list.scrollTop += 10;
    }
    requestAnimationFrame(loop);
  }

  function finish(cancelled) {
    const { card, ghost, placeholder, blocked } = drag;
    const col = colOf(placeholder);
    const target = { cardId: idOf(card), columnId: col ? Number(col.dataset.col) : null, ...neighbors(placeholder, card) };
    const unchanged = col === drag.originCol && target.afterId === drag.originNeighbors.afterId && target.beforeId === drag.originNeighbors.beforeId;
    ghost.remove();
    placeholder.remove();
    card.classList.remove('is-dragging');
    document.body.classList.remove('dragging');
    board.querySelectorAll('.col.is-blocked').forEach((c) => c.classList.remove('is-blocked'));
    drag = null;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    if (cancelled || unchanged || !col) return onCancel?.();
    if (blocked) {
      announce(blocked);
      return onCancel?.(blocked);
    }
    return onDrop(target);
  }

  document.addEventListener('keydown', (e) => {
    if (drag && e.key === 'Escape') finish(true);
  });

  // ------------------------------------------------ teclado
  board.addEventListener('keydown', (e) => {
    const card = e.target.closest?.('.card');
    if (!card || e.target !== card) return;
    if (!lifted) {
      if (e.key === ' ') {
        e.preventDefault();
        const w = where(card);
        lifted = { card, originCol: w.col, originNeighbors: neighbors(card, card) };
        card.classList.add('is-lifted');
        card.setAttribute('aria-grabbed', 'true');
        document.body.classList.add('dragging');
        announce(`“${describe(card)}” pego. ${spot(card)} Setas movem, Espaço solta, Esc cancela.`);
      }
      return;
    }
    const cols = [...board.querySelectorAll('.col')];
    const w = where(card);
    const list = w.col.querySelector('.col__cards');
    const siblings = cardsIn(list, card);
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const i = e.key === 'ArrowUp' ? w.index - 1 : w.index + 1;
      if (i < 0 || i > siblings.length) return;
      if (e.key === 'ArrowUp') list.insertBefore(card, siblings[i]);
      else siblings[w.index] ? siblings[w.index].after(card) : list.append(card);
      card.focus();
      announce(spot(card));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = cols[cols.indexOf(w.col) + (e.key === 'ArrowLeft' ? -1 : 1)];
      if (!next) return;
      const nl = next.querySelector('.col__cards');
      const others = cardsIn(nl, card);
      const ref = others[Math.min(w.index, others.length)];
      if (ref) nl.insertBefore(card, ref);
      else nl.append(card);
      card.focus();
      const verdict = next === lifted.originCol ? true : canDrop(idOf(card), Number(next.dataset.col));
      board.querySelectorAll('.col.is-blocked').forEach((c) => c.classList.remove('is-blocked'));
      if (verdict !== true) next.classList.add('is-blocked');
      lifted.blocked = verdict === true ? null : verdict;
      announce(verdict === true ? spot(card) : `${spot(card)} ${verdict}`);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      dropKeyboard(false);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      dropKeyboard(true);
    } else if (e.key === 'Tab') {
      dropKeyboard(true);
    }
  });

  function spot(card) {
    const w = where(card);
    return `Coluna ${w.col.dataset.name}, posição ${w.index + 1} de ${w.total}.`;
  }

  function dropKeyboard(cancelled) {
    const { card, originCol, originNeighbors, blocked } = lifted;
    lifted = null;
    card.classList.remove('is-lifted');
    card.removeAttribute('aria-grabbed');
    document.body.classList.remove('dragging');
    board.querySelectorAll('.col.is-blocked').forEach((c) => c.classList.remove('is-blocked'));
    const col = colOf(card);
    const target = { cardId: idOf(card), columnId: Number(col.dataset.col), ...neighbors(card, card), keyboard: true };
    const unchanged = col === originCol && target.afterId === originNeighbors.afterId && target.beforeId === originNeighbors.beforeId;
    if (cancelled || unchanged) {
      if (cancelled) announce('Movimento cancelado.');
      return onCancel?.(null, { keyboard: true, cardId: target.cardId });
    }
    if (blocked) {
      announce(blocked);
      return onCancel?.(blocked, { keyboard: true, cardId: target.cardId });
    }
    return onDrop(target);
  }

  return {
    get busy() {
      return Boolean(drag || lifted || pending);
    },
  };
}
