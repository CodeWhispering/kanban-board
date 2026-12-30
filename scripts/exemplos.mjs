/**
 * Dados de exemplo (projeto e pessoas inventados) para a demonstração e os testes.
 * `clock.now` controla o horário gravado; os prazos são relativos a `base`.
 */
import { addDays, todayAt } from '../server/shared/dates.js';

export function seed(kanban, clock, base = new Date()) {
  const at = (daysAgo, hour = 10) => new Date(base.getTime() - daysAgo * 86_400_000 + (hour - 12) * 3_600_000);
  const today = todayAt(-180, base.getTime());
  const due = (n) => addDays(today, n);
  clock.now = at(20);
  const { board, columns } = kanban.createBoard({
    name: 'Lançamento do app',
    columns: [{ name: 'A fazer' }, { name: 'Fazendo', wipLimit: 3 }, { name: 'Revisão', wipLimit: 2 }, { name: 'Concluído', done: true }],
  });
  const [todo, doing, review, done] = columns.map((c) => c.id);
  const L = {};
  for (const [name, color] of [['Front-end', 'azul'], ['Back-end', 'roxo'], ['Bug', 'vermelho'], ['Design', 'rosa'], ['Conteúdo', 'amarelo'], ['Infra', 'verde']]) L[name] = kanban.addLabel(board.id, { name, color }).id;
  const P = {};
  const FULL = {};
  for (const name of ['Ana Ribeiro', 'Bruno Tavares', 'Carla Mendes', 'Diego Arantes']) {
    P[name.split(' ')[0]] = kanban.addPerson(board.id, { name }).id;
    FULL[name.split(' ')[0]] = name;
  }

  // [dias atrás, título, coluna final, etiquetas, responsável, prazo (dias a partir de hoje), checklist, descrição, dias atrás em que ficou pronto]
  const CARDS = [
    [18, 'Tela de login com e-mail e senha', done, ['Front-end'], 'Ana', null, [['Layout', 1], ['Validação dos campos', 1], ['Mensagens de erro', 1]], '', 9],
    [18, 'API de autenticação (sessão e renovação)', done, ['Back-end'], 'Bruno', null, [['Rotas', 1], ['Testes', 1]], '', 7],
    [15, 'Ícones e tela de abertura', done, ['Design'], 'Carla', null, [], '', 6],
    [12, 'Corrigir travamento ao girar a tela no cadastro', done, ['Bug', 'Front-end'], 'Ana', null, [], 'Acontece no Android 12 quando o teclado está aberto.', 2],
    [10, 'Notificações de pedido enviado', review, ['Back-end'], 'Bruno', 1, [['Fila de envio', 1], ['Modelo da mensagem', 1], ['Teste com 1.000 envios', 0]], 'Usar a mesma fila dos e-mails.\n\n- reenviar até 3 vezes\n- registrar falhas', null],
    [9, 'Textos da loja (App Store e Play Store)', review, ['Conteúdo'], 'Carla', 2, [['Descrição curta', 1], ['Descrição longa', 1], ['Palavras-chave', 0]], '', null],
    [8, 'Carrinho: salvar itens entre sessões', doing, ['Front-end', 'Back-end'], 'Diego', 3, [['Guardar no aparelho', 1], ['Sincronizar com a conta', 0], ['Mesclar carrinhos', 0]], '', null],
    [7, 'Erro 500 ao aplicar cupom expirado', doing, ['Bug', 'Back-end'], 'Bruno', -1, [], 'Deveria responder 422 com a mensagem "cupom expirado".', null],
    [6, 'Tela de acompanhamento do pedido', doing, ['Front-end', 'Design'], 'Ana', 5, [['Linha do tempo', 1], ['Mapa', 0]], '', null],
    [5, 'Configurar monitoramento de erros em produção', todo, ['Infra'], 'Diego', 6, [], '', null],
    [4, 'Política de privacidade revisada pelo jurídico', todo, ['Conteúdo'], null, -2, [], '', null],
    [3, 'Modo escuro', todo, ['Front-end', 'Design'], 'Carla', null, [], '', null],
    [2, 'Pagamento com Pix', todo, ['Back-end'], null, 12, [['Gerar QR Code', 0], ['Confirmar pagamento', 0], ['Estorno', 0]], '', null],
    [1, 'Testes no iPhone SE (tela pequena)', todo, ['Front-end'], 'Ana', 4, [], '', null],
  ];
  const ids = {};
  for (const [ago, title, col, labels, who, dueIn, items, description, doneAgo] of CARDS) {
    clock.now = at(ago);
    const c = kanban.createCard(board.id, { columnId: todo, title, actor: 'Carla Mendes' });
    ids[title] = c.id;
    kanban.updateCard(c.id, { version: c.version, labelIds: labels.map((l) => L[l]), assigneeId: who ? P[who] : null, dueDate: dueIn === null ? null : due(dueIn), description }, 'Carla Mendes');
    for (const [text, ok] of items) {
      const card = kanban.addItem(c.id, { text });
      if (ok) kanban.updateItem(card.items.at(-1).id, { done: true }, FULL[who] ?? null);
    }
    if (col !== todo) {
      clock.now = at(Math.max(ago - 1, 0.2));
      kanban.moveCard(c.id, { columnId: doing }, FULL[who] ?? null);
      if (col === review || col === done) {
        clock.now = at(doneAgo ? doneAgo + 1 : Math.max(ago - 3, 0.1));
        kanban.moveCard(c.id, { columnId: review }, FULL[who] ?? null);
      }
      if (col === done) {
        clock.now = at(doneAgo);
        kanban.moveCard(c.id, { columnId: done }, 'Bruno Tavares');
      }
    }
  }
  clock.now = at(1, 9);
  kanban.archiveCard(kanban.createCard(board.id, { columnId: todo, title: 'Integração com rede social (adiada)', actor: 'Bruno Tavares' }).id, 'Bruno Tavares');

  clock.now = at(30);
  const office = kanban.createBoard({ name: 'Mudança de escritório' });
  for (const t of ['Orçar transportadora', 'Contratar internet no endereço novo', 'Etiquetar caixas por setor']) kanban.createCard(office.board.id, { columnId: office.columns[0].id, title: t });
  clock.now = null;
  return { board: board.id, office: office.board.id, columns: { todo, doing, review, done }, labels: L, people: P, cards: ids };
}
