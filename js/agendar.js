/**
 * Página pública de agendamento — /agendar.html?b=slug
 *
 * É a tela que o cliente final abre pelo Instagram, quase sempre no
 * celular e com pressa. Um passo por vez, o próximo só aparece quando o
 * anterior está resolvido, e nenhuma etapa exige criar conta.
 *
 * Por baixo, o visitante entra com login anônimo do Firebase. Isso não é
 * cadastro: serve para as regras do Firestore poderem exigir uma
 * identidade e para o agendamento passar pela mesma transação que o
 * painel usa — a que impede dois clientes no mesmo horário.
 */

import { $, el, render } from "./lib/dom.js";
import { falha, mensagemDeErro, comCarregamento } from "./lib/ui.js";
import {
  moeda,
  duracao,
  telefone,
  mascararTelefone,
  minutosParaHora,
  dataLonga,
  somarDias,
  diaSemanaCurto,
  diaDaSemana,
  dataDoDia,
  digitos,
} from "./lib/formato.js";
import { hojeNaBarbearia } from "./lib/fuso.js";
import { assinaturaAgendia, avatarBarbeiro } from "./lib/marca.js";
import { termos, flexoes } from "./config/segmentos.js";
import { entrarComoVisitante } from "./dados/sessao.js";
import { obterBarbeariaPorSlug, expedienteDoDia } from "./dados/barbearias.js";
import { listarBarbeiros } from "./dados/barbeiros.js";
import { listarServicos } from "./dados/servicos.js";
import { listarProdutos } from "./dados/produtos.js";
import { listarBloqueiosDoDia } from "./dados/bloqueios.js";
import {
  listarReservasDoDia,
  horariosDisponiveis,
  criarAgendamentos,
  duracaoTotal,
  obterAgendamento,
  cancelarPeloCliente,
  podeCancelar,
  HORAS_MINIMAS_CANCELAMENTO,
} from "./dados/agendamentos.js";
import {
  lembrar,
  idsGuardados,
  esquecer,
  lembrarCliente,
  clienteLembrado,
  esquecerCliente,
} from "./lib/meus-agendamentos.js";
import { registrarClientePublico } from "./dados/clientes.js";
import { produtosDoAgendamento, totalProdutos, observacoesComProdutos } from "./lib/produtos-agendamento.js";

const DIAS_VISIVEIS = 21;
const pagina = $("#pagina");

/**
 * Termos do segmento. Função e não constante porque o estabelecimento só
 * é conhecido depois da primeira leitura — no carregamento do módulo
 * ainda não há segmento nenhum para consultar.
 */
const T = () => termos(estado.barbearia);

const estado = {
  barbearia: null,
  servicos: [],
  barbeiros: [],
  servico: null,
  barbeiro: null,
  dia: null,
  horarios: null, // null = carregando
  horario: null,
  nome: "",
  telefone: "",
  email: "",
  observacoes: "",
  enviando: false,
  erro: null,
  confirmado: null,
  meus: [],
  reconhecido: false,
  produtosSelecionados: new Map(),
  // serviços marcados; `servico` é a soma deles
  escolhidos: [],
  erroHorarios: null,
};

iniciar();

async function iniciar() {
  const slug = new URLSearchParams(location.search).get("b");

  if (!slug) {
    render(pagina, aviso("Link incompleto. Peça à barbearia o endereço completo de agendamento."));
    return;
  }

  try {
    await entrarComoVisitante();
    const barbearia = await obterBarbeariaPorSlug(slug);

    if (!barbearia) {
      render(pagina, aviso("Estabelecimento não encontrado. Confira o link."));
      return;
    }

    // Conta suspensa ou ainda não aprovada: o cliente final não precisa
    // saber o motivo — e não deve. Que a plataforma ainda está analisando
    // o cadastro é assunto entre ela e o estabelecimento; para quem só
    // quer marcar um horário, a informação útil é que este canal não está
    // funcionando e por onde falar.
    if (barbearia.ativa === false || (barbearia.aprovacao ?? "aprovada") !== "aprovada") {
      render(
        pagina,
        aviso(
          `O agendamento online da ${barbearia.nome} está temporariamente indisponível. ` +
            "Entre em contato diretamente com o estabelecimento para marcar seu horário.",
        ),
      );
      return;
    }

    const [servicos, barbeiros, produtos] = await Promise.all([
      listarServicos(barbearia.id, { somenteAtivos: true }),
      listarBarbeiros(barbearia.id, { somenteAtivos: true }),
      // A vitrine é enfeite: se a leitura falhar, o agendamento — que é o
      // motivo da página existir — não pode cair junto.
      listarProdutos(barbearia.id, { somenteAtivos: true }).catch(() => []),
    ]);

    estado.barbearia = barbearia;
    estado.servicos = servicos;
    estado.barbeiros = barbeiros;
    estado.produtos = produtos;

    // Quem já agendou neste aparelho não digita tudo de novo.
    const lembrado = clienteLembrado(slug);
    if (lembrado) {
      estado.nome = lembrado.nome ?? "";
      estado.telefone = lembrado.telefone ?? "";
      estado.email = lembrado.email ?? "";
      estado.reconhecido = Boolean(estado.nome);
    }
    const hojeLoja = hojeNaBarbearia(barbearia.timezone);
    estado.dia = Array.from({ length: DIAS_VISIVEIS }, (_, i) => somarDias(hojeLoja, i)).find(diaAberto) ?? hojeLoja;

    document.title = `Agendar — ${barbearia.nome}`;
    desenhar();

    // em segundo plano: o que este navegador já agendou aqui
    carregarMeus().catch(() => {});
  } catch (erro) {
    console.error(erro);
    render(pagina, aviso(mensagemDeErro(erro)));
  }
}

/* ------------------------------------------------------------------ */
/* Desenho                                                             */
/* ------------------------------------------------------------------ */
function desenhar() {
  const { barbearia, servicos, confirmado } = estado;

  render(
    pagina,
    cabecalho(barbearia),
    confirmado
      ? telaConfirmado()
      : servicos.length === 0
        ? el("div", {}, [
            aviso(
              `${barbearia.nome} ainda não publicou os ${termos(barbearia).servicos}. ` +
                "Entre em contato diretamente para agendar.",
            ),
            vitrineProdutos(),
          ])
        : el("div", {}, [
            passoServico(),
            estado.servico ? passoBarbeiro() : null,
            estado.servico && estado.barbeiro ? passoHorario() : null,
            vitrineProdutos(),
            estado.servico && estado.barbeiro && estado.horario !== null ? passoDados() : null,
          ]),
    meusAgendamentos(),
    assinaturaAgendia(),
  );
}

const diaAberto = (dia) => Boolean(expedienteDoDia(estado.barbearia, diaDaSemana(dia)));

let logoJaEntrou = false;

function cabecalho(b) {
  // Com logo, ela manda e o nome vira legenda; sem logo, o nome assume o
  // papel principal. O emblema só aparece quando não há nenhum dos dois
  // para mostrar — e é o do segmento: um poste de barbeiro na página de
  // uma clínica entrega que o sistema foi feito para outra coisa.
  const temLogo = Boolean(b.logoUrl);
  // A animação de entrada vale para a chegada, não para cada redesenho.
  queueMicrotask(() => (logoJaEntrou = true));

  return el("header", { class: `vitrine-barbearia ${temLogo ? "com-logo" : ""}` }, [
    temLogo
      ? el("img", { src: b.logoUrl, alt: b.nome, class: `logo-barbearia ${logoJaEntrou ? "" : "entrando"}` })
      : el("div", { class: "emblema", "aria-hidden": "true" }, termos(b).segmento.emblema),
    el("h1", {}, b.nome),
    b.endereco ? el("p", { class: "suave pequeno" }, b.endereco) : null,
    contatos(b),
  ]);
}

function icone(desenho) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", desenho);
  svg.append(path);
  return svg;
}

function contatos(b) {
  const numero = digitos(b.whatsapp ?? b.telefone ?? "");
  const whatsapp = numero.length >= 10 ? numero : "";
  const instagram = String(b.instagram ?? "").replace(/^@/, "").trim();
  if (!whatsapp && !instagram) return null;
  return el("nav", { class: "contatos-topo", "aria-label": "Contatos do estabelecimento" }, [
    whatsapp ? el("a", {
      href: `https://wa.me/${whatsapp.length <= 11 ? `55${whatsapp}` : whatsapp}`,
      target: "_blank",
      rel: "noopener noreferrer",
      class: "contato-whatsapp",
      "aria-label": `Conversar pelo WhatsApp: ${telefone(whatsapp)}`,
    }, [
      icone("M20.5 3.5A11.8 11.8 0 0 0 12.1 0C5.6 0 .3 5.3.3 11.8c0 2.1.6 4.2 1.7 6L0 24l6.4-1.7a11.8 11.8 0 0 0 5.7 1.5h.1c6.5 0 11.8-5.3 11.8-11.8 0-3.2-1.2-6.2-3.5-8.5ZM12.1 21.8c-1.8 0-3.5-.5-5-1.4l-.4-.2-3.8 1 1-3.7-.2-.4a9.8 9.8 0 1 1 8.4 4.7Zm5.4-7.3c-.3-.1-1.7-.8-2-.9-.3-.1-.5-.1-.7.2-.2.3-.7.9-.9 1.1-.2.2-.3.2-.6.1-.3-.1-1.2-.5-2.3-1.5-.8-.7-1.4-1.7-1.6-2-.2-.3 0-.4.1-.6l.4-.5.3-.5c.1-.2 0-.4 0-.5 0-.1-.7-1.6-.9-2.2-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.4s1 2.8 1.1 3c.1.2 2 3 4.8 4.2.7.3 1.2.5 1.6.6.7.2 1.3.2 1.8.1.6-.1 1.7-.7 2-1.3.2-.7.2-1.2.2-1.3-.1-.2-.3-.3-.6-.4Z"),
      el("span", {}, telefone(whatsapp)),
    ]) : null,
    instagram ? el("a", {
      href: `https://www.instagram.com/${encodeURIComponent(instagram)}/`,
      target: "_blank",
      rel: "noopener noreferrer",
      class: "contato-instagram",
      "aria-label": `Abrir Instagram de ${instagram}`,
    }, [
      icone("M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5Zm0 2a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3H7Zm5 3a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm5.5-3a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z"),
      el("span", {}, `@${instagram}`),
    ]) : null,
  ]);
}

function passo(numero, titulo, pronto, ...corpo) {
  return el("section", { class: "cartao passo" }, [
    el("h2", { class: "passo-titulo" }, [
      el("span", { class: `passo-numero ${pronto ? "pronto" : ""}` }, pronto ? "✓" : String(numero)),
      titulo,
    ]),
    ...corpo,
  ]);
}

/* --- 1. serviço --------------------------------------------------- */
/** Junta os serviços marcados num só, para o resto da página tratar igual. */
function somarServicos(lista) {
  if (lista.length === 0) return null;
  return {
    nome: lista.map((s) => s.nome).join(" + "),
    precoCentavos: lista.reduce((t, s) => t + (s.precoCentavos ?? 0), 0),
    duracaoMin: duracaoTotal(lista),
  };
}

function alternarServico(s) {
  buscaAtual++;
  const marcado = estado.escolhidos.some((x) => x.id === s.id);
  estado.escolhidos = marcado
    ? estado.escolhidos.filter((x) => x.id !== s.id)
    : [...estado.escolhidos, s];
  estado.servico = somarServicos(estado.escolhidos);
  estado.horario = null;
  estado.horarios = null;
  estado.erro = null;
  estado.erroHorarios = null;
  if (!estado.servico) estado.barbeiro = null;
  desenhar();
  if (estado.barbeiro) carregarHorarios();
}

function passoServico() {
  const total = estado.servico;
  return passo(
    1,
    "Escolha o serviço",
    Boolean(total),
    el("p", { class: "suave pequeno dica-servicos" }, "Pode marcar mais de um."),
    ...estado.servicos.map((s) =>
      el(
        "button",
        {
          class: "opcao",
          type: "button",
          "aria-pressed": String(estado.escolhidos.some((x) => x.id === s.id)),
          onclick: () => alternarServico(s),
        },
        [
          el("span", { class: "crescer" }, [
            el("span", { class: "nome truncar", style: { display: "block" } }, s.nome),
            el("span", { class: "detalhe truncar", style: { display: "block" } },
              s.descricao ?? duracao(s.duracaoMin)),
          ]),
          el("span", { style: { flexShrink: "0" } }, [
            el("span", { class: "preco", style: { display: "block" } }, moeda(s.precoCentavos)),
            el("span", { class: "detalhe", style: { display: "block", textAlign: "right" } },
              duracao(s.duracaoMin)),
          ]),
        ],
      ),
    ),
    estado.escolhidos.length > 1
      ? el("p", { class: "total-servicos", "aria-live": "polite" },
          `${estado.escolhidos.length} serviços — ${duracao(total.duracaoMin)} — ${moeda(total.precoCentavos)}`)
      : null,
  );
}

/* --- 2. barbeiro -------------------------------------------------- */
function passoBarbeiro() {
  if (estado.barbeiros.length === 0) {
    return passo(2, `Com qual ${T().profissional}?`, false,
      el("p", { class: "fraco pequeno" }, `Nenhum ${T().profissional} disponível no momento.`));
  }

  return passo(
    2,
    `Com qual ${T().profissional}?`,
    Boolean(estado.barbeiro),
    el(
      "div",
      { class: "fichas fichas-barbeiro" },
      estado.barbeiros.map((b) =>
        el(
          "button",
          {
            class: "ficha ficha-com-foto",
            type: "button",
            "aria-pressed": String(estado.barbeiro?.id === b.id),
            onclick: () => {
              estado.barbeiro = b;
              estado.horario = null;
              estado.horarios = null;
              desenhar();
              carregarHorarios();
            },
          },
          [avatarBarbeiro(b, { tamanho: 52 }), el("span", { class: "truncar" }, b.nome)],
        ),
      ),
    ),
  );
}

/* --- 3. dia e horário --------------------------------------------- */
function passoHorario() {
  const hoje = hojeNaBarbearia(estado.barbearia.timezone);
  const dias = Array.from({ length: DIAS_VISIVEIS }, (_, i) => somarDias(hoje, i));

  return passo(
    3,
    "Escolha o dia e o horário",
    estado.horario !== null,

    el(
      "div",
      { class: "faixa-dias" },
      dias.map((d) =>
        el(
          "button",
          {
            class: "dia-botao",
            type: "button",
            "aria-pressed": String(d === estado.dia),
            disabled: !diaAberto(d),
            onclick: () => {
              estado.dia = d;
              estado.horario = null;
              estado.horarios = null;
              desenhar();
              carregarHorarios();
            },
          },
          [
            el("span", {}, d === hoje ? "hoje" : diaSemanaCurto(d)),
            el("span", { class: "numero" }, String(dataDoDia(d).getDate())),
          ],
        ),
      ),
    ),

    estado.erroHorarios
      ? el("div", { class: "aviso aviso-erro", role: "alert" }, [
          el("p", {}, "Não foi possível consultar os horários."),
          el("button", { class: "btn btn-secundario", type: "button", onclick: carregarHorarios }, "Tentar novamente"),
        ])
      : estado.horarios === null
      ? el("p", { class: "fraco pequeno" }, "Buscando horários…")
      : estado.horarios.length === 0
        ? el("p", { class: "resumo suave centro" },
            "Sem horários livres neste dia. Tente outra data.")
        : el(
            "div",
            { class: "horarios" },
            estado.horarios.map((m) =>
              el(
                "button",
                {
                  class: "horario",
                  type: "button",
                  "aria-pressed": String(estado.horario === m),
                  onclick: () => {
                    estado.horario = m;
                    desenhar();
                  },
                },
                minutosParaHora(m),
              ),
            ),
          ),
  );
}

/**
 * Mesmo critério da regra do Firestore (`emailOk`): algo@algo.algo, sem
 * espaço. Validar aqui igual ao banco evita o pior caso — o botão
 * liberar e o servidor recusar, com uma mensagem que o cliente não
 * entende.
 */
function emailValido(v) {
  const t = String(v ?? "").trim();
  return t.length <= 120 && /^[^@ ]+@[^@ ]+[.][^@ ]+$/.test(t);
}

/* --- 4. dados e confirmação --------------------------------------- */
function passoDados() {
  const { servico, barbeiro, dia, horario } = estado;

  const campoNome = el("input", {
    class: "campo",
    id: "pub-nome",
    value: estado.nome,
    placeholder: "Como devemos te chamar",
    autocomplete: "name",
    oninput: (e) => {
      estado.nome = e.target.value;
      validar();
    },
  });

  const campoTel = el("input", {
    class: "campo",
    id: "pub-tel",
    type: "tel",
    value: estado.telefone,
    placeholder: "(79) 99999-0000",
    autocomplete: "tel",
    inputmode: "numeric",
    oninput: (e) => {
      e.target.value = mascararTelefone(e.target.value);
      estado.telefone = e.target.value;
      validar();
    },
  });

  const campoEmail = el("input", {
    class: "campo",
    id: "pub-email",
    type: "email",
    value: estado.email,
    placeholder: "voce@exemplo.com",
    autocomplete: "email",
    inputmode: "email",
    oninput: (e) => {
      estado.email = e.target.value;
      validar();
    },
  });

  const botao = el(
    "button",
    { class: "btn btn-primario btn-bloco", type: "button", disabled: true, onclick: confirmar },
    "Confirmar agendamento",
  );

  function validar() {
    botao.disabled =
      estado.nome.trim().length < 2 ||
      digitos(estado.telefone).length < 10 ||
      !emailValido(estado.email);
  }

  async function confirmar() {
    if (estado.enviando) return;
    estado.enviando = true;
    estado.erro = null;
    let idsCriados = [];
    let itens = produtosDoAgendamento(estado.produtos ?? [], estado.produtosSelecionados);
    try {
      await comCarregamento(botao, "Confirmando…", async () => {
        if (estado.produtosSelecionados.size) {
          const atuais = await listarProdutos(estado.barbearia.id, { somenteAtivos: true });
          const atualizados = produtosDoAgendamento(atuais, estado.produtosSelecionados);
          if (JSON.stringify(itens) !== JSON.stringify(atualizados) || atualizados.length !== estado.produtosSelecionados.size) {
            estado.produtos = atuais;
            estado.produtosSelecionados = new Map(atualizados.map((p) => [p.id, p.quantidade]));
            const erro = new Error("A disponibilidade ou o preço de um produto mudou. Confira a seleção antes de confirmar.");
            erro.code = "PRODUTOS_ALTERADOS";
            throw erro;
          }
          itens = atualizados;
        }
        const clienteId = await registrarClientePublico(
          estado.barbearia.id,
          estado.nome,
          estado.telefone,
          estado.email,
        );

        idsCriados = await criarAgendamentos(estado.barbearia.id, {
          dia,
          inicioMin: horario,
          barbeiro,
          servicos: estado.escolhidos,
          clienteId,
          clienteNome: estado.nome,
          clienteTelefone: estado.telefone,
          clienteEmail: estado.email,
          observacoes: observacoesComProdutos(estado.observacoes, itens, moeda),
          origem: "publico",
        });
      });

      // guarda no navegador para o cliente poder cancelar depois
      for (const id of idsCriados) lembrar(estado.barbearia.slug, id);

      // e guarda os dados dele, para o próximo agendamento já vir pronto
      lembrarCliente(estado.barbearia.slug, {
        nome: estado.nome,
        telefone: estado.telefone,
        email: estado.email,
      });

      estado.confirmado = { servico, barbeiro, dia, horario, produtos: itens };
      desenhar();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (erro) {
      console.error(erro);
      estado.erro = mensagemDeErro(erro);
      if (erro?.code === "OCUPADO") {
        estado.horario = null;
        estado.horarios = null;
        carregarHorarios();
      }
      desenhar();
      falha(estado.erro);
    } finally {
      estado.enviando = false;
    }
  }

  const corpo = el("div", {}, [
    // Aparelho compartilhado existe: o balcão do salão, o celular da
    // família. Por isso o reconhecimento vem com uma saída visível, e
    // não como um preenchimento silencioso que ninguém sabe desfazer.
    estado.reconhecido
      ? el("div", { class: "reconhecido" }, [
          el("span", {}, [
            "Oi de novo, ",
            el("strong", {}, String(estado.nome).trim().split(/\s+/)[0]),
            "! Confira se está tudo certo.",
          ]),
          el(
            "button",
            {
              class: "btn btn-fantasma btn-mini",
              type: "button",
              onclick: () => {
                esquecerCliente(estado.barbearia.slug);
                Object.assign(estado, { nome: "", telefone: "", email: "", reconhecido: false });
                desenhar();
              },
            },
            "Não sou eu",
          ),
        ])
      : null,

    el("div", { class: "grupo" }, [
      el("label", { class: "rotulo", for: "pub-nome" }, "Nome completo"),
      campoNome,
    ]),
    el("div", { class: "grupo" }, [
      el("label", { class: "rotulo", for: "pub-tel" }, "WhatsApp"),
      campoTel,
    ]),
    el("div", { class: "grupo" }, [
      el("label", { class: "rotulo", for: "pub-email" }, "E-mail"),
      campoEmail,
      el("p", { class: "fraco pequeno", style: { marginTop: "6px" } },
        "É por aqui que você recebe a confirmação e o lembrete do horário."),
    ]),
    el("div", { class: "grupo" }, [
      el("label", { class: "rotulo", for: "pub-obs" }, "Alguma observação? (opcional)"),
      el("input", {
        class: "campo",
        id: "pub-obs",
        value: estado.observacoes,
        placeholder: "Máquina 2 nas laterais…",
        oninput: (e) => (estado.observacoes = e.target.value),
      }),
    ]),

    el("div", { class: "resumo" }, [
      el("p", { style: { fontWeight: "500" } }, servico.nome),
      el("p", { class: "suave" },
        `${barbeiro.nome} — ${dataLonga(dia)} às ${minutosParaHora(horario)} — ${moeda(servico.precoCentavos)}`),
      resumoProdutos(true),
    ]),

    estado.erro ? el("div", { class: "aviso aviso-erro", style: { marginTop: "12px" } }, estado.erro) : null,

    el("div", { style: { marginTop: "14px" } }, botao),
  ]);

  validar();
  return passo(4, "Seus dados", false, corpo);
}

/* --- confirmação -------------------------------------------------- */
function telaConfirmado() {
  const { servico, barbeiro, dia, horario, produtos = [] } = estado.confirmado;
  const wpp = digitos(estado.barbearia.whatsapp ?? estado.barbearia.telefone ?? "");

  return el("section", { class: "cartao cartao-corpo centro" }, [
    el("div", { style: { fontSize: "2.5rem" }, "aria-hidden": "true" }, "✅"),
    el("h2", { style: { marginTop: "8px" } }, "Horário reservado!"),
    el("p", { class: "suave pequeno", style: { marginTop: "4px" } },
      "Guarde os detalhes abaixo e chegue com alguns minutos de antecedência."),

    el("dl", { class: "recibo" }, [
      linhaRecibo("Serviço", servico.nome),
      linhaRecibo("Barbeiro", barbeiro.nome),
      linhaRecibo("Data", dataLonga(dia)),
      linhaRecibo("Horário", minutosParaHora(horario)),
      linhaRecibo("Valor", moeda(servico.precoCentavos)),
      ...produtos.map((p) => linhaRecibo(`${p.quantidade} × ${p.nome}`, moeda(p.subtotalCentavos))),
      produtos.length ? linhaRecibo("Total dos produtos", moeda(totalProdutos(produtos))) : null,
      linhaRecibo("Em nome de", estado.nome),
    ]),

    el("div", { class: "pilha", style: { marginTop: "18px" } }, [
      wpp
        ? el("a", {
            class: "btn btn-secundario",
            href: `https://wa.me/55${wpp}`,
            target: "_blank",
            rel: "noreferrer noopener",
          }, "Falar no WhatsApp")
        : null,
      el(
        "button",
        {
          class: "btn btn-fantasma",
          type: "button",
          onclick: () => {
            Object.assign(estado, {
              servico: null,
              escolhidos: [],
              barbeiro: null,
              horario: null,
              horarios: null,
              observacoes: "",
              erro: null,
              confirmado: null,
              produtosSelecionados: new Map(),
            });
            desenhar();
          },
        },
        "Fazer outro agendamento",
      ),
    ]),
  ]);
}

function linhaRecibo(rotulo, valor) {
  return el("div", {}, [el("dt", {}, rotulo), el("dd", {}, valor)]);
}

/* ------------------------------------------------------------------ */
/* Meus agendamentos e cancelamento                                    */
/* ------------------------------------------------------------------ */
function meusAgendamentos() {
  if (!estado.barbearia || estado.meus.length === 0) return null;

  return el("section", { class: "cartao passo", style: { marginTop: "24px" } }, [
    el("h2", { class: "passo-titulo" }, [
      el("span", { class: "passo-numero pronto" }, "✓"),
      "Seus horários marcados",
    ]),

    ...estado.meus.map((a) => cartaoMeuAgendamento(a)),

    el("p", { class: "fraco pequeno", style: { marginTop: "10px" } },
      `O cancelamento deve ser feito com no mínimo ${HORAS_MINIMAS_CANCELAMENTO} horas ` +
        "de antecedência. Depois disso, fale direto com o estabelecimento."),
  ]);
}

/** Catálogo opcional apresentado antes da confirmação do horário. */
function vitrineProdutos() {
  const produtos = (estado.produtos ?? []).filter((p) => p.ativo && Number.isInteger(p.estoque) && p.estoque > 0);
  if (produtos.length === 0) return null;

  function atualizar() {
    document.getElementById("resumo-produtos")?.replaceWith(resumoProdutos());
    document.getElementById("resumo-produtos-confirmacao")?.replaceWith(resumoProdutos(true));
  }

  return el("section", { class: "passo produtos-publicos" }, [
    el("h2", { class: "passo-titulo" }, `Produtos ${flexoes(estado.barbearia).de}`),
    el("p", { class: "suave pequeno" }, "Marque o que quiser: peça pelo WhatsApp, sem agendar, ou retire junto com o seu horário."),
    el(
      "div",
      { class: "catalogo", style: { marginTop: "12px" } },
      produtos.map((p) => {
        const selecionado = estado.produtosSelecionados.has(p.id);
        const quantidade = el("input", {
          class: "campo quantidade-produto", type: "number", min: 1, max: p.estoque, step: 1,
          value: estado.produtosSelecionados.get(p.id) ?? 1, disabled: !selecionado,
          "aria-label": `Quantidade de ${p.nome}`,
          oninput: (e) => {
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n >= 1 && n <= p.estoque && estado.produtosSelecionados.has(p.id)) {
              estado.produtosSelecionados.set(p.id, n);
              atualizar();
            }
          },
          onchange: (e) => {
            const n = Math.min(p.estoque, Math.max(1, Math.floor(Number(e.target.value) || 1)));
            e.target.value = String(n);
            if (estado.produtosSelecionados.has(p.id)) estado.produtosSelecionados.set(p.id, n);
            atualizar();
          },
        });
        return el("article", { class: "produto" }, [
          el("div", { class: "produto-foto" }, [
            p.fotoUrl
              ? el("img", { src: p.fotoUrl, alt: p.nome, loading: "lazy" })
              : el("span", { class: "sem-foto", "aria-hidden": "true" }, "📦"),
          ]),
          el("div", { class: "produto-corpo" }, [
            el("h3", {}, p.nome),
            p.descricao ? el("p", { class: "pequeno suave" }, p.descricao) : null,
            el("p", { class: "preco num" }, moeda(p.precoCentavos)),
            el("label", { class: "marcador" }, [
              el("input", {
                type: "checkbox", checked: selecionado,
                onchange: (e) => {
                  quantidade.disabled = !e.target.checked;
                  if (e.target.checked) estado.produtosSelecionados.set(p.id, Number(quantidade.value) || 1);
                  else estado.produtosSelecionados.delete(p.id);
                  atualizar();
                },
              }),
              "Selecionar",
            ]),
            el("label", { class: "rotulo" }, ["Quantidade", quantidade]),
          ]),
        ]);
      }),
    ),
    resumoProdutos(),
  ]);
}

function resumoProdutos(confirmacao = false) {
  const itens = produtosDoAgendamento(estado.produtos ?? [], estado.produtosSelecionados);
  const pedido = !confirmacao && itens.length ? linkPedido(itens) : null;
  return el("div", {
    id: confirmacao ? "resumo-produtos-confirmacao" : "resumo-produtos",
    class: "resumo-produtos", "aria-live": "polite",
  }, itens.length ? [
    el("p", {}, "Produtos selecionados"),
    el("ul", {}, itens.map((p) => el("li", {}, `${p.quantidade} × ${p.nome} — ${moeda(p.subtotalCentavos)}`))),
    el("strong", {}, `Total dos produtos: ${moeda(totalProdutos(itens))}`),
    pedido
      ? el("a", { class: "btn btn-whatsapp btn-bloco", href: pedido, target: "_blank", rel: "noopener noreferrer" },
          "Solicitar pelo WhatsApp")
      : null,
  ] : []);
}

/** Mensagem pronta para a loja, só com os produtos marcados. */
function linkPedido(itens) {
  const b = estado.barbearia;
  const numero = digitos(b.whatsapp ?? b.telefone ?? "");
  if (numero.length < 10) return null;
  const nome = String(estado.nome ?? "").trim();
  const texto = [
    `Olá! Quero pedir estes produtos da ${b.nome}:`,
    ...itens.map((p) => `• ${p.quantidade} × ${p.nome} — ${moeda(p.subtotalCentavos)}`),
    `Total: ${moeda(totalProdutos(itens))}`,
    nome ? `Meu nome: ${nome}` : null,
  ].filter(Boolean).join("\n");
  return `https://wa.me/${numero.length <= 11 ? `55${numero}` : numero}?text=${encodeURIComponent(texto)}`;
}

function cartaoMeuAgendamento(a) {
  const veredito = podeCancelar(a, estado.barbearia.timezone);

  return el("div", { class: "resumo", style: { marginBottom: "8px" } }, [
    el("div", { class: "entre" }, [
      el("div", { class: "crescer" }, [
        el("p", { style: { fontWeight: "500" } }, a.servicoNome),
        el("p", { class: "suave pequeno" },
          `${a.barbeiroNome} — ${dataLonga(a.dia)} às ${minutosParaHora(a.inicioMin)}`),
      ]),
    ]),

    el(
      "button",
      {
        class: `btn ${veredito.pode ? "btn-perigo" : "btn-secundario"} btn-bloco btn-mini`,
        type: "button",
        style: { marginTop: "10px" },
        disabled: !veredito.pode,
        title: veredito.pode
          ? `Cancelamento permitido até ${HORAS_MINIMAS_CANCELAMENTO} horas antes`
          : veredito.motivo,
        onclick: (e) => cancelar(a, e.target),
      },
      veredito.pode ? "Cancelar agendamento" : "Fora do prazo de cancelamento",
    ),

    // A regra aparece SEMPRE, e não só quando o botão é recusado: o
    // cliente precisa saber do limite antes de contar com ele.
    el("p", { class: "fraco pequeno", style: { marginTop: "6px" } },
      veredito.pode
        ? `Cancelamento com no mínimo ${HORAS_MINIMAS_CANCELAMENTO} horas de antecedência.`
        : veredito.motivo),
  ]);
}

async function cancelar(agendamento, botao) {
  const certeza = window.confirm(
    `Cancelar ${agendamento.servicoNome} de ${dataLonga(agendamento.dia)} às ` +
      `${minutosParaHora(agendamento.inicioMin)}?`,
  );
  if (!certeza) return;

  try {
    await comCarregamento(botao, "Cancelando…", () =>
      cancelarPeloCliente(estado.barbearia.id, agendamento, estado.barbearia.timezone),
    );
    esquecer(estado.barbearia.slug, agendamento.id);
    estado.meus = estado.meus.filter((x) => x.id !== agendamento.id);
    estado.horarios = null;
    desenhar();
    carregarHorarios();
  } catch (erro) {
    falha(mensagemDeErro(erro));
  }
}

/** Relê no banco o que este navegador agendou, para pegar mudanças. */
async function carregarMeus() {
  const ids = idsGuardados(estado.barbearia.slug);
  if (ids.length === 0) return;

  const encontrados = await Promise.all(
    ids.map((id) =>
      obterAgendamento(estado.barbearia.id, id).catch(() => null),
    ),
  );

  const hoje = hojeNaBarbearia(estado.barbearia.timezone);
  estado.meus = encontrados
    .filter((a) => a && ["agendado", "confirmado"].includes(a.status) && a.dia >= hoje)
    .sort((a, b) => String(a.dia).localeCompare(String(b.dia)) || a.inicioMin - b.inicioMin);

  // o que já passou ou foi cancelado sai da memória do navegador
  for (const id of ids) {
    if (!estado.meus.some((a) => a.id === id)) esquecer(estado.barbearia.slug, id);
  }

  desenhar();
}

/* ------------------------------------------------------------------ */
/* Horários livres                                                     */
/* ------------------------------------------------------------------ */
let buscaAtual = 0;

async function carregarHorarios() {
  const { barbearia, barbeiro, servico, dia } = estado;
  if (!barbeiro || !servico) return;

  const minhaBusca = ++buscaAtual;
  estado.erroHorarios = null;
  estado.horarios = null;
  desenhar();

  try {
    const [reservas, bloqueios] = await Promise.all([
      listarReservasDoDia(barbearia.id, dia),
      listarBloqueiosDoDia(barbearia.id, dia),
    ]);

    // o cliente pode ter trocado de dia enquanto isto carregava
    if (minhaBusca !== buscaAtual) return;

    estado.horarios = horariosDisponiveis({
      barbearia,
      dia,
      barbeiroId: barbeiro.id,
      barbeiro,
      duracaoMin: servico.duracaoMin,
      reservas,
      bloqueios,
    });
  } catch (erro) {
    console.error(erro);
    if (minhaBusca !== buscaAtual) return;
    estado.horarios = null;
    estado.erroHorarios = mensagemDeErro(erro);
  }

  desenhar();
}

/* ------------------------------------------------------------------ */
function aviso(texto) {
  return el("div", { class: "cartao cartao-corpo centro" }, [
    el("p", { class: "suave" }, texto),
  ]);
}
