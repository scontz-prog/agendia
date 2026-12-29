/** O sino do painel: contador de não lidas e a lista de avisos. */
import { el, render } from "./dom.js";
import { falha } from "./ui.js";
import { dataLonga, minutosParaHora } from "./formato.js";
import { MENSAGENS, observarNotificacoes, lida, marcarLida, reenviar } from "../dados/notificacoes.js";

const ENVIO = {
  pendente: "E-mail na fila de envio…",
  erro: "Falha no e-mail — vai tentar de novo",
  falhou: "Falha no envio do e-mail",
  enviado: "E-mail enviado ✓",
  "sem-email": "Ninguém com e-mail cadastrado",
};

const quando = (v) => {
  const d = v?.toDate?.() ?? (v ? new Date(v) : new Date());
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

export function montarSino(barbearia, alvo) {
  const bid = barbearia.id;
  let lista = [];
  let problema = false;

  const contador = el("span", { class: "sino-contador oculto" });
  const botao = el("button", {
    class: "sino", type: "button", "aria-expanded": "false", "aria-label": "Notificações",
    onclick: () => abrir(painel.classList.contains("oculto")),
  }, [el("span", { "aria-hidden": "true" }, "🔔"), contador]);
  const painel = el("div", { class: "sino-painel oculto", role: "dialog", "aria-label": "Notificações" });

  alvo.append(botao);
  document.body.append(painel);

  function abrir(sim) {
    painel.classList.toggle("oculto", !sim);
    botao.setAttribute("aria-expanded", String(sim));
  }
  document.addEventListener("click", (e) => {
    // item redesenhado some do documento antes de o clique chegar aqui
    if (e.target.isConnected && !painel.contains(e.target) && !botao.contains(e.target)) abrir(false);
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && abrir(false));

  const tentar = (promessa) => promessa.catch((erro) => {
    console.error(erro);
    falha("Não foi possível atualizar a notificação.");
  });

  function desenhar() {
    const novas = lista.filter((n) => !lida(n)).length;
    contador.textContent = novas > 9 ? "9+" : String(novas);
    contador.classList.toggle("oculto", !novas);
    botao.setAttribute("aria-label", novas ? `Notificações: ${novas} não lidas` : "Notificações");

    render(painel,
      el("div", { class: "sino-topo" }, [
        el("strong", {}, "Notificações"),
        novas ? el("button", {
          class: "btn btn-fantasma btn-mini", type: "button",
          onclick: () => lista.forEach((n) => tentar(marcarLida(bid, n))),
        }, "Marcar todas como lidas") : null,
      ]),
      problema ? el("p", { class: "sino-vazio" }, "Não foi possível carregar as notificações.") : null,
      !problema && !lista.length ? el("p", { class: "sino-vazio" }, "Nenhuma notificação por enquanto.") : null,
      el("ul", { class: "sino-lista" }, lista.map(item)),
    );
  }

  function item(n) {
    const detalhe = [
      n.clienteNome ?? n.barbeiroNome,
      n.dia ? `${dataLonga(n.dia)} às ${minutosParaHora(n.inicioMin)}` : null,
    ].filter(Boolean).join(" — ");
    const falhouEnvio = ["erro", "falhou"].includes(n.emailStatus);

    return el("li", { class: lida(n) ? "" : "nao-lida" }, [
      el("button", { class: "sino-item", type: "button", onclick: () => tentar(marcarLida(bid, n)) }, [
        el("span", { class: "sino-titulo" }, MENSAGENS[n.tipo] ?? "Aviso"),
        detalhe ? el("span", { class: "pequeno suave" }, detalhe) : null,
        el("span", { class: "fraco pequeno" }, `${quando(n.criadoEm)} · ${lida(n) ? "lida" : "não lida"}`),
        ENVIO[n.emailStatus]
          ? el("span", { class: `pequeno ${falhouEnvio ? "sino-erro" : "fraco"}` }, ENVIO[n.emailStatus])
          : null,
        falhouEnvio && n.erro ? el("span", { class: "pequeno sino-erro" }, n.erro) : null,
      ]),
      falhouEnvio || n.emailStatus === "sem-email"
        ? el("button", { class: "btn btn-secundario btn-mini", type: "button", onclick: () => tentar(reenviar(bid, n.id)) }, "Tentar de novo")
        : null,
    ]);
  }

  desenhar();
  observarNotificacoes(bid, (novas) => { lista = novas; problema = false; desenhar(); },
    (erro) => { console.error(erro); problema = true; desenhar(); });
}
