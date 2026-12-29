/**
 * Clientes da barbearia.
 *
 * O id do documento é o telefone só com dígitos. É a chave natural do
 * cliente numa barbearia e evita cadastro duplicado sem precisar de
 * consulta prévia — quem agenda pelo link público duas vezes cai no
 * mesmo documento.
 */

import { notificar } from "./notificacoes.js";
import {
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  db,
  serverTimestamp,
} from "../config/firebase.js";
import { colClientes, refCliente, colAgendamentos, refAgendamento, paraLista, paraObjeto } from "./base.js";
import { digitos } from "../lib/formato.js";
import { exigirContaAtiva } from "./situacao.js";

export async function listarClientes(bid) {
  const snap = await getDocs(query(colClientes(bid), orderBy("nome"), limit(500)));
  return paraLista(snap);
}

export async function obterCliente(bid, id) {
  return paraObjeto(await getDoc(refCliente(bid, id)));
}

/**
 * Cria ou atualiza pelo telefone. Devolve o id (o próprio telefone).
 * `merge` preserva o histórico acumulado (visitas, total gasto).
 */
export async function salvarCliente(bid, dados) {
  exigirContaAtiva();

  const telefone = digitos(dados.telefone);
  const nome = String(dados.nome ?? "").trim();

  if (nome.length < 2) throw new Error("Informe o nome do cliente.");
  if (telefone.length < 10) throw new Error("Informe um telefone com DDD.");

  const existente = await getDoc(refCliente(bid, telefone));

  await setDoc(
    refCliente(bid, telefone),
    {
      nome,
      telefone,
      email: dados.email || null,
      nascimento: dados.nascimento || null,
      observacoes: dados.observacoes || null,
      ...(existente.exists()
        ? {}
        : {
            totalVisitas: 0,
            totalGastoCentavos: 0,
            ultimaVisitaDia: null,
            criadoEm: serverTimestamp(),
          }),
    },
    { merge: true },
  );

  if (!existente.exists()) {
    await notificar(bid, `cliente_${telefone}`, "cliente_cadastrado", { clienteId: telefone, clienteNome: nome });
  }
  return telefone;
}

/**
 * Versão usada pelo link público: só grava o nome se o cliente for novo,
 * para que alguém de fora não consiga sobrescrever a ficha de outra
 * pessoa apenas sabendo o telefone.
 */
export async function registrarClientePublico(bid, nome, telefoneBruto, emailBruto = null) {
  const telefone = digitos(telefoneBruto);
  const email = String(emailBruto ?? "").trim().toLowerCase() || null;
  try {
    await setDoc(
      refCliente(bid, telefone),
      {
        nome: String(nome).trim(),
        telefone,
        email,
        totalVisitas: 0,
        totalGastoCentavos: 0,
        ultimaVisitaDia: null,
        criadoEm: serverTimestamp(),
      },
      // sem merge: se já existe, a regra recusa e o catch abaixo segue em frente
    );
    await notificar(bid, `cliente_${telefone}`, "cliente_cadastrado",
      { clienteId: telefone, clienteNome: String(nome).trim() });
  } catch (erro) {
    if (erro?.code !== "permission-denied") throw erro;

    // A ficha já existia. O e-mail só pode ser completado se ela ainda
    // não tiver nenhum — a regra do Firestore recusa trocar um e-mail já
    // gravado, para ninguém desviar para si os avisos de outra pessoa.
    if (email) {
      try {
        await updateDoc(refCliente(bid, telefone), { email });
      } catch (erro2) {
        if (erro2?.code !== "permission-denied") throw erro2;
      }
    }
  }
  return telefone;
}

/** Chamado quando um atendimento é marcado como realizado. */
export async function registrarVisita(bid, clienteId, { dia, precoCentavos, continuacao = false }) {
  const atual = await getDoc(refCliente(bid, clienteId));
  if (!atual.exists()) return;

  const dados = atual.data();
  await updateDoc(refCliente(bid, clienteId), {
    totalVisitas: (dados.totalVisitas ?? 0) + (continuacao ? 0 : 1),
    totalGastoCentavos: (dados.totalGastoCentavos ?? 0) + (precoCentavos ?? 0),
    ultimaVisitaDia:
      !dados.ultimaVisitaDia || dia > dados.ultimaVisitaDia ? dia : dados.ultimaVisitaDia,
  });
}

/** Clientes que já vieram mas sumiram — a lista para puxar retorno. */
export async function clientesSemRetorno(bid, diaLimite) {
  // O piso "2000-01-01" não é decorativo: no Firestore null ordena antes
  // de qualquer string, então sem ele a consulta traria também quem nunca
  // veio — exatamente o oposto de "não retorna há X dias".
  const snap = await getDocs(
    query(
      colClientes(bid),
      where("ultimaVisitaDia", ">=", "2000-01-01"),
      where("ultimaVisitaDia", "<", diaLimite),
      orderBy("ultimaVisitaDia"),
      limit(100),
    ),
  );
  return paraLista(snap);
}

export async function excluirCliente(bid, id) {
  await deleteDoc(refCliente(bid, id));
}

/** Busca local por nome ou telefone — a lista já vem inteira do Firestore. */
export function filtrarClientes(clientes, termo) {
  const t = String(termo ?? "").trim().toLowerCase();
  if (!t) return clientes;
  const soDigitos = digitos(t);
  return clientes.filter(
    (c) =>
      c.nome?.toLowerCase().includes(t) ||
      (soDigitos && String(c.telefone ?? "").includes(soDigitos)),
  );
}

/**
 * Edita uma ficha existente e leva a mudança para os agendamentos dela.
 *
 * O telefone é o identificador do cliente. Trocá-lo significa mover a
 * ficha (com histórico e totais) para o novo número e religar os
 * atendimentos, tudo numa única transação: ou muda tudo, ou nada.
 */
export async function atualizarCliente(bid, idAtual, dados) {
  exigirContaAtiva();

  const telefone = digitos(dados.telefone);
  const nome = String(dados.nome ?? "").trim();
  const email = String(dados.email ?? "").trim().toLowerCase() || null;
  if (nome.length < 2) throw new Error("Informe o nome do cliente.");
  if (telefone.length < 10) throw new Error("Informe um telefone com DDD.");

  const agendamentos = paraLista(
    await getDocs(query(colAgendamentos(bid), where("clienteId", "==", idAtual))),
  );
  const mudouTelefone = telefone !== idAtual;

  await runTransaction(db, async (tx) => {
    const atual = await tx.get(refCliente(bid, idAtual));
    if (!atual.exists()) throw new Error("Esta ficha não existe mais.");
    if (mudouTelefone && (await tx.get(refCliente(bid, telefone))).exists()) {
      throw new Error("Já existe um cliente com esse telefone.");
    }

    tx.set(refCliente(bid, telefone), {
      ...atual.data(),
      nome,
      telefone,
      email,
      nascimento: dados.nascimento || null,
      observacoes: dados.observacoes || null,
    });
    if (mudouTelefone) tx.delete(refCliente(bid, idAtual));

    for (const a of agendamentos) {
      const ativo = ["agendado", "confirmado"].includes(a.status);
      tx.update(refAgendamento(bid, a.id), {
        clienteId: telefone,
        clienteNome: nome,
        clienteTelefone: telefone,
        // lembretes dos horários que ainda vão acontecer
        ...(ativo ? { clienteEmail: email } : {}),
      });
    }
  });

  return telefone;
}
