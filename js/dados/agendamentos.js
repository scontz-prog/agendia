/**
 * Agendamentos e a trava de horário.
 *
 * O PROBLEMA
 * Num site estático não existe servidor da aplicação para arbitrar quem
 * chegou primeiro. Se dois clientes abrirem o link ao mesmo tempo e
 * confirmarem as 15:00 com o mesmo barbeiro, checar "está livre?" antes
 * de gravar não resolve — os dois leem "livre" e os dois gravam.
 *
 * A SOLUÇÃO
 * Cada bloco de 15 minutos vira um documento em `reservas`, com id
 * determinístico (barbeiro + dia + horário). A gravação acontece dentro
 * de uma transação do Firestore, e as regras de segurança permitem
 * `create` nesses documentos mas proíbem `update`. Resultado: o segundo
 * a chegar recebe erro do próprio banco, não de uma validação de tela.
 * São duas barreiras independentes — a transação e a regra.
 */

import {
  auth,
  db,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  runTransaction,
  serverTimestamp,
} from "../config/firebase.js";
import {
  colAgendamentos,
  colReservas,
  refAgendamento,
  refReserva,
  chaveReserva,
  blocosOcupados,
  paraLista,
  PASSO_MIN,
} from "./base.js";
import { expedienteDoDia, intervaloDe } from "./barbearias.js";
import { bloqueado } from "./bloqueios.js";
import { horaParaMinutos, diaDaSemana, digitos } from "../lib/formato.js";
import { jaPassou, agoraNaBarbearia } from "../lib/fuso.js";
import { exigirContaAtiva } from "./situacao.js";
import { notificar } from "./notificacoes.js";
import { calcularHorariosLivres } from "../lib/horarios.js";

export const STATUS = ["agendado", "confirmado", "realizado", "cancelado", "faltou"];

/* ------------------------------------------------------------------ */
/* Leitura                                                             */
/* ------------------------------------------------------------------ */

// Todas as consultas usam um único campo em filtro ou ordenação. É
// deliberado: assim o Firestore resolve tudo com os índices automáticos
// de campo único, e ninguém precisa rodar a CLI para publicar índices
// compostos antes do sistema funcionar. A ordenação fina fica no JS,
// sobre listas do tamanho de um dia de barbearia.
export async function listarAgendamentosDoDia(bid, dia) {
  const snap = await getDocs(query(colAgendamentos(bid), where("dia", "==", dia)));
  return paraLista(snap).sort((a, b) => a.inicioMin - b.inicioMin);
}

export async function listarAgendamentosDoPeriodo(bid, diaInicial, diaFinal) {
  const snap = await getDocs(
    query(
      colAgendamentos(bid),
      where("dia", ">=", diaInicial),
      where("dia", "<=", diaFinal),
      orderBy("dia"),
    ),
  );
  return paraLista(snap);
}

/**
 * Reservas do dia — é o que a página pública consulta para montar os
 * horários livres. De propósito não contém nome nem telefone de
 * ninguém, então pode ser lida sem login sem expor cliente algum.
 */
export async function listarReservasDoDia(bid, dia) {
  const snap = await getDocs(query(colReservas(bid), where("dia", "==", dia)));
  return paraLista(snap);
}

export async function listarAgendamentosDoCliente(bid, clienteId) {
  const snap = await getDocs(
    query(colAgendamentos(bid), where("clienteId", "==", clienteId)),
  );
  return paraLista(snap).sort((a, b) => String(b.dia).localeCompare(String(a.dia)));
}

/* ------------------------------------------------------------------ */
/* Horários livres                                                     */
/* ------------------------------------------------------------------ */

/**
 * Calcula os horários em que um barbeiro pode iniciar um serviço.
 * Função pura: recebe tudo pronto e não toca no Firestore, o que a torna
 * a mesma no painel e na página pública — não há como as duas telas
 * discordarem sobre o que está livre.
 */
export function horariosDisponiveis({
  barbearia,
  dia,
  barbeiroId,
  barbeiro = null,
  duracaoMin,
  reservas,
  bloqueios,
  incluirPassado = false,
}) {
  const expediente = expedienteDoDia(barbearia, diaDaSemana(dia));
  if (!expediente || !duracaoMin) return [];

  const abre = horaParaMinutos(expediente.abre);
  const fecha = horaParaMinutos(expediente.fecha);
  const timezone = barbearia.timezone ?? "America/Sao_Paulo";

  const intervalos = reservas
    .filter((r) => r.barbeiroId === barbeiroId && (!r.dia || r.dia === dia))
    .map((r) => Number(String(r.id).split("__").at(-1)))
    .filter((m) => Number.isFinite(m) && m >= 0 && m < 1440)
    .map((inicio) => ({ inicio, fim: inicio + PASSO_MIN }));

  // O almoço é um período ocupado como outro qualquer.
  const almoco = intervaloDe(expediente, barbeiro);
  if (almoco) {
    intervalos.push({
      inicio: horaParaMinutos(almoco.inicio),
      fim: horaParaMinutos(almoco.fim),
    });
  }

  return calcularHorariosLivres({ abre, fecha, duracao: duracaoMin, intervalos, passo: PASSO_MIN })
    .filter((inicio) => (incluirPassado || !jaPassou(dia, inicio, timezone)) &&
      !bloqueado(bloqueios, barbeiroId, inicio, inicio + duracaoMin));
}

/* ------------------------------------------------------------------ */
/* Gravação                                                            */
/* ------------------------------------------------------------------ */

/**
 * Onde cada serviço começa quando vários são feitos em sequência. Cada um
 * começa num múltiplo do passo, para dois nunca disputarem o mesmo bloco.
 */
export function encaixarServicos(inicioMin, servicos) {
  let proximo = inicioMin;
  return servicos.map((servico) => {
    const inicio = proximo;
    proximo = Math.ceil((inicio + servico.duracaoMin) / PASSO_MIN) * PASSO_MIN;
    return { servico, inicio };
  });
}

/** Minutos que o conjunto ocupa na agenda, do primeiro início ao último fim. */
export function duracaoTotal(servicos) {
  const partes = encaixarServicos(0, servicos);
  const ultima = partes.at(-1);
  return ultima ? ultima.inicio + ultima.servico.duracaoMin : 0;
}

/**
 * Cria o agendamento e reserva os blocos numa única transação.
 * Lança OCUPADO quando alguém pegou o horário no meio do caminho.
 */
export async function criarAgendamento(bid, { servico, ...dados }) {
  const [id] = await criarAgendamentos(bid, { ...dados, servicos: [servico] });
  return id;
}

/**
 * Um atendimento com um ou mais serviços seguidos. Cada serviço vira um
 * registro (as regras do banco conferem preço e duração de um serviço por
 * vez), mas todos entram na MESMA transação: ou grava tudo, ou nada.
 */
export async function criarAgendamentos(bid, dados) {
  const {
    dia,
    inicioMin,
    barbeiro,
    servicos,
    clienteId,
    clienteNome,
    clienteTelefone,
    clienteEmail = null,
    observacoes = null,
    origem = "painel",
    status = origem === "publico" ? "agendado" : "confirmado",
  } = dados;

  exigirContaAtiva();

  if (!dia || inicioMin == null || !barbeiro || !servicos?.length || !clienteId) {
    throw new Error("Dados incompletos para o agendamento.");
  }

  const partes = encaixarServicos(inicioMin, servicos).map(({ servico, inicio }, i) => {
    const blocos = blocosOcupados(inicio, servico.duracaoMin);
    return {
      blocos,
      refs: blocos.map((m) => refReserva(bid, chaveReserva(barbeiro.id, dia, m))),
      registro: {
        dia,
        inicioMin: inicio,
        fimMin: inicio + servico.duracaoMin,
        duracaoMin: servico.duracaoMin,
        barbeiroId: barbeiro.id,
        barbeiroNome: barbeiro.nome,
        barbeiroCor: barbeiro.cor ?? "#eca202",
        clienteId,
        clienteNome: String(clienteNome).trim(),
        clienteTelefone: digitos(clienteTelefone),
        // O e-mail vai no próprio agendamento, e não só na ficha: é para este
        // endereço que saem a confirmação e o lembrete DESTE horário, mesmo
        // que a ficha tenha outro (a ficha não pode ser reescrita de fora).
        clienteEmail: String(clienteEmail ?? "").trim().toLowerCase() || null,
        servicoId: servico.id,
        servicoNome: servico.nome,
        precoCentavos: servico.precoCentavos ?? 0,
        comissaoPercentual: barbeiro.comissao ?? 0,
        status,
        origem,
        // as regras só deixam este visitante ler e cancelar o que marcou
        ...(origem === "publico" ? { criadoPorUid: auth.currentUser?.uid ?? null } : {}),
        observacoes: (i === 0 && observacoes) || null,
        // do segundo serviço em diante é a mesma visita do cliente
        ...(i > 0 ? { continuacao: true } : {}),
        criadoEm: serverTimestamp(),
      },
    };
  });

  const ids = await runTransaction(db, async (tx) => {
    // Todas as leituras antes de qualquer escrita: exigência do Firestore.
    for (const ref of partes.flatMap((p) => p.refs)) {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        const erro = new Error("Esse horário acabou de ser reservado por outra pessoa.");
        erro.code = "OCUPADO";
        throw erro;
      }
    }

    return partes.map(({ blocos, refs, registro }) => {
      const agRef = doc(colAgendamentos(bid));
      tx.set(agRef, { ...registro, blocos });
      for (const ref of refs) {
        tx.set(ref, { agendamentoId: agRef.id, barbeiroId: barbeiro.id, dia });
      }
      return agRef.id;
    });
  });

  await notificar(bid, `criado_${ids[0]}`, "agendamento_criado",
    resumo({ id: ids[0], ...partes[0].registro }, ids));
  return ids;
}

/** O que o aviso guarda do atendimento. */
function resumo(a, ids = [a.id]) {
  return {
    agendamentoId: a.id,
    agendamentoIds: ids,
    clienteId: a.clienteId,
    clienteNome: a.clienteNome,
    barbeiroId: a.barbeiroId,
    dia: a.dia,
    inicioMin: a.inicioMin,
  };
}

const ativo = (a) => ["agendado", "confirmado"].includes(a.status);

/**
 * Muda o status. Cancelar ou marcar falta devolve os blocos para a
 * agenda — senão o horário ficaria preso a um atendimento que não vai
 * acontecer.
 */
export async function atualizarStatus(bid, agendamento, novoStatus) {
  exigirContaAtiva();
  if (!STATUS.includes(novoStatus)) throw new Error("Status inválido.");

  await updateDoc(refAgendamento(bid, agendamento.id), { status: novoStatus });

  const liberou = novoStatus === "cancelado" || novoStatus === "faltou";
  const estavaLiberado =
    agendamento.status === "cancelado" || agendamento.status === "faltou";

  if (liberou && !estavaLiberado) {
    await liberarBlocos(bid, agendamento);
  } else if (!liberou && estavaLiberado) {
    await reservarBlocos(bid, agendamento);
  }

  if (novoStatus === "cancelado" && !estavaLiberado) {
    await notificar(bid, `cancelado_${agendamento.id}`, "agendamento_cancelado", resumo(agendamento));
  }
}

export async function excluirAgendamento(bid, agendamento) {
  exigirContaAtiva();
  await liberarBlocos(bid, agendamento);
  await deleteDoc(refAgendamento(bid, agendamento.id));
  // excluir um horário que ainda ia acontecer é um cancelamento para quem marcou
  if (ativo(agendamento) && !jaPassou(agendamento.dia, agendamento.inicioMin, "America/Sao_Paulo")) {
    await notificar(bid, `cancelado_${agendamento.id}`, "agendamento_cancelado", resumo(agendamento));
  }
}

/** Os registros da mesma visita (vários serviços marcados juntos). */
export async function servicosDaVisita(bid, a) {
  const marca = (x) => String(x.criadoEm?.toMillis?.() ?? JSON.stringify(x.criadoEm ?? x.id));
  return (await listarAgendamentosDoDia(bid, a.dia)).filter((x) =>
    ativo(x) && x.clienteId === a.clienteId && x.barbeiroId === a.barbeiroId && marca(x) === marca(a));
}

/**
 * Muda data, horário ou profissional. Numa transação só: ou o horário
 * novo fica reservado e o antigo liberado, ou nada muda.
 */
export async function remarcarAgendamento(bid, itens, { dia, inicioMin, barbeiro }) {
  exigirContaAtiva();
  let proximo = inicioMin;
  const novos = itens.map((a) => {
    const inicio = proximo;
    proximo = Math.ceil((inicio + a.duracaoMin) / PASSO_MIN) * PASSO_MIN;
    return { a, inicio, blocos: blocosOcupados(inicio, a.duracaoMin) };
  });
  const chaves = (barbeiroId, d, blocos) => blocos.map((m) => chaveReserva(barbeiroId, d, m));
  // chave do bloco → qual atendimento é dono dele hoje
  const antigas = new Map(itens.flatMap((a) => chaves(a.barbeiroId, a.dia, blocosDe(a)).map((c) => [c, a.id])));
  const desejadas = new Set(novos.flatMap((n) => chaves(barbeiro.id, dia, n.blocos)));

  await runTransaction(db, async (tx) => {
    for (const chave of desejadas) {
      if (antigas.has(chave)) continue;
      if ((await tx.get(refReserva(bid, chave))).exists()) {
        const erro = new Error("Esse horário acabou de ser reservado por outra pessoa.");
        erro.code = "OCUPADO";
        throw erro;
      }
    }
    for (const chave of antigas) if (!desejadas.has(chave)) tx.delete(refReserva(bid, chave));
    for (const { a, inicio, blocos } of novos) {
      tx.update(refAgendamento(bid, a.id), {
        dia,
        inicioMin: inicio,
        fimMin: inicio + a.duracaoMin,
        blocos,
        barbeiroId: barbeiro.id,
        barbeiroNome: barbeiro.nome,
        barbeiroCor: barbeiro.cor ?? "#eca202",
        comissaoPercentual: barbeiro.comissao ?? 0,
      });
      for (const chave of chaves(barbeiro.id, dia, blocos)) {
        // regrava também o bloco que passou de um serviço para outro da mesma visita
        if (antigas.get(chave) !== a.id) tx.set(refReserva(bid, chave), { agendamentoId: a.id, barbeiroId: barbeiro.id, dia });
      }
    }
  });

  const primeiro = itens[0];
  await notificar(bid, `remarcado_${primeiro.id}_${Date.now()}`, "agendamento_remarcado", {
    ...resumo({ ...primeiro, dia, inicioMin, barbeiroId: barbeiro.id }, itens.map((a) => a.id)),
    barbeiroAnteriorId: primeiro.barbeiroId,
  });
}

function blocosDe(agendamento) {
  return (
    agendamento.blocos ?? blocosOcupados(agendamento.inicioMin, agendamento.duracaoMin)
  );
}

async function liberarBlocos(bid, agendamento) {
  const refs = blocosDe(agendamento).map((m) =>
    refReserva(bid, chaveReserva(agendamento.barbeiroId, agendamento.dia, m)));
  await runTransaction(db, async (tx) => {
    const atuais = await Promise.all(refs.map((ref) => tx.get(ref)));
    atuais.forEach((snap, i) => {
      if (snap.exists() && snap.data().agendamentoId === agendamento.id) tx.delete(refs[i]);
    });
  });
}

async function reservarBlocos(bid, agendamento) {
  const refs = blocosDe(agendamento).map((m) =>
    refReserva(bid, chaveReserva(agendamento.barbeiroId, agendamento.dia, m)),
  );

  await runTransaction(db, async (tx) => {
    for (const ref of refs) {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        const erro = new Error("O horário já foi ocupado por outro atendimento.");
        erro.code = "OCUPADO";
        throw erro;
      }
    }
    for (const ref of refs) {
      tx.set(ref, {
        agendamentoId: agendamento.id,
        barbeiroId: agendamento.barbeiroId,
        dia: agendamento.dia,
      });
    }
  });
}

/* ------------------------------------------------------------------ */
/* Cancelamento pelo próprio cliente                                   */
/* ------------------------------------------------------------------ */

/** Antecedência mínima para o cliente cancelar sozinho. */
export const HORAS_MINIMAS_CANCELAMENTO = 2;

/**
 * Se o cliente ainda está dentro do prazo para cancelar.
 *
 * A conta usa o relógio do ESTABELECIMENTO, não o do aparelho de quem
 * está cancelando: um cliente viajando teria a janela deslocada e
 * cancelaria em cima da hora achando que estava dentro do prazo.
 */
export function podeCancelar(agendamento, timezone) {
  if (!["agendado", "confirmado"].includes(agendamento.status)) {
    return { pode: false, motivo: "Este agendamento não está mais ativo." };
  }

  const agora = agoraNaBarbearia(timezone);
  const minutosAte =
    diasEntre(agora.dia, agendamento.dia) * 1440 + agendamento.inicioMin - agora.minutos;

  if (minutosAte < 0) {
    return { pode: false, motivo: "Este horário já passou." };
  }
  if (minutosAte < HORAS_MINIMAS_CANCELAMENTO * 60) {
    return {
      pode: false,
      motivo:
        `Faltam menos de ${HORAS_MINIMAS_CANCELAMENTO} horas para o seu horário. ` +
        "Entre em contato direto com o estabelecimento.",
    };
  }
  return { pode: true, minutosAte };
}

function diasEntre(de, ate) {
  const [a1, m1, d1] = String(de).split("-").map(Number);
  const [a2, m2, d2] = String(ate).split("-").map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000);
}

/**
 * Agendamentos futuros de um telefone — o cliente acha o dele para
 * cancelar. Devolve só os ativos, e nada além do necessário para ele se
 * reconhecer: dia, hora, serviço e profissional.
 */
export async function agendamentosDoTelefone(bid, telefone, aPartirDe) {
  const snap = await getDocs(
    query(colAgendamentos(bid), where("clienteId", "==", digitos(telefone))),
  );
  return paraLista(snap)
    .filter((a) => a.dia >= aPartirDe && ["agendado", "confirmado"].includes(a.status))
    .sort((a, b) => String(a.dia).localeCompare(String(b.dia)) || a.inicioMin - b.inicioMin);
}

/**
 * Cancelamento feito pelo cliente na página pública.
 *
 * Não passa por `atualizarStatus` de propósito: aquele caminho exige
 * sessão de painel e é bloqueado para conta suspensa. Aqui quem age é um
 * visitante anônimo, e a operação é estreita — muda o status, devolve os
 * blocos para a agenda, e só se a regra de antecedência permitir.
 */
export async function cancelarPeloCliente(bid, agendamento, timezone) {
  const veredito = podeCancelar(agendamento, timezone);
  if (!veredito.pode) throw new Error(veredito.motivo);

  // Cancela primeiro, libera depois — nessa ordem. A regra que autoriza
  // apagar a reserva exige que o agendamento já esteja cancelado; ao
  // contrário, o cliente ficaria com o horário preso.
  await updateDoc(refAgendamento(bid, agendamento.id), {
    status: "cancelado",
    canceladoPeloCliente: true,
  });
  await liberarBlocos(bid, agendamento);
  await notificar(bid, `cancelado_${agendamento.id}`, "agendamento_cancelado", resumo(agendamento));
}

/** Lê um agendamento pelo id — o cliente usa para conferir o próprio. */
export async function obterAgendamento(bid, id) {
  const snap = await getDoc(refAgendamento(bid, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** Verifica se um horário específico ainda está livre (checagem otimista). */
export async function horarioLivre(bid, barbeiroId, dia, inicioMin, duracaoMin) {
  const blocos = blocosOcupados(inicioMin, duracaoMin);
  const snaps = await Promise.all(
    blocos.map((m) => getDoc(refReserva(bid, chaveReserva(barbeiroId, dia, m)))),
  );
  return snaps.every((s) => !s.exists());
}

/** Atendimento feito mas ainda não pago (fiado) não entra no faturamento. */
export async function marcarPagamento(bid, id, pendente) {
  exigirContaAtiva();
  await updateDoc(refAgendamento(bid, id), { pagamentoPendente: Boolean(pendente) });
}
