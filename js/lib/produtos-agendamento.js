/** Monta os itens selecionados com os preços e limites do catálogo atual. */
export function produtosDoAgendamento(produtos, selecionados) {
  return produtos.flatMap((p) => {
    const quantidade = Number(selecionados.get(p.id) ?? 0);
    const estoque = Number(p.estoque);
    const precoCentavos = Number(p.precoCentavos);
    if (!p.ativo || !Number.isInteger(quantidade) || quantidade < 1 ||
        !Number.isInteger(estoque) || quantidade > estoque ||
        !Number.isInteger(precoCentavos) || precoCentavos < 0) return [];
    return [{ id: p.id, nome: p.nome, quantidade, precoCentavos, subtotalCentavos: quantidade * precoCentavos }];
  });
}

export const totalProdutos = (itens) => itens.reduce((total, item) => total + item.subtotalCentavos, 0);

/** Texto visível no painel junto às observações do atendimento. */
export function observacoesComProdutos(observacoes, itens, formatarMoeda) {
  if (!itens.length) return observacoes || null;
  const lista = itens.map((p) => `${p.quantidade} × ${p.nome} (${formatarMoeda(p.subtotalCentavos)})`);
  return [observacoes?.trim(), `Produtos solicitados no agendamento:\n${lista.join("\n")}\nTotal dos produtos: ${formatarMoeda(totalProdutos(itens))}`]
    .filter(Boolean).join("\n\n");
}
