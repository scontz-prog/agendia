/**
 * Agenda do dia — grade horário × barbeiro.
 *
 * Os atendimentos são posicionados por cima da coluna do barbeiro, com
 * altura proporcional à duração. Clicar num espaço vazio já abre o
 * formulário com barbeiro e horário preenchidos: é o gesto que o dono
 * repete o dia inteiro, então precisa custar um toque.
 */

import { el, render, carregando, vazio, dadosDoForm } from "../lib/dom.js";
import { abrirModal, fecharModal, sucesso, falha, confirmar, comCarregamento, mensagemDeErro, mostrarErro } from "../lib/ui.js";
import {
  moeda,
  telefone,
  duracao,
  minutosParaHora,
  horaParaMinutos,
  dataLonga,
  somarDias,
  diaDaSemana,
  mascararTelefone,
  ROTULO_STATUS,
} from "../lib/formato.js";
import { agoraNaBarbearia, hojeNaBarbearia } from "../lib/fuso.js";
import { irPara, recarregarRota } from "../lib/router.js";
import { contexto } from "../dados/sessao.js";
import { avatarBarbeiro } from "../lib/marca.js";
import { calcularHorariosLivres } from "../lib/horarios.js";
import { termos, flexoes, maiuscula } from "../config/segmentos.js";
import { expedienteDoDia, intervaloDe } from "../dados/barbearias.js";
import { listarBarbeiros } from "../dados/barbeiros.js";
import { listarServicos } from "../dados/servicos.js";
import { listarClientes, salvarCliente } from "../dados/clientes.js";
import { listarBloqueiosDoDia, bloqueado } from "../dados/bloqueios.js";
import {
  listarAgendamentosDoDia,
  listarAgendamentosDoPeriodo,
  criarAgendamentos,
  remarcarAgendamento,
  servicosDaVisita,
  duracaoTotal,
  horariosDisponiveis,
  listarReservasDoDia,
  atualizarStatus,
  excluirAgendamento,
} from "../dados/agendamentos.js";

// 84px por hora deixa um atendimento de 30 min com ~40px de altura — perto
// do alvo de toque confortável no celular sem esticar demais o dia. Serviços
// de 15 min ficam menores por definição: a altura representa a duração, e
// aumentá-la mentiria sobre a agenda.
const ALTURA_HORA = 84;
const PPM = ALTURA_HORA / 60;
const PASSO_CLIQUE = 15;

export async function telaAgenda({ container, params, ehAtual }) {
  const { barbearia, perfil } = contexto();
  const T = termos(barbearia);
  const F = flexoes(barbearia);
  const hoje = hojeNaBarbearia(barbearia.timezone);
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(params.get("dia") ?? "") ? params.get("dia") : hoje;

  container.append(carregando("Carregando a agenda…"));

  const mes = dia.slice(0, 7);
  const [todosBarbeiros, servicos, clientes, agendamentos, bloqueios, doMes] = await Promise.all([
    listarBarbeiros(barbearia.id, { somenteAtivos: true }),
    listarServicos(barbearia.id, { somenteAtivos: true }),
    listarClientes(barbearia.id),
    listarAgendamentosDoDia(barbearia.id, dia),
    listarBloqueiosDoDia(barbearia.id, dia),
    // o mês inteiro só para saber QUAIS dias têm atendimento — é uma
    // consulta de intervalo no mesmo campo `dia`, sem índice composto
    listarAgendamentosDoPeriodo(barbearia.id, `${mes}-01`, `${mes}-31`),
  ]);

  if (!ehAtual()) return;

  // O barbeiro vê a coluna dele e mais nenhuma. O filtro é na lista que
  // monta a grade inteira, não no visual: assim os agendamentos dos
  // colegas nem chegam a ser desenhados.
  const soMinhaAgenda = perfil.papel === "barbeiro";
  const barbeiros = soMinhaAgenda
    ? todosBarbeiros.filter((b) => b.id === perfil.barbeiroId)
    : todosBarbeiros;

  if (soMinhaAgenda && barbeiros.length === 0) {
    render(
      container,
      el("div", { class: "cabecalho-tela" }, [el("div", {}, [el("h1", {}, "Minha agenda")])]),
      vazio(
        `Seu acesso ainda não está ligado a um ${T.profissional}`,
        `Peça ao dono ${F.de} para vincular o seu acesso ao seu cadastro, na tela de Acessos.`,
      ),
    );
    return;
  }

  const expediente = expedienteDoDia(barbearia, diaDaSemana(dia));
  // Quantos atendimentos ativos por dia do mês — é o que pinta o
  // calendário. Para o barbeiro, só os dele: a agenda que ele enxerga.
  const porDia = new Map();
  for (const a of doMes) {
    if (a.status === "cancelado") continue;
    if (soMinhaAgenda && a.barbeiroId !== perfil.barbeiroId) continue;
    porDia.set(a.dia, (porDia.get(a.dia) ?? 0) + 1);
  }

  // o almoço de cada um aparece como período ocupado na coluna dele
  const almocos = !expediente ? [] : barbeiros.flatMap((b) => {
    const almoco = intervaloDe(expediente, b);
    return almoco
      ? [{ barbeiroId: b.id, inicioMin: horaParaMinutos(almoco.inicio), fimMin: horaParaMinutos(almoco.fim), motivo: "Almoço" }]
      : [];
  });
  const ocupacoes = [...bloqueios, ...almocos];

  const estado = { barbearia, dia, hoje, barbeiros, servicos, clientes, agendamentos, bloqueios: ocupacoes, expediente, porDia };

  render(
    container,
    el("div", { class: "cabecalho-tela" }, [
      el("div", {}, [el("h1", {}, soMinhaAgenda ? "Minha agenda" : "Agenda")]),
      barbeiros.length
        ? el(
            "button",
            {
              class: "btn btn-primario",
              type: "button",
              onclick: () => abrirNovo(estado, barbeiros[0].id, horaSugerida(estado)),
            },
            "Novo agendamento",
          )
        : null,
    ]),
    calendarioDoMes(estado),
    barraDeDias(estado),
    barbeiros.length === 0
      ? vazio(
          `Cadastre um ${T.profissional} primeiro`,
          `A agenda mostra uma coluna por ${T.profissional} ativo.`,
          el(
            "button",
            { class: "btn btn-primario", type: "button", onclick: () => irPara("/barbeiros") },
            `Ir para ${maiuscula(T.profissionais)}`,
          ),
        )
      : [grade(estado), listaMobile(estado)],
    barbeiros.length ? legenda(barbeiros) : null,
  );
}

/* ------------------------------------------------------------------ */
/* Calendário do mês                                                   */
/*                                                                     */
/* Antes só dava para saber se um dia tinha atendimento entrando nele.  */
/* Aqui o mês inteiro aparece de uma vez, e o que interessa é achado    */
/* pela cor: dia com atendimento vem marcado, com a quantidade.         */
/* ------------------------------------------------------------------ */
const DIAS_CURTOS = ["D", "S", "T", "Q", "Q", "S", "S"];

function calendarioDoMes({ dia, hoje, porDia }) {
  const [ano, mes] = dia.split("-").map(Number);
  const primeiro = new Date(Date.UTC(ano, mes - 1, 1));
  const diasNoMes = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const ir = (novo) => irPara(`/agenda?dia=${novo}`);

  const celulas = [];
  // vazios até o primeiro dia cair no dia da semana certo
  for (let i = 0; i < primeiro.getUTCDay(); i++) {
    celulas.push(el("span", { class: "dia-mes vazio", "aria-hidden": "true" }));
  }

  for (let n = 1; n <= diasNoMes; n++) {
    const data = `${ano}-${String(mes).padStart(2, "0")}-${String(n).padStart(2, "0")}`;
    const quantos = porDia.get(data) ?? 0;
    const classes = ["dia-mes"];
    if (data === dia) classes.push("escolhido");
    if (data === hoje) classes.push("hoje");
    if (quantos) classes.push("com-agendamento");

    celulas.push(
      el(
        "button",
        {
          type: "button",
          class: classes.join(" "),
          onclick: () => ir(data),
          "aria-label": `${n} — ${quantos ? `${quantos} atendimento(s)` : "sem atendimentos"}`,
          "aria-current": data === dia ? "date" : null,
        },
        [
          el("span", { class: "numero" }, String(n)),
          quantos ? el("span", { class: "quantos" }, String(quantos)) : null,
        ],
      ),
    );
  }

  const trocarMes = (passo) => {
    const d = new Date(Date.UTC(ano, mes - 1 + passo, 1));
    ir(d.toISOString().slice(0, 10));
  };

  return el("section", { class: "calendario" }, [
    el("div", { class: "calendario-topo" }, [
      el("button", { class: "navegar", type: "button", "aria-label": "Mês anterior", onclick: () => trocarMes(-1) }, "‹"),
      el("p", { class: "mes-nome" }, mesPorExtenso(dia)),
      el("button", { class: "navegar", type: "button", "aria-label": "Próximo mês", onclick: () => trocarMes(1) }, "›"),
    ]),
    el("div", { class: "calendario-grade" }, [
      ...DIAS_CURTOS.map((d, i) => el("span", { class: "cabecalho-dia", "aria-hidden": "true", key: i }, d)),
      ...celulas,
    ]),
  ]);
}

function mesPorExtenso(dia) {
  const d = new Date(`${dia}T12:00:00Z`);
  const texto = d.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/* ------------------------------------------------------------------ */
/* Barra de navegação de dias                                          */
/* ------------------------------------------------------------------ */
function barraDeDias({ dia, hoje, expediente, agendamentos }) {
  const ir = (novo) => irPara(`/agenda?dia=${novo}`);
  const ativos = agendamentos.filter((a) => a.status !== "cancelado").length;

  return el("div", {}, [
    el("div", { class: "agenda-barra" }, [
      el("button", { class: "navegar", type: "button", "aria-label": "Dia anterior", onclick: () => ir(somarDias(dia, -1)) }, "‹"),
      el("div", { class: "data-atual" }, [
        el("p", { class: "dia" }, dataLonga(dia)),
        el("p", { class: "expediente" },
          expediente
            ? `${expediente.abre} às ${expediente.fecha} — ${ativos} atendimento(s)`
            : "Fechado neste dia — encaixes ainda podem ser lançados"),
      ]),
      el("button", { class: "navegar", type: "button", "aria-label": "Próximo dia", onclick: () => ir(somarDias(dia, 1)) }, "›"),
    ]),
    el("div", { class: "agenda-ferramentas" }, [
      el("input", {
        class: "campo",
        type: "date",
        value: dia,
        "aria-label": "Escolher data",
        onchange: (e) => e.target.value && ir(e.target.value),
      }),
      dia !== hoje
        ? el("button", { class: "btn btn-secundario", type: "button", onclick: () => ir(hoje) }, "Hoje")
        : null,
    ]),
  ]);
}

function legenda(barbeiros) {
  return el(
    "div",
    { class: "legenda" },
    barbeiros.map((b) =>
      el("span", {}, [avatarBarbeiro(b, { tamanho: 22 }), b.nome]),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Grade                                                               */
/* ------------------------------------------------------------------ */
function janela({ expediente, agendamentos, bloqueios }) {
  let inicio = horaParaMinutos(expediente?.abre ?? "08:00");
  let fim = horaParaMinutos(expediente?.fecha ?? "20:00");

  // se houver encaixe fora do expediente, a grade estica para mostrá-lo
  for (const a of agendamentos) {
    inicio = Math.min(inicio, Math.floor(a.inicioMin / 60) * 60);
    fim = Math.max(fim, Math.ceil(a.fimMin / 60) * 60);
  }
  for (const b of bloqueios) {
    inicio = Math.min(inicio, Math.floor(b.inicioMin / 60) * 60);
    fim = Math.max(fim, Math.ceil(b.fimMin / 60) * 60);
  }

  inicio = Math.max(0, inicio);
  fim = Math.min(1440, Math.max(fim, inicio + 120));
  return { inicio, fim, altura: (fim - inicio) * PPM };
}

function grade(estado) {
  const { barbeiros } = estado;
  const { inicio, fim, altura } = janela(estado);

  const horas = [];
  for (let m = Math.ceil(inicio / 60) * 60; m <= fim; m += 60) horas.push(m);

  const regua = el("div", { class: "regua" }, [
    el("div", { class: "regua-cabecalho" }),
    el(
      "div",
      { class: "regua-corpo", style: { height: `${altura}px` } },
      horas.map((m) =>
        el("span", { class: "marca-hora", style: { top: `${(m - inicio) * PPM}px` } },
          minutosParaHora(m)),
      ),
    ),
  ]);

  const colunas = barbeiros.map((barbeiro) =>
    coluna(estado, barbeiro, { inicio, fim, altura, horas }),
  );

  // A grade rola na horizontal (colunas) e acompanha a rolagem da página
  // na vertical — no celular isso é mais natural do que dois eixos presos
  // dentro de uma caixa.
  return el("div", { class: "grade" }, el("div", { class: "grade-interna" }, [regua, ...colunas]));
}

// No celular, cada profissional tem sua própria lista, sem grade lateral.
function listaMobile(estado) {
  const { barbeiros, agendamentos, bloqueios, expediente } = estado;
  return el("div", { class: "agenda-mobile" }, barbeiros.map((b) => {
    const atendimentos = agendamentos.filter((a) => a.barbeiroId === b.id);
    const intervalos = atendimentos.filter((a) => a.status !== "cancelado" && a.status !== "faltou")
      .map((a) => ({ inicio: a.inicioMin, fim: a.fimMin }));
    const itens = [
      ...atendimentos.map((a) => ({ inicioMin: a.inicioMin, atendimento: a })),
      ...bloqueios.filter((x) => !x.barbeiroId || x.barbeiroId === b.id)
        .map((x) => ({ inicioMin: x.inicioMin, bloqueio: x })),
    ].sort((a, c) => a.inicioMin - c.inicioMin);
    const livres = expediente ? calcularHorariosLivres({
      abre: horaParaMinutos(expediente.abre), fecha: horaParaMinutos(expediente.fecha),
      duracao: PASSO_CLIQUE, intervalos, passo: PASSO_CLIQUE,
    }).filter((m) => !bloqueado(bloqueios, b.id, m, m + PASSO_CLIQUE)) : [];
    return el("section", { class: "agenda-mobile-profissional" }, [
      el("h2", { class: "agenda-mobile-titulo" }, [avatarBarbeiro(b, { tamanho: 32 }), b.nome]),
      ...itens.map(({ atendimento: a, bloqueio: x }) => x
        ? el("div", { class: "agenda-mobile-atendimento" }, [
            el("strong", {}, `${minutosParaHora(x.inicioMin)} – ${minutosParaHora(x.fimMin)}`),
            el("small", {}, x.motivo ?? "Bloqueado"),
          ])
        : el("button", { class: "agenda-mobile-atendimento", type: "button", onclick: () => abrirDetalhe(estado, a) }, [
            el("strong", {}, `${minutosParaHora(a.inicioMin)} – ${minutosParaHora(a.fimMin)}`),
            el("span", {}, a.clienteNome), el("small", {}, `${a.servicoNome} — ${ROTULO_STATUS[a.status] ?? a.status}`),
          ])),
      !itens.length ? el("p", { class: "suave pequeno" }, "Sem agendamentos neste dia.") : null,
      livres.length ? el("details", {}, [
        el("summary", {}, "Horários livres"),
        el("div", { class: "agenda-mobile-horarios" }, livres.map((m) => el("button", {
          class: "btn btn-secundario", type: "button", onclick: () => abrirNovo(estado, b.id, minutosParaHora(m)),
        }, minutosParaHora(m)))),
      ]) : null,
    ]);
  }));
}

function coluna(estado, barbeiro, { inicio, fim, altura, horas }) {
  const { agendamentos, bloqueios, dia, hoje, barbearia } = estado;

  const corpo = el("div", {
    class: "coluna-corpo",
    style: { height: `${altura}px` },
    onclick: (evento) => {
      if (evento.target.closest("[data-bloco]")) return;
      const caixa = evento.currentTarget.getBoundingClientRect();
      const minuto = inicio + (evento.clientY - caixa.top) / PPM;
      const arredondado = Math.round(minuto / PASSO_CLIQUE) * PASSO_CLIQUE;
      abrirNovo(
        estado,
        barbeiro.id,
        minutosParaHora(Math.min(fim - PASSO_CLIQUE, Math.max(inicio, arredondado))),
      );
    },
  });

  for (const m of horas) {
    corpo.append(
      el("div", { class: "linha-hora", style: { top: `${(m - inicio) * PPM}px` } }),
      el("div", { class: "linha-meia", style: { top: `${(m + 30 - inicio) * PPM}px` } }),
    );
  }

  if (dia === hoje) {
    const agora = agoraNaBarbearia(barbearia.timezone).minutos;
    if (agora >= inicio && agora <= fim) {
      corpo.append(el("div", { class: "agora", style: { top: `${(agora - inicio) * PPM}px` } }));
    }
  }

  for (const b of bloqueios) {
    if (b.barbeiroId && b.barbeiroId !== barbeiro.id) continue;
    const topo = Math.max(inicio, b.inicioMin);
    const base = Math.min(fim, b.fimMin);
    if (base <= topo) continue;
    corpo.append(
      el(
        "div",
        {
          class: "bloco bloco-bloqueio",
          style: { top: `${(topo - inicio) * PPM}px`, height: `${(base - topo) * PPM}px` },
        },
        el("span", { class: "hora" }, b.motivo ?? "Bloqueado"),
      ),
    );
  }

  for (const a of agendamentos.filter((x) => x.barbeiroId === barbeiro.id)) {
    const inativo = a.status === "cancelado" || a.status === "faltou";
    corpo.append(
      el(
        "button",
        {
          class: `bloco ${inativo ? "bloco-inativo" : ""}`,
          type: "button",
          dataset: { bloco: "1" },
          style: {
            top: `${(a.inicioMin - inicio) * PPM}px`,
            height: `${Math.max(20, (a.fimMin - a.inicioMin) * PPM - 2)}px`,
            background: "var(--superficie-2)",
            border: "1px solid var(--borda)",
          },
          onclick: () => abrirDetalhe(estado, a),
        },
        [
          el("span", { class: "hora" }, `${minutosParaHora(a.inicioMin)} ${a.clienteNome}`),
          el("span", { class: "servico" }, a.servicoNome),
        ],
      ),
    );
  }

  return el("div", { class: "coluna" }, [
    el("div", { class: "coluna-cabecalho" }, [
      avatarBarbeiro(barbeiro, { tamanho: 26 }),
      el("span", { class: "nome" }, barbeiro.nome),
    ]),
    corpo,
  ]);
}

function horaSugerida({ expediente, barbearia, dia, hoje }) {
  const abre = horaParaMinutos(expediente?.abre ?? "09:00");
  if (dia !== hoje) return minutosParaHora(abre);
  const agora = agoraNaBarbearia(barbearia.timezone).minutos;
  const proximo = Math.ceil(Math.max(abre, agora) / PASSO_CLIQUE) * PASSO_CLIQUE;
  return minutosParaHora(Math.min(proximo, 23 * 60 + 45));
}

/* ------------------------------------------------------------------ */
/* Novo agendamento                                                    */
/* ------------------------------------------------------------------ */
const OUTRO_HORARIO = "outro";

function abrirNovo(estado, barbeiroId, hora) {
  const { barbeiros, servicos, clientes, dia, barbearia } = estado;
  const T = termos(barbearia);

  if (servicos.length === 0) {
    abrirModal("Novo agendamento", () =>
      el("div", { class: "aviso aviso-info" },
        `Cadastre ao menos um ${T.servico} antes de agendar — é ele que define a duração e o preço.`),
    );
    return;
  }

  const erro = el("div", { class: "aviso aviso-erro oculto", role: "alert" });
  const resumo = el("p", { class: "fraco pequeno", style: { marginTop: "6px" } });

  const inputDia = el("input", { type: "hidden", name: "dia", value: "" });
  const calendario = el("div", { class: "mini-calendario" });
  const fechado = (data) => !expedienteDoDia(barbearia, diaDaSemana(data));
  let mesNaTela = dia.slice(0, 7);
  inputDia.value = fechado(dia) ? "" : dia;

  function desenharCalendario() {
    const [ano, mes] = mesNaTela.split("-").map(Number);
    const primeiro = new Date(Date.UTC(ano, mes - 1, 1)).getUTCDay();
    const total = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    const mudarMes = (passo) => {
      mesNaTela = new Date(Date.UTC(ano, mes - 1 + passo, 1)).toISOString().slice(0, 7);
      desenharCalendario();
    };
    const dias = Array.from({ length: total }, (_, i) => {
      const data = `${mesNaTela}-${String(i + 1).padStart(2, "0")}`;
      return el("button", {
        type: "button",
        class: `dia-mes ${data === inputDia.value ? "escolhido" : ""}`,
        disabled: fechado(data),
        "aria-label": `${dataLonga(data)}${fechado(data) ? " — fechado" : ""}`,
        "aria-pressed": String(data === inputDia.value),
        onclick: () => {
          inputDia.value = data;
          desenharCalendario();
          listarHorarios();
        },
      }, String(i + 1));
    });
    calendario.replaceChildren(
      el("div", { class: "calendario-topo" }, [
        el("button", { class: "navegar", type: "button", "aria-label": "Mês anterior", onclick: () => mudarMes(-1) }, "‹"),
        el("p", { class: "mes-nome" }, mesPorExtenso(`${mesNaTela}-01`)),
        el("button", { class: "navegar", type: "button", "aria-label": "Próximo mês", onclick: () => mudarMes(1) }, "›"),
      ]),
      el("div", { class: "calendario-grade" }, [
        ...DIAS_CURTOS.map((d) => el("span", { class: "cabecalho-dia", "aria-hidden": "true" }, d)),
        ...Array.from({ length: primeiro }, () => el("span", { "aria-hidden": "true" })),
        ...dias,
      ]),
      el("p", { class: "fraco pequeno" }, inputDia.value ? dataLonga(inputDia.value) : "Escolha um dia aberto."),
    );
  }
  const selBarbeiro = el(
    "select",
    { class: "campo", name: "barbeiroId", required: true, onchange: listarHorarios },
    barbeiros.map((b) => el("option", { value: b.id, selected: b.id === barbeiroId }, b.nome)),
  );

  const caixasServico = servicos.map((s, i) =>
    el("input", { type: "checkbox", value: s.id, checked: i === 0, onchange: listarHorarios }));
  const listaServicos = el("div", { class: "lista-servicos" }, servicos.map((s, i) =>
    el("label", { class: "marcador" }, [
      caixasServico[i],
      el("span", { class: "crescer" }, s.nome),
      el("span", { class: "fraco pequeno" }, `${moeda(s.precoCentavos)} · ${duracao(s.duracaoMin)}`),
    ])));
  const marcados = () => servicos.filter((_, i) => caixasServico[i].checked);

  const selHora = el("select", { class: "campo", name: "hora", "aria-label": "Horário", onchange: mostrarResumo });
  const inputOutro = el("input", { class: "campo oculto", type: "time", name: "outraHora", step: 900, value: hora, "aria-label": "Outro horário", style: { marginTop: "8px" }, onchange: mostrarResumo });

  const inicioEscolhido = () => {
    const valor = selHora.value === OUTRO_HORARIO ? inputOutro.value : selHora.value;
    return valor ? horaParaMinutos(valor) : null;
  };

  function mostrarResumo() {
    inputOutro.classList.toggle("oculto", selHora.value !== OUTRO_HORARIO);
    const lista = marcados();
    const inicio = inicioEscolhido();
    if (!lista.length) {
      resumo.textContent = `Marque ao menos um ${T.servico}.`;
      return;
    }
    const total = lista.reduce((t, s) => t + (s.precoCentavos ?? 0), 0);
    resumo.textContent = `${duracao(duracaoTotal(lista))} — ${moeda(total)}` +
      (inicio === null ? "" : ` — termina às ${minutosParaHora(inicio + duracaoTotal(lista))}`);
  }

  // Só a busca mais recente escreve na lista.
  let busca = 0;
  async function listarHorarios() {
    const minha = ++busca;
    const data = inputDia.value;
    const anterior = selHora.value && selHora.value !== OUTRO_HORARIO ? selHora.value : hora;
    mostrarResumo();
    if (!data || !marcados().length) {
      selHora.replaceChildren();
      return;
    }

    let livres = [];
    try {
      const [reservas, bloqueios] = await Promise.all([
        listarReservasDoDia(barbearia.id, data),
        listarBloqueiosDoDia(barbearia.id, data),
      ]);
      livres = horariosDisponiveis({
        barbearia, dia: data, barbeiroId: selBarbeiro.value,
        barbeiro: barbeiros.find((b) => b.id === selBarbeiro.value),
        duracaoMin: duracaoTotal(marcados()), reservas, bloqueios, incluirPassado: true,
      }).map(minutosParaHora);
    } catch (falhou) {
      console.error(falhou);
    }
    if (minha !== busca) return;

    const escolhido = livres.includes(anterior) ? anterior : livres.find((h) => h >= anterior) ?? livres[0];
    selHora.replaceChildren(
      ...livres.map((h) => el("option", { value: h, selected: h === escolhido }, h)),
      el("option", { value: OUTRO_HORARIO }, livres.length ? "Outro horário (encaixe)…" : "Sem horário livre — digitar…"),
    );
    // sem vaga na lista, o campo de digitar aparece sozinho
    if (!livres.length) selHora.value = OUTRO_HORARIO;
    mostrarResumo();
  }

  // cliente: escolher um cadastrado ou digitar um novo
  const selCliente = el(
    "select",
    { class: "campo", name: "clienteId" },
    [
      el("option", { value: "" }, "— novo cliente —"),
      ...clientes.map((c) => el("option", { value: c.id }, `${c.nome} — ${telefone(c.telefone)}`)),
    ],
  );

  const camposNovo = el("div", { class: "dupla", style: { marginTop: "8px" } }, [
    el("input", { class: "campo", name: "clienteNome", placeholder: "Nome do cliente", "aria-label": "Nome do cliente" }),
    el("input", {
      class: "campo",
      name: "clienteTelefone",
      type: "tel",
      placeholder: "(79) 99999-0000",
      "aria-label": "Telefone do cliente",
      oninput: (e) => (e.target.value = mascararTelefone(e.target.value)),
    }),
    el("input", { class: "campo", name: "clienteEmail", type: "email", placeholder: "E-mail (para os avisos)", "aria-label": "E-mail do cliente" }),
  ]);

  selCliente.addEventListener("change", () => {
    camposNovo.classList.toggle("oculto", Boolean(selCliente.value));
  });

  const form = el("form", { onsubmit: enviar }, [
    grupo("Data", calendario, inputDia),
    grupo("Horário", selHora, inputOutro),
    grupo(maiuscula(T.profissional), selBarbeiro),
    grupo(`${maiuscula(T.servicos)} (pode marcar mais de um)`, listaServicos, resumo),
    grupo(maiuscula(T.cliente), selCliente, camposNovo),
    grupo("Observações", el("input", { class: "campo", name: "observacoes", placeholder: "Opcional" })),
    erro,
    el("div", { class: "modal-acoes" }, [
      el("button", { class: "btn btn-secundario", type: "button", onclick: fecharModal }, "Cancelar"),
      el("button", { class: "btn btn-primario", type: "submit" }, "Agendar"),
    ]),
  ]);

  async function enviar(evento) {
    evento.preventDefault();
    erro.classList.add("oculto");
    const dados = dadosDoForm(form);
    const botao = form.querySelector('button[type="submit"]');

    try {
      const lista = marcados();
      const inicioMin = inicioEscolhido();
      if (!lista.length) throw new Error(`Marque ao menos um ${T.servico}.`);
      if (!dados.dia) throw new Error("Escolha a data.");
      if (inicioMin === null) throw new Error("Escolha o horário.");
      const barbeiro = barbeiros.find((b) => b.id === dados.barbeiroId);

      // Encaixe pode sair do expediente, mas não cair no almoço nem num bloqueio.
      const fim = inicioMin + duracaoTotal(lista);
      const almoco = intervaloDe(expedienteDoDia(barbearia, diaDaSemana(dados.dia)), barbeiro);
      if (almoco && inicioMin < horaParaMinutos(almoco.fim) && fim > horaParaMinutos(almoco.inicio)) {
        throw new Error(`Esse horário cai no almoço (${almoco.inicio} às ${almoco.fim}).`);
      }
      if (bloqueado(await listarBloqueiosDoDia(barbearia.id, dados.dia), barbeiro.id, inicioMin, fim)) {
        throw new Error("Esse horário está bloqueado na agenda.");
      }

      let clienteId = dados.clienteId;
      let clienteNome = clientes.find((c) => c.id === clienteId)?.nome;
      let clienteTelefone = clienteId;
      let clienteEmail = clientes.find((c) => c.id === clienteId)?.email ?? null;

      await comCarregamento(botao, "Agendando…", async () => {
        if (!clienteId) {
          // telefone já cadastrado: não apaga o e-mail que a ficha tinha
          const jaTem = clientes.find((c) => c.id === dados.clienteTelefone.replace(/\D/g, ""));
          clienteEmail = dados.clienteEmail || jaTem?.email || null;
          clienteId = await salvarCliente(barbearia.id, {
            ...jaTem,
            nome: dados.clienteNome,
            telefone: dados.clienteTelefone,
            email: clienteEmail,
          });
          clienteNome = dados.clienteNome;
          clienteTelefone = dados.clienteTelefone;
        }

        await criarAgendamentos(barbearia.id, {
          dia: dados.dia,
          inicioMin,
          barbeiro,
          servicos: lista,
          clienteId,
          clienteNome,
          clienteTelefone,
          // cliente já cadastrado com e-mail na ficha recebe os avisos também
          clienteEmail,
          observacoes: dados.observacoes,
          origem: "painel",
        });
      });

      fecharModal();
      sucesso("Agendamento criado.");
      // mostra o dia em que o horário foi marcado
      if (dados.dia !== dia) irPara(`/agenda?dia=${dados.dia}`);
      else recarregarRota();
    } catch (falhou) {
      mostrarErro(erro, mensagemDeErro(falhou));
      erro.scrollIntoView({ block: "nearest" });
    }
  }

  desenharCalendario();
  abrirModal("Novo agendamento", form);
  listarHorarios();
}

/* ------------------------------------------------------------------ */
/* Detalhe do atendimento                                              */
/* ------------------------------------------------------------------ */
/**
 * Detalhe do atendimento.
 *
 * A agenda é para CONSULTAR: horários, quem vem, o que foi feito. Dizer
 * se o cliente compareceu não acontece mais aqui — mudou para a Visão
 * geral, onde os pendentes ficam reunidos numa lista só. Marcar um a um,
 * caçando bloco na grade, era o caminho mais fácil de esquecer metade.
 *
 * O que sobra aqui: ver os dados, cancelar (que é decisão de agenda, não
 * de fechamento) e excluir.
 */
function abrirDetalhe(estado, agendamento) {
  const { barbearia } = estado;
  const a = agendamento;
  const T = termos(barbearia);

  async function mudar(novo) {
    try {
      await atualizarStatus(barbearia.id, a, novo);
      fecharModal();
      sucesso(`Atendimento: ${ROTULO_STATUS[novo].toLowerCase()}.`);
      recarregarRota();
    } catch (erro) {
      falha(mensagemDeErro(erro));
    }
  }

  abrirModal("Atendimento", () =>
    el("div", {}, [
      el("div", { class: "entre", style: { marginBottom: "14px" } }, [
        el("div", { class: "crescer" }, [
          el("p", { style: { fontSize: "1.0625rem", fontWeight: "500" } }, a.clienteNome),
          el("p", { class: "pequeno suave" }, telefone(a.clienteTelefone)),
        ]),
        el("span", { class: `etiqueta etiqueta-${a.status}` }, ROTULO_STATUS[a.status]),
      ]),

      el("dl", { class: "recibo" }, [
        item(maiuscula(T.servico), a.servicoNome),
        item(maiuscula(T.profissional), a.barbeiroNome),
        item("Horário", `${minutosParaHora(a.inicioMin)} — ${minutosParaHora(a.fimMin)} (${duracao(a.duracaoMin)})`),
        item("Valor", moeda(a.precoCentavos)),
        a.comissaoPercentual
          ? item("Comissão", `${a.comissaoPercentual}% — ${moeda(Math.round((a.precoCentavos * a.comissaoPercentual) / 100))}`)
          : null,
        item("Origem", a.origem === "publico" ? "Link público" : "Painel"),
      ]),

      a.observacoes
        ? el("p", { class: "resumo suave", style: { marginTop: "12px", whiteSpace: "pre-line" } }, a.observacoes)
        : null,

      ["agendado", "confirmado"].includes(a.status)
        ? el("p", { class: "fraco pequeno", style: { marginTop: "14px" } },
            "Para registrar se o cliente veio ou faltou, use a Visão geral — os pendentes ficam reunidos lá.")
        : null,

      el("div", { class: "modal-acoes" }, [
        el("button", { class: "btn btn-secundario", type: "button", onclick: fecharModal }, "Fechar"),
        ["agendado", "confirmado"].includes(a.status)
          ? el("button", { class: "btn btn-primario", type: "button", onclick: () => abrirRemarcar(estado, a) }, "Remarcar")
          : null,
        a.status !== "cancelado"
          ? el("button", { class: "btn btn-perigo", type: "button", onclick: () => mudar("cancelado") }, "Cancelar atendimento")
          : null,
      ]),

      el(
        "button",
        {
          class: "btn btn-fantasma btn-bloco btn-mini",
          type: "button",
          style: { marginTop: "8px", color: "var(--erro)" },
          onclick: async () => {
            fecharModal();
            const ok = await confirmar(
              "Excluir atendimento",
              "O registro sai do histórico e do faturamento. Para apenas liberar o horário, use Cancelar.",
              "Excluir",
            );
            if (!ok) return;
            try {
              await excluirAgendamento(barbearia.id, a);
              sucesso("Atendimento excluído.");
              recarregarRota();
            } catch (erro) {
              falha(mensagemDeErro(erro));
            }
          },
        },
        "Excluir do histórico",
      ),
    ]),
  );
}

/* ------------------------------------------------------------------ */
/* Remarcação                                                          */
/* ------------------------------------------------------------------ */
async function abrirRemarcar(estado, a) {
  const { barbearia, barbeiros } = estado;
  const T = termos(barbearia);
  fecharModal();

  let itens;
  try {
    itens = await servicosDaVisita(barbearia.id, a);
  } catch (erro) {
    falha(mensagemDeErro(erro));
    return;
  }
  if (!itens.length) itens = [a];
  const ids = itens.map((x) => x.id);
  const total = duracaoTotal(itens);

  const erro = el("div", { class: "aviso aviso-erro oculto", role: "alert" });
  const inputDia = el("input", { class: "campo", type: "date", value: a.dia, required: true, onchange: listar });
  const selBarbeiro = el("select", { class: "campo", onchange: listar },
    barbeiros.map((b) => el("option", { value: b.id, selected: b.id === a.barbeiroId }, b.nome)));
  const selHora = el("select", { class: "campo", required: true });
  const salvar = el("button", { class: "btn btn-primario", type: "submit" }, "Salvar novo horário");

  let busca = 0;
  async function listar() {
    const minha = ++busca;
    const dia = inputDia.value;
    selHora.replaceChildren();
    if (!dia) return;
    try {
      const [reservas, bloqueios] = await Promise.all([
        listarReservasDoDia(barbearia.id, dia),
        listarBloqueiosDoDia(barbearia.id, dia),
      ]);
      const livres = horariosDisponiveis({
        barbearia, dia, barbeiroId: selBarbeiro.value,
        barbeiro: barbeiros.find((b) => b.id === selBarbeiro.value),
        duracaoMin: total, bloqueios,
        // o próprio atendimento não conta como ocupado
        reservas: reservas.filter((r) => !ids.includes(r.agendamentoId)),
      });
      if (minha !== busca) return;
      selHora.replaceChildren(...(livres.length
        ? livres.map((m) => el("option", { value: String(m) }, minutosParaHora(m)))
        : [el("option", { value: "" }, "Sem horário livre neste dia")]));
    } catch (falhou) {
      mostrarErro(erro, mensagemDeErro(falhou));
    }
  }

  const form = el("form", {
    onsubmit: async (evento) => {
      evento.preventDefault();
      erro.classList.add("oculto");
      const barbeiro = barbeiros.find((b) => b.id === selBarbeiro.value);
      try {
        if (!selHora.value) throw new Error("Escolha um horário livre.");
        await comCarregamento(salvar, "Remarcando…", () => remarcarAgendamento(barbearia.id, itens,
          { dia: inputDia.value, inicioMin: Number(selHora.value), barbeiro }));
        fecharModal();
        sucesso("Atendimento remarcado.");
        if (inputDia.value !== estado.dia) irPara(`/agenda?dia=${inputDia.value}`);
        else recarregarRota();
      } catch (falhou) {
        mostrarErro(erro, mensagemDeErro(falhou));
        listar();
      }
    },
  }, [
    el("p", { class: "suave pequeno", style: { marginBottom: "12px" } },
      `${a.clienteNome} — ${itens.map((x) => x.servicoNome).join(" + ")}`),
    grupo("Nova data", inputDia),
    grupo(maiuscula(T.profissional), selBarbeiro),
    grupo("Novo horário", selHora),
    erro,
    el("div", { class: "modal-acoes" }, [
      el("button", { class: "btn btn-secundario", type: "button", onclick: fecharModal }, "Voltar"),
      salvar,
    ]),
  ]);

  abrirModal("Remarcar atendimento", form);
  listar();
}

/* ------------------------------------------------------------------ */
/* Auxiliares de formulário                                            */
/* ------------------------------------------------------------------ */
function grupo(rotulo, ...filhos) {
  return el("div", { class: "grupo" }, [el("span", { class: "rotulo" }, rotulo), ...filhos]);
}

function item(rotulo, valor) {
  return el("div", {}, [el("dt", {}, rotulo), el("dd", {}, valor)]);
}
