/** Botão de olho dentro do campo de senha. */
import { el } from "./dom.js";

const svg = (riscos) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${riscos}</svg>`;

const ABERTO = svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>');
const FECHADO = svg('<path d="M3 10c2 3.3 5.200 5 9 5s7-1.700 9-5"/><path d="M5 13l-2 2.500M9 14.800 8.200 18M15 14.800l.8 3.200M19 13l2 2.500"/>');

export function comOlho(input) {
  const botao = el("button", { class: "olho", type: "button" });

  const mostrar = (visivel) => {
    input.type = visivel ? "text" : "password";
    botao.innerHTML = visivel ? FECHADO : ABERTO;
    botao.setAttribute("aria-label", visivel ? "Ocultar senha" : "Mostrar senha");
    botao.setAttribute("aria-pressed", String(visivel));
  };

  input.setAttribute("autocapitalize", "off");
  input.setAttribute("spellcheck", "false");
  mostrar(false);

  // não tira o foco do campo: no celular o teclado continua aberto
  botao.addEventListener("pointerdown", (e) => e.preventDefault());
  botao.addEventListener("click", () => mostrar(input.type === "password"));
  // volta a esconder ao enviar
  queueMicrotask(() => input.form?.addEventListener("submit", () => mostrar(false)));

  return el("div", { class: "campo-senha" }, [input, botao]);
}
