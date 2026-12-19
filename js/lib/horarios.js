/** Retorna inícios na grade que não se sobrepõem a intervalos ocupados. */
export function calcularHorariosLivres({ abre, fecha, duracao, intervalos = [], passo = 15 }) {
  if (![abre, fecha, duracao, passo].every(Number.isFinite) || duracao <= 0 || passo <= 0) return [];
  const livres = [];
  for (let inicio = Math.ceil(abre / passo) * passo; inicio + duracao <= fecha; inicio += passo) {
    const fim = inicio + duracao;
    if (!intervalos.some((i) => inicio < i.fim && fim > i.inicio)) livres.push(inicio);
  }
  return livres;
}
