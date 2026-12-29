/**
 * Prazo da sessão de quem está logado.
 *
 * Dois relógios:
 *   - inatividade: tempo sem tocar no sistema (controlado no navegador);
 *   - limite: tempo desde que a senha foi digitada. Este também é cobrado
 *     pelo servidor, em firestore.rules — mudou aqui, mude lá.
 *
 * A página pública de agendamento não usa este arquivo.
 */
import { auth, signOut } from "../config/firebase.js";
import { sair } from "./sessao.js";
import { el } from "../lib/dom.js";

const MINUTO = 60 * 1000;
const HORA = 60 * MINUTO;

export const PRAZOS = {
  equipe: { inativo: 8 * HORA, limite: 7 * 24 * HORA },
  admin: { inativo: 30 * MINUTO, limite: 12 * HORA },
};

const AVISO_ANTES = 2 * MINUTO;
const CHAVE_MOTIVO = "agendia:motivo-saida";

/* ---------------- registro compartilhado entre as abas ------------- */
const memoria = new Map();
const chave = (uid) => `agendia:sessao:${uid}`;

function lerRegistro(uid) {
  try {
    return JSON.parse(localStorage.getItem(chave(uid))) ?? memoria.get(uid) ?? null;
  } catch {
    return memoria.get(uid) ?? null;
  }
}

function gravarRegistro(uid, registro) {
  memoria.set(uid, registro);
  try {
    localStorage.setItem(chave(uid), JSON.stringify(registro));
  } catch {
    /* armazenamento bloqueado: vale a memória desta aba */
  }
}

function apagarRegistro(uid) {
  memoria.delete(uid);
  try {
    localStorage.removeItem(chave(uid));
  } catch {
    /* nada a apagar */
  }
}

/* ------------------------------------------------------------------ */

async function horaDoLogin(usuario) {
  try {
    return Date.parse((await usuario.getIdTokenResult()).authTime);
  } catch {
    // sem internet e com o token vencido
    return Date.parse(usuario.metadata?.lastSignInTime ?? "") || null;
  }
}

function situacao(uid, tipo) {
  const registro = lerRegistro(uid);
  if (!registro) return null;
  const prazo = PRAZOS[tipo];
  const agora = Date.now();
  const inativo = registro.ultima + prazo.inativo - agora;
  const limite = registro.login ? registro.login + prazo.limite - agora : Infinity;
  return limite <= inativo
    ? { restante: limite, motivo: "limite" }
    : { restante: inativo, motivo: "inatividade" };
}

/** Devolve o motivo se a sessão guardada no navegador já venceu. */
export async function conferirPrazo(usuario, tipo) {
  const login = await horaDoLogin(usuario);
  const registro = lerRegistro(usuario.uid);
  // login novo (ou primeira visita): o relógio de inatividade começa agora
  if (!registro || registro.login !== login) {
    gravarRegistro(usuario.uid, { login, ultima: Date.now() });
  }
  const s = situacao(usuario.uid, tipo);
  return s && s.restante <= 0 ? s.motivo : null;
}

/** Encerra a sessão e leva para a tela de login, sem deixar volta. */
export async function encerrar(destino, motivo = null) {
  const uid = auth.currentUser?.uid;
  document.documentElement.style.visibility = "hidden";
  try {
    if (motivo) sessionStorage.setItem(CHAVE_MOTIVO, motivo);
  } catch {
    /* só perde a explicação na tela de login */
  }
  try {
    await sair();
  } catch (erro) {
    document.documentElement.style.visibility = "";
    throw erro;
  }
  if (uid) apagarRegistro(uid);
  location.replace(destino);
}

/** Sai na hora, sem tela de login no meio (usado pelas próprias telas de login). */
export async function descartarSessao() {
  const uid = auth.currentUser?.uid;
  await signOut(auth);
  if (uid) apagarRegistro(uid);
}

/** Texto para a tela de login, quando a pessoa chegou lá porque o prazo venceu. */
export function textoDaSaida(motivo) {
  if (motivo === "inatividade") return "Sua sessão expirou por inatividade. Entre novamente.";
  if (motivo === "limite") return "Por segurança, sua sessão expirou. Entre novamente.";
  return null;
}

export function motivoDaSaida() {
  try {
    const motivo = sessionStorage.getItem(CHAVE_MOTIVO);
    sessionStorage.removeItem(CHAVE_MOTIVO);
    return motivo;
  } catch {
    return null;
  }
}

/* ---------------- vigia das telas protegidas ----------------------- */
let vigiando = false;

/** Liga o controle de prazo. Devolve false se a sessão já tinha vencido. */
export async function vigiarSessao(usuario, tipo, destino) {
  const vencida = await conferirPrazo(usuario, tipo);
  if (vencida) {
    await encerrar(destino, vencida);
    return false;
  }
  if (vigiando) return true;
  vigiando = true;

  const uid = usuario.uid;
  let aviso = null;
  let limiteAvisado = false;
  let saindo = false;

  const fecharAviso = () => {
    aviso?.fundo.remove();
    aviso = null;
  };

  const renovar = () => {
    const registro = lerRegistro(uid);
    if (registro) gravarRegistro(uid, { ...registro, ultima: Date.now() });
  };

  function conferir() {
    if (saindo || auth.currentUser?.uid !== uid) return;
    const s = situacao(uid, tipo);
    if (!s) return;

    if (s.restante <= 0) {
      saindo = true;
      fecharAviso();
      encerrar(destino, s.motivo).catch(() => (saindo = false));
      return;
    }

    // outra aba pode ter renovado a sessão
    if (s.restante > AVISO_ANTES || (s.motivo === "limite" && limiteAvisado)) {
      fecharAviso();
      return;
    }

    if (!aviso || aviso.motivo !== s.motivo) {
      fecharAviso();
      aviso = montarAviso(s.motivo, {
        continuar: () => {
          if (s.motivo === "limite") limiteAvisado = true;
          else renovar();
          fecharAviso();
        },
        sair: () => encerrar(destino),
      });
    }
    const seg = Math.ceil(s.restante / 1000);
    aviso.relogio.textContent = `${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, "0")}`;
  }

  let ultimaGravacao = 0;
  function atividade() {
    // com o aviso na tela, só o botão renova
    if (aviso || Date.now() - ultimaGravacao < 5000) return;
    const s = situacao(uid, tipo);
    // voltar depois do prazo não ressuscita a sessão
    if (s && s.restante <= AVISO_ANTES && s.motivo === "inatividade") return conferir();
    ultimaGravacao = Date.now();
    renovar();
  }

  for (const nome of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "touchmove"]) {
    addEventListener(nome, atividade, { capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", conferir);
  addEventListener("focus", conferir);
  setInterval(conferir, 1000);
  conferir();
  return true;
}

function montarAviso(motivo, acoes) {
  const relogio = el("strong", { class: "num" });
  const inativo = motivo === "inatividade";
  const principal = el(
    "button",
    { class: "btn btn-primario", type: "button", onclick: acoes.continuar },
    inativo ? "Continuar conectado" : "Entendi",
  );
  const fundo = el("div", { class: "sessao-aviso" }, [
    el("div", { class: "cartao cartao-corpo", role: "alertdialog", "aria-modal": "true", "aria-label": "Sua sessão vai expirar" }, [
      el("h2", {}, inativo ? "Você ainda está aí?" : "Sua sessão vai terminar"),
      el("p", { class: "suave" }, [
        inativo ? "Por segurança, o sistema vai sair em " : "Salve o que estiver fazendo. Você precisará entrar de novo em ",
        relogio,
        ".",
      ]),
      el("div", { class: "sessao-aviso-acoes" }, [
        el("button", { class: "btn btn-secundario", type: "button", onclick: acoes.sair }, "Sair agora"),
        principal,
      ]),
    ]),
  ]);
  document.body.append(fundo);
  principal.focus({ preventScroll: true });
  return { fundo, relogio, motivo };
}

// O botão "voltar" pode devolver a página pronta da memória do navegador:
// recarregar obriga a conferir o login de novo.
export function barrarVolta() {
  addEventListener("pageshow", (evento) => {
    if (!evento.persisted) return;
    document.documentElement.style.visibility = "hidden";
    location.reload();
  });
}
