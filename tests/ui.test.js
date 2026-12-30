// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';

const nodeFetch = globalThis.fetch;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const text = (el) => (typeof el === 'string' ? $(el) : el)?.textContent.replace(/\s+/g, ' ').trim();
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error('tempo esgotado');
    await new Promise((r) => setTimeout(r, 15));
  }
};
const submit = (form) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
const col = (id) => $(`.col[data-col="${id}"]`);
const cardsIn = (id) => $$('.card', col(id)).map((c) => text($('.card__title', c)));
const card = (title) => $$('.card').find((c) => text($('.card__title', c)) === title);
const button = (label, root = document) => $$('button', root).find((b) => text(b) === label);
let server, env;
const api = async (method, p, body) => (await nodeFetch(server.base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();

beforeAll(async () => {
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'));
  env = Object.fromEntries(server.output.trim().split(' ').map((kv) => kv.split('=')));
  globalThis.fetch = (u, o) => nodeFetch(server.base + u, o);
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/, '');
  await import('../src/main.js');
  await until(() => document.body.dataset.state === 'pronto');
});
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 200));
  globalThis.fetch = nodeFetch;
  await server?.stop();
});

describe('interface', () => {
  it('mostra colunas com contagem e limite, atrasados destacados e resumo', () => {
    expect($$('.col h2').map(text)).toEqual(['A fazer', 'Fazendo', 'Revisão', 'Concluído']);
    expect(text($('.col__count', col(env.DOING)))).toBe('3/3');
    expect(col(env.DOING).classList.contains('is-full')).toBe(true);
    expect(text($('.col__add', col(env.DOING)))).toBe('Coluna no limite');
    expect(card('Erro 500 ao aplicar cupom expirado').classList.contains('is-overdue')).toBe(true);
    expect(text($('.due--late', card('Política de privacidade revisada pelo jurídico')))).toMatch(/2d atrasado/);
    expect(text('#stats')).toMatch(/Em aberto10Atrasados2Concluídos \(30 dias\)4/);
  });

  it('filtros por texto, etiqueta, pessoa e atraso escondem cartões e avisam quantos', () => {
    $('#f-late').checked = true;
    $('#f-late').dispatchEvent(new Event('change'));
    expect($$('.card').map((c) => text($('.card__title', c))).sort()).toEqual(['Erro 500 ao aplicar cupom expirado', 'Política de privacidade revisada pelo jurídico']);
    expect(text($('.col__hidden', col(env.DONE)))).toBe('4 oculto(s) pelo filtro');
    $('#f-clear').click();
    button('Design', $('#f-labels')).click();
    expect($$('.card').length).toBe(3);
    expect($('#f-labels [aria-pressed="true"]')).toBe(document.activeElement);
    $('#f-clear').click();
    $('#q').value = 'carrinho';
    $('#q').dispatchEvent(new Event('input'));
    expect($$('.card').map((c) => text($('.card__title', c)))).toEqual(['Carrinho: salvar itens entre sessões']);
    $('#f-clear').click();
    expect($$('.card').length).toBe(14);
  });

  it('teclado: Espaço pega, setas movem, Espaço solta — e o servidor grava', async () => {
    const c = card('Testes no iPhone SE (tela pequena)');
    c.focus();
    key(c, ' ');
    expect(c.classList.contains('is-lifted')).toBe(true);
    await until(() => text('#live').includes('pego'));
    key(c, 'ArrowUp');
    key(c, 'ArrowUp');
    await until(() => text('#live') === 'Coluna A fazer, posição 3 de 5.');
    key(c, ' ');
    await until(() => cardsIn(env.TODO)[2] === 'Testes no iPhone SE (tela pequena)' && !$('.is-lifted'));
    const board = await api('GET', `/api/quadros/${env.BOARD}`);
    expect(board.cards.filter((x) => x.columnId === Number(env.TODO)).map((x) => x.title)[2]).toBe('Testes no iPhone SE (tela pequena)');
    expect(document.activeElement.dataset.id).toBe(c.dataset.id);
  });

  it('teclado: coluna cheia é anunciada e o cartão volta; para coluna livre, move', async () => {
    let c = card('Modo escuro');
    c.focus();
    key(c, ' ');
    key(c, 'ArrowRight');
    await until(() => text('#live').includes('está no limite'));
    expect(col(env.DOING).classList.contains('is-blocked')).toBe(true);
    key(c, ' ');
    await until(() => text('#toast').includes('Fazendo está no limite'));
    expect(cardsIn(env.TODO)).toContain('Modo escuro');
    c = card('Textos da loja (App Store e Play Store)');
    c.focus();
    key(c, ' ');
    key(c, 'ArrowRight');
    key(c, 'Enter');
    await until(() => cardsIn(env.DONE).includes('Textos da loja (App Store e Play Store)'));
    await until(() => text($('.col__count', col(env.REVIEW))) === '1/2');
  });

  it('Esc cancela o movimento pelo teclado', async () => {
    const c = card('Pagamento com Pix');
    const before = cardsIn(env.TODO);
    c.focus();
    key(c, ' ');
    key(c, 'ArrowDown');
    key(c, 'Escape');
    await until(() => text('#live') === 'Movimento cancelado.');
    expect(cardsIn(env.TODO)).toEqual(before);
  });

  it('adiciona cartão pela coluna', async () => {
    button('+ Adicionar cartão', col(env.REVIEW)).click();
    const area = $('.add textarea', col(env.REVIEW));
    area.value = 'Revisar acessibilidade';
    submit($('.add', col(env.REVIEW)));
    await until(() => cardsIn(env.REVIEW).includes('Revisar acessibilidade'));
    expect(text($('.col__count', col(env.REVIEW)))).toBe('2/2');
  });

  it('gaveta: edita título e checklist; edição simultânea mostra a versão atual em vez de sobrescrever', async () => {
    card('Pagamento com Pix').click();
    await until(() => !$('#drawer').hidden && $('.checklist li'));
    expect(text('.drawer__where')).toMatch(/em A fazer/);
    $$('.checklist input')[0].click();
    await until(() => text('.drawer__sub:nth-of-type(3)') !== '' && $('.checklist li.is-done'));
    await until(() => text($('.check', card('Pagamento com Pix'))) === '☑ 1/3');
    // outra pessoa muda o título pela API enquanto a gaveta está aberta
    const fresh = await api('GET', `/api/cartoes/${env.PIX}`);
    await api('PATCH', `/api/cartoes/${env.PIX}`, { version: fresh.version, title: 'Pix — mudado por outra pessoa' });
    const title = $('#drawer-title');
    title.value = 'Pix — minha edição';
    title.dispatchEvent(new Event('change'));
    await until(() => text('#toast').includes('alterado em outro lugar'));
    await until(() => $('#drawer-title').value === 'Pix — mudado por outra pessoa');
    const t2 = $('#drawer-title');
    t2.value = 'Pix — minha edição';
    t2.dispatchEvent(new Event('change'));
    await until(() => card('Pix — minha edição'));
  });

  it('arquivar pela gaveta e restaurar pelo painel de arquivo', async () => {
    button('Arquivar', $('#drawer')).click();
    await until(() => $('#drawer').hidden && !card('Pix — minha edição'));
    $('[data-panel="arquivo"]').click();
    await until(() => text('#panel-body').includes('Pix — minha edição'));
    const li = $$('#panel-body li').find((x) => text(x).includes('Pix — minha edição'));
    button('Restaurar', li).click();
    await until(() => card('Pix — minha edição'));
  });

  it('configurar: aumentar o limite de Fazendo libera a coluna; criar etiqueta', async () => {
    $('[data-panel="configurar"]').click();
    await until(() => text('#panel-title') === 'Configurar quadro');
    const row = $$('.colrow').find((f) => f.elements.name.value === 'Fazendo');
    row.elements.wipLimit.value = '4';
    submit(row);
    await until(() => text($('.col__count', col(env.DOING))) === '3/4');
    expect(text($('.col__add', col(env.DOING)))).toBe('+ Adicionar cartão');
    const form = $$('#panel-body form').find((f) => f.elements.color);
    form.elements.name.value = 'Acessibilidade';
    form.elements.color.value = 'laranja';
    submit(form);
    await until(() => button('Acessibilidade', $('#f-labels')));
    form.elements.name.value = 'acessibilidade';
    submit($$('#panel-body form').find((f) => f.elements.color && (f.elements.name.value = 'acessibilidade')));
    await until(() => text('#panel-body').includes('Já existe uma etiqueta'));
  });
});
