/**
 * Central de notificações. Cada registro é o aviso do sino E o pedido de
 * e-mail: o script lê os que estão "pendente", envia e grava o resultado
 * aqui mesmo (apps-script/Codigo.gs).
 *
 * Gravar o aviso nunca pode derrubar a operação principal: se falhar, o
 * agendamento continua salvo.
 */
import {
  getDoc, setDoc, updateDoc, query, orderBy, limit, onSnapshot,
  collection, doc, db, auth, serverTimestamp,
} from "../config/firebase.js";
import { URL_AVISOS } from "../config/avisos.js";

const col = (bid) => collection(db, "barbearias", bid, "notificacoes");
const ref = (bid, id) => doc(db, "barbearias", bid, "notificacoes", id);

export const MENSAGENS = {
  barbeiro_cadastrado: "Novo barbeiro cadastrado com sucesso!",
  cliente_cadastrado: "Cliente cadastrado com sucesso!",
  agendamento_criado: "Um novo agendamento foi realizado com sucesso!",
  agendamento_cancelado: "Um agendamento foi cancelado.",
  agendamento_remarcado: "Um agendamento foi remarcado.",
};

const COM_EMAIL = ["agendamento_criado", "agendamento_cancelado", "agendamento_remarcado"];

export async function notificar(bid, id, tipo, dados = {}) {
  try {
    await setDoc(ref(bid, id), {
      tipo,
      ...dados,
      emailStatus: COM_EMAIL.includes(tipo) ? "pendente" : "nao-aplica",
      tentativas: 0,
      lidaPor: [],
      criadoEm: serverTimestamp(),
    });
    if (COM_EMAIL.includes(tipo)) acionarEnvio(bid);
  } catch (erro) {
    console.warn("Notificação não registrada:", erro);
  }
}

/** Pede o envio imediato. A resposta não importa: o resultado vem pelo banco. */
export function acionarEnvio(bid) {
  if (!URL_AVISOS) return;
  fetch(URL_AVISOS, { method: "POST", mode: "no-cors", keepalive: true, body: bid }).catch(() => {});
}

export function observarNotificacoes(bid, aoMudar, aoFalhar) {
  return onSnapshot(
    query(col(bid), orderBy("criadoEm", "desc"), limit(40)),
    (snap) => aoMudar(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    aoFalhar,
  );
}

export const lida = (n) => (n.lidaPor ?? []).includes(auth.currentUser?.uid);

export async function marcarLida(bid, n) {
  if (lida(n)) return;
  await updateDoc(ref(bid, n.id), { lidaPor: [...(n.lidaPor ?? []), auth.currentUser.uid] });
}

export async function reenviar(bid, id) {
  if (!(await getDoc(ref(bid, id))).exists()) return;
  await updateDoc(ref(bid, id), { emailStatus: "pendente", tentativas: 0 });
  acionarEnvio(bid);
}
