/**
 * Produtos: o que o estabelecimento vende no balcão.
 *
 * Apresentado em grade, com a foto grande, porque é vitrine — a mesma
 * grade que o cliente vê no link de agendamento. Uma lista de linhas
 * como a de serviços economizaria espaço e esconderia justamente o que
 * faz o produto vender.
 */

import { el, render, carregando, vazio, dadosDoForm } from "../lib/dom.js";
import {
  abrirModal,
  fecharModal,
  sucesso,
  falha,
  confirmar,
  comCarregamento,
  mensagemDeErro,
} from "../lib/ui.js";
import { moeda, centavosParaCampo } from "../lib/formato.js";
import { campoImagem } from "../lib/envio-imagem.js";
import { PERFIL_PRODUTO } from "../lib/imagem.js";
import { recarregarRota } from "../lib/router.js";
import { contexto, ehGestor } from "../dados/sessao.js";
import { listarProdutos, salvarProduto, excluirProduto } from "../dados/produtos.js";
import { linkWhatsApp } from "../dados/mensagens.js";

const pedidosPorBarbearia = new Map();

export async function telaProdutos({ container, ehAtual }) {
  const { barbearia } = contexto();
  container.append(carregando());

  const produtos = await listarProdutos(barbearia.id);
  if (!ehAtual()) return;

  const gestor = ehGestor();
  if (!pedidosPorBarbearia.has(barbearia.id)) pedidosPorBarbearia.set(barbearia.id, new Map());
  const solicitados = pedidosPorBarbearia.get(barbearia.id);
  const novo = () =>
    el("button", { class: "btn btn-primario", type: "button", onclick: () => abrirForm(barbearia.id) },
      "Novo produto");

  render(
    container,

    el("div", { class: "cabecalho-tela" }, [
      el("div", {}, [
        el("h1", {}, "Produtos"),
        el("p", {}, "O catálogo aparece no link de agendamento, abaixo dos horários."),
      ]),
      gestor ? novo() : null,
    ]),

    produtos.length === 0
      ? vazio(
          "Nenhum produto cadastrado",
          "Cadastre o que você vende no balcão — pomada, shampoo, esmalte. Quem marca horário vê a vitrine antes de chegar.",
          gestor ? novo() : null,
        )
      : el(
          "div",
          { class: "catalogo" },
        produtos.map((p) => cartao(barbearia.id, p, gestor, solicitados, barbearia, produtos)),
        ),
    gestor ? painelSolicitacao(barbearia, produtos, solicitados) : null,
  );
}

function cartao(bid, p, gestor, solicitados, barbearia, produtos) {
  return el("article", { class: `produto ${p.ativo ? "" : "inativo"}` }, [
    el("div", { class: "produto-foto" }, [
      p.fotoUrl
        ? el("img", { src: p.fotoUrl, alt: p.nome, loading: "lazy" })
        : el("span", { class: "sem-foto", "aria-hidden": "true" }, "📦"),
      p.ativo ? null : el("span", { class: "etiqueta etiqueta-neutra" }, "Fora do catálogo"),
    ]),
    el("div", { class: "produto-corpo" }, [
      el("h3", {}, p.nome),
      p.descricao ? el("p", { class: "pequeno suave" }, p.descricao) : null,
      el("p", { class: "preco num" }, moeda(p.precoCentavos)),
      el("p", { class: "pequeno suave" }, p.estoque == null ? "Estoque não informado" : `${p.estoque} em estoque`),
      p.ativo && Number(p.estoque) > 0
        ? el("div", { class: "produto-solicitar" }, [
            el("label", { class: "pequeno", for: `qtd-${p.id}` }, "Quantidade"),
            el("input", {
              class: "campo",
              id: `qtd-${p.id}`,
              type: "number",
              min: 1,
              max: p.estoque,
              step: 1,
              value: solicitados.get(p.id) ?? 1,
              "aria-label": `Quantidade de ${p.nome}`,
              oninput: (e) => {
                if (!solicitados.has(p.id)) return;
                const quantidade = Math.floor(Number(e.target.value));
                if (quantidade > 0) solicitados.set(p.id, Math.min(quantidade, p.estoque));
                else solicitados.delete(p.id);
                const botao = e.target.closest(".produto-solicitar")?.querySelector("button");
                if (botao) {
                  botao.textContent = solicitados.has(p.id) ? "Remover" : "Adicionar";
                  botao.classList.toggle("btn-secundario", solicitados.has(p.id));
                  botao.classList.toggle("btn-fantasma", !solicitados.has(p.id));
                }
                const painel = document.getElementById("solicitacao-produtos");
                if (painel) painel.replaceWith(painelSolicitacao(barbearia, produtos, solicitados));
              },
            }),
            el("button", {
              class: `btn ${solicitados.has(p.id) ? "btn-secundario" : "btn-fantasma"} btn-mini`,
              type: "button",
              onclick: () => {
                if (solicitados.has(p.id)) {
                  solicitados.delete(p.id);
                  recarregarRota();
                  return;
                }
                const campo = document.getElementById(`qtd-${p.id}`);
                const quantidade = Math.floor(Number(campo?.value));
                if (!quantidade || quantidade < 1) return;
                solicitados.set(p.id, Math.min(quantidade, p.estoque));
                recarregarRota();
              },
            }, solicitados.has(p.id) ? "Remover" : "Adicionar"),
          ])
        : null,
      gestor
        ? el("button", { class: "btn btn-secundario btn-mini", type: "button", onclick: () => abrirForm(bid, p) },
            "Editar")
        : null,
    ]),
  ]);
}

function painelSolicitacao(barbearia, produtos, solicitados) {
  const numero = String(barbearia.whatsapp ?? barbearia.telefone ?? "").replace(/\D/g, "");
  const pedido = [...solicitados].map(([id, quantidade]) => {
    const produto = produtos.find((p) => p.id === id && p.ativo && Number(p.estoque) >= quantidade);
    return produto ? { produto, quantidade } : null;
  }).filter(Boolean);
  const link = numero.length >= 10 && pedido.length
    ? linkWhatsApp(numero, `Olá! Gostaria de solicitar a separação destes produtos:\n\n${pedido.map(({ produto, quantidade }) => `• ${produto.nome} — ${quantidade}`).join("\n")}\n\nPode confirmar a disponibilidade?`)
    : null;

  return el("section", { class: "solicitacao-produtos", id: "solicitacao-produtos" }, [
    el("h2", {}, "Solicitação pelo WhatsApp"),
    el("p", { class: "pequeno suave" }, "O pedido será enviado para confirmação. O estoque não muda até a venda ser confirmada."),
    pedido.length
      ? el("ul", { class: "solicitacao-lista" }, pedido.map(({ produto, quantidade }) =>
          el("li", {}, `${produto.nome} — ${quantidade} ${quantidade === 1 ? "unidade" : "unidades"}`)))
      : el("p", { class: "pequeno" }, "Adicione produtos disponíveis no estoque para montar o pedido."),
    link
      ? el("a", { class: "btn btn-primario", href: link, target: "_blank", rel: "noopener noreferrer" }, "Continuar no WhatsApp")
      : el("button", { class: "btn btn-primario", type: "button", disabled: true }, numero.length < 10 ? "Cadastre o WhatsApp nas configurações" : "Adicione produtos ao pedido"),
  ]);
}

function abrirForm(bid, produto = null) {
  const erro = el("div", { class: "aviso aviso-erro oculto" });

  const foto = campoImagem({
    valorInicial: produto?.fotoUrl ?? null,
    perfil: PERFIL_PRODUTO,
    textoVazio: "sem foto",
    dica: "Quadrada fica melhor na vitrine. A imagem é reduzida automaticamente.",
  });

  const form = el("form", { onsubmit: enviar }, [
    grupo("Foto", foto.elemento),

    grupo("Nome", el("input", {
      class: "campo",
      name: "nome",
      required: true,
      value: produto?.nome ?? "",
      placeholder: "Pomada modeladora 120g",
    })),

    grupo("Descrição (opcional)", el("textarea", {
      class: "campo",
      name: "descricao",
      rows: 3,
      maxlength: 300,
      placeholder: "Fixação forte, brilho natural, cheiro de menta.",
    }, produto?.descricao ?? "")),

    el("div", { class: "dupla" }, [
      grupo("Preço (R$)", el("input", {
        class: "campo",
        name: "preco",
        inputmode: "decimal",
        value: produto ? centavosParaCampo(produto.precoCentavos) : "",
        placeholder: "35,00",
      })),
      grupo("Ordem na vitrine", el("input", {
        class: "campo",
        name: "ordem",
        type: "number",
        value: produto?.ordem ?? 0,
      })),
      grupo("Quantidade em estoque", el("input", {
        class: "campo",
        name: "estoque",
        type: "number",
        min: 0,
        step: 1,
        required: true,
        value: produto ? (produto.estoque ?? "") : 0,
      })),
    ]),

    el("label", { class: "marcador" }, [
      el("input", { type: "checkbox", name: "ativo", checked: produto ? produto.ativo : true }),
      "Mostrar no catálogo",
    ]),

    erro,

    el("div", { class: "modal-acoes" }, [
      el("button", { class: "btn btn-secundario", type: "button", onclick: fecharModal }, "Cancelar"),
      el("button", { class: "btn btn-primario", type: "submit" }, "Salvar"),
    ]),

    produto
      ? el("button", {
          class: "btn btn-fantasma btn-bloco btn-mini",
          type: "button",
          style: { marginTop: "8px", color: "var(--erro)" },
          onclick: excluir,
        }, "Excluir produto")
      : null,
  ]);

  async function enviar(evento) {
    evento.preventDefault();
    erro.classList.add("oculto");
    const botao = form.querySelector('button[type="submit"]');
    try {
      await comCarregamento(botao, "Salvando…", () =>
        salvarProduto(bid, produto?.id, { ...dadosDoForm(form), fotoUrl: foto.valor() }),
      );
      fecharModal();
      sucesso("Produto salvo.");
      recarregarRota();
    } catch (falhou) {
      erro.textContent = mensagemDeErro(falhou);
      erro.classList.remove("oculto");
    }
  }

  async function excluir() {
    fecharModal();
    const ok = await confirmar(
      "Excluir produto",
      "Para tirar da vitrine sem perder o cadastro, prefira desmarcar “Mostrar no catálogo”.",
      "Excluir",
    );
    if (!ok) return;
    try {
      await excluirProduto(bid, produto.id);
      sucesso("Produto excluído.");
      recarregarRota();
    } catch (falhou) {
      falha(mensagemDeErro(falhou));
    }
  }

  abrirModal(produto ? `Editar ${produto.nome}` : "Novo produto", form);
}

function grupo(rotulo, ...filhos) {
  return el("div", { class: "grupo" }, [el("span", { class: "rotulo" }, rotulo), ...filhos]);
}
