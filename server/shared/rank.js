/**
 * Chaves de ordem "fracionárias" em base 36: sempre existe uma chave entre outras duas.
 * Mover um cartão grava só a chave dele, sem renumerar a coluna inteira.
 *
 *   rankBetween(null, null)   → "i"      (lista vazia)
 *   rankBetween("i", null)    → "r"      (depois do último)
 *   rankBetween(null, "i")    → "9"      (antes do primeiro)
 *   rankBetween("i", "j")     → "ii"     (entre vizinhos)
 *
 * Chaves nunca terminam em "0", então nunca há duas iguais nem "buraco" sem meio.
 */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const val = (c) => DIGITS.indexOf(c);

export const isRank = (s) => typeof s === 'string' && /^[0-9a-z]{1,200}$/.test(s) && !s.endsWith('0');

/** Ponto médio entre `a` (ou o começo, "") e `b` (ou o fim, null). Exige a < b. */
function midpoint(a, b) {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? val(a[0]) : 0;
  const db = b !== null ? val(b[0]) : BASE;
  if (db - da > 1) return DIGITS[(da + db) >> 1];
  // dígitos vizinhos: se b tem mais dígitos, o primeiro dígito dele sozinho já fica no meio
  if (b !== null && b.length > 1) return b[0];
  return DIGITS[da] + midpoint(a.slice(1), null);
}

export function rankBetween(before, after) {
  const a = before ?? '';
  const b = after ?? null;
  if (a && !isRank(a)) throw new Error(`chave inválida: ${a}`);
  if (b !== null && !isRank(b)) throw new Error(`chave inválida: ${b}`);
  if (b !== null && a >= b) throw new Error(`ordem inválida: ${a} >= ${b}`);
  return midpoint(a, b);
}

/** `n` chaves bem espaçadas, para renumerar uma coluna cujas chaves ficaram compridas. */
export function spreadRanks(n) {
  const out = [];
  let prev = null;
  // espaça com dois dígitos: até 1295 itens sem crescer
  const step = Math.max(1, Math.floor((BASE * BASE) / (n + 1)));
  for (let i = 1; i <= n; i += 1) {
    let k = i * step;
    let s = DIGITS[Math.floor(k / BASE)] + DIGITS[k % BASE];
    s = s.replace(/0+$/, '') || DIGITS[1];
    if (prev !== null && s <= prev) s = rankBetween(prev, null);
    out.push(s);
    prev = s;
  }
  return out;
}

/** Ordena por chave (comparação de texto simples, que é o que o SQLite faz). */
export const byRank = (a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id - b.id);
