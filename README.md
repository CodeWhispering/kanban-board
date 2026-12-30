![Kanban com drag and drop](.github/banner.png)

# Kanban com drag and drop

[![Testes](https://github.com/CodeWhispering/kanban-board/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/kanban-board/actions/workflows/testes.yml)

Quadro Kanban com **arrastar e soltar por mouse, toque e teclado** e **limite de trabalho em andamento (WIP)** por coluna. A ordem dos cartões fica salva no servidor (Node.js + SQLite), e duas pessoas editando o mesmo cartão ao mesmo tempo não se sobrescrevem.

![Quadro com colunas, limites e cartões atrasados](screenshots/desktop.png)

## O que faz

- **Quadros e colunas**:
  - vários quadros;
  - colunas com nome, **limite de WIP** (ex.: Fazendo 3/3) e marca de coluna **"concluída"**;
  - reordenar e apagar colunas (os cartões vão para outra coluna escolhida).
- **Cartões**:
  - título, descrição, etiquetas coloridas, responsável e prazo;
  - **checklist** com barra de progresso;
  - **histórico** de quem mexeu, o que mudou e de onde para onde moveu.
- **Arrastar e soltar** sem a API de drag and drop do HTML, que não funciona com toque. Usa Pointer Events:
  - **mouse**: arrasta depois de 5 px; o cartão "flutua" e um espaço tracejado mostra onde ele vai cair;
  - **toque**: segure ~0,25 s. Antes disso, o dedo rola a tela normalmente;
  - **teclado**: `Espaço` pega o cartão, as setas movem (↑↓ na coluna, ←→ entre colunas), `Espaço`/`Enter` solta e `Esc` cancela. Cada passo é anunciado para leitores de tela ("Coluna Revisão, posição 2 de 3");
  - rolagem automática perto das bordas, do quadro e da coluna.
- **Limite de WIP de verdade**:
  - arrastar para uma coluna cheia deixa a coluna vermelha e o cartão volta, com o aviso;
  - o servidor também recusa (409);
  - reordenar dentro da própria coluna cheia continua permitido.
- **Ordem salva no servidor com chaves fracionárias**: mover um cartão grava só aquele cartão, sem renumerar a coluna. Se as chaves ficarem compridas, a coluna é renumerada sozinha.
- **Interface otimista**: o cartão aparece no lugar novo na hora. Se o servidor recusar, ele volta e a interface explica o motivo.
- **Edição simultânea**:
  - cada cartão tem versão. Se alguém mudou o cartão enquanto você editava, o servidor responde 409 e a gaveta mostra a versão atual, em vez de apagar a mudança da outra pessoa;
  - o quadro confere a cada 5 s se outra aba ou pessoa mexeu e se atualiza (sem atrapalhar um arrasto ou um campo sendo digitado).
- **Filtros**: texto, etiquetas (todas as escolhidas), responsável e "só atrasados". Cada coluna mostra quantos cartões estão ocultos.
- **Prazos**: vencendo em até 2 dias fica laranja; atrasado fica vermelho e mostra quantos dias. Na coluna concluída, prazo não conta como atraso.
- **Resumo**: em aberto, atrasados, concluídos em 30 dias e **tempo médio até concluir** (criação → coluna concluída).
- **Arquivo**: arquivar tira o cartão do quadro, restaurar volta para o fim da coluna e apagar de vez só funciona para o que está no arquivo.
- **Exportar e importar** o quadro inteiro em JSON. A importação valida tudo antes de gravar: um arquivo com erro não cria nada pela metade.
- Apagar um quadro exige digitar o nome dele.

| Arrastando | Coluna no limite | Cartão aberto | Celular |
|---|---|---|---|
| ![Arrastando](screenshots/arrastando.png) | ![Limite](screenshots/limite.png) | ![Cartão](screenshots/cartao.png) | ![Celular](screenshots/mobile.png) |

## Como rodar

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto com os dados de demonstração.

Requer **Node.js 22.13 ou mais novo**: o banco é o SQLite que já vem no Node. As únicas dependências de produção são as fontes.

```bash
npm install
npm run build && npm start      # http://127.0.0.1:3043
# desenvolvimento: npm run dev  (API + Vite em http://localhost:5173)
```

| `.env` | Padrão | |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3043` | fora do localhost exige `API_KEY` |
| `API_KEY` | — | 16+ caracteres; o navegador pede a chave e envia no cabeçalho `X-Api-Key` |
| `FUSO` | `-03:00` | para saber o que é "hoje" nos prazos |
| `DATABASE_FILE` | `data/kanban.db` | |

O seletor **"Você"** no topo diz quem está mexendo. O nome vai no cabeçalho `X-Pessoa` e aparece no histórico. Não é login: quem tem a chave usa o quadro inteiro.

### Demonstração

```bash
npm run build && npm run demo   # http://127.0.0.1:3043
```

A demonstração usa um banco em memória com dois quadros inventados. O principal é "Lançamento do app", com 14 cartões, colunas no limite, prazos atrasados e histórico. Tudo some ao fechar.

## API

| Método | Rota | |
|---|---|---|
| GET/POST | `/api/quadros` | lista / cria `{ name }` |
| GET/PATCH/DELETE | `/api/quadros/:id` | quadro completo / renomeia / apaga `{ confirm: "nome" }` |
| GET | `/api/quadros/:id/revisao` | número que sobe a cada mudança |
| GET | `/api/quadros/:id/atividade`, `/api/quadros/:id/arquivo` | |
| GET / POST | `/api/quadros/:id/exportar` / `/api/quadros/importar` | |
| POST · PATCH · DELETE | `/api/quadros/:id/colunas` · `/api/colunas/:id` · `/api/colunas/:id?destino=` | |
| POST | `/api/colunas/:id/mover` | `{ afterId }` |
| POST/DELETE | `/api/quadros/:id/etiquetas`, `/api/etiquetas/:id`, `/api/quadros/:id/pessoas`, `/api/pessoas/:id` | |
| POST | `/api/quadros/:id/cartoes` | `{ columnId, title, position: "top"\|"bottom" }`; 409 `wip_limit` |
| GET/PATCH/DELETE | `/api/cartoes/:id` | PATCH exige `version` (409 `version_conflict` traz o cartão atual) |
| POST | `/api/cartoes/:id/mover` | `{ columnId, afterId?, beforeId? }`; 409 `wip_limit` / `stale_position` |
| POST | `/api/cartoes/:id/arquivar`, `/api/cartoes/:id/restaurar` | |
| POST / PATCH / DELETE | `/api/cartoes/:id/checklist` / `/api/checklist/:id` | |

## Testes

```bash
npm test
```

São 28 testes.

**Regras** (14):
- chaves de ordem com 3.000 inserções aleatórias e renumeração;
- limite de WIP ao criar e mover, e reordenação dentro de coluna cheia;
- posição acima e abaixo, e referência que sumiu;
- data de conclusão e tempo médio, conflito de versão;
- etiqueta de outro quadro, arquivo, atrasos;
- exportar e importar ida e volta, e importação inválida sem efeito.

**API** (5):
- chave e autor com acento;
- WIP, versão, exportar e importar;
- apagar coluna com destino.

**Interface** (9), em jsdom contra o servidor real:
- contagens e limites, e filtros;
- **arrastar pelo teclado** (gravando no servidor), coluna cheia anunciada, `Esc` cancela;
- criar cartão;
- checklist e **edição simultânea** na gaveta;
- arquivar e restaurar, e mudar o limite da coluna.

O arrasto por mouse é conferido no navegador real (Chrome), nos prints `arrastando` e `limite`.

## Estrutura

```
server/shared/rank.js   chaves de ordem fracionárias
server/kanban.js        regras: quadros, colunas, WIP, cartões, versões, arquivo, histórico, exportação
server/app.js           API
src/dnd.js              arrastar e soltar (ponteiro e teclado)
src/main.js             interface
```

## Limitações

- Sem login por pessoa: a `API_KEY` protege o quadro inteiro, e o "Você" serve só para o histórico.
- A atualização entre abas é por consulta a cada 5 s, não em tempo real.
- Sem anexos nem comentários nos cartões.

## Licença

MIT
