// Pequena acomodação, em mola curta, ao chegar ao começo ou ao fim da página.
// Vale para mouse, touchpad e toque. Move só o conteúdo, nunca o <body>:
// transformar o body arrastaria junto a barra de navegação fixa do celular.
const movimentoReduzido = window.matchMedia("(prefers-reduced-motion: reduce)");

let limiteAtual = "";
let ultimoToque = 0;
let inicioY = null;
let posicaoAnterior = window.scrollY;

function medir() {
  const pagina = document.scrollingElement;
  const maximo = pagina ? pagina.scrollHeight - window.innerHeight : 0;
  return { topo: pagina?.scrollTop ?? 0, maximo };
}

/** "fim", "inicio" ou "" conforme a página esteja numa das pontas. */
function ponta(direcao) {
  const { topo, maximo } = medir();
  if (maximo < 80) return "";
  if (direcao > 0 && topo >= maximo - 2) return "fim";
  if (direcao < 0 && topo <= 1) return "inicio";
  return "";
}

function acomodar(limite, amplitude) {
  if (!limite || limite === limiteAtual || movimentoReduzido.matches) return;
  if (document.querySelector(".modal")) return; // com janela aberta, o fundo fica quieto
  limiteAtual = limite;
  const alvo = document.querySelector(".app-conteudo, .pagina-publica, body > main");
  const y = limite === "fim" ? -amplitude : amplitude;
  alvo?.animate(
    [
      { transform: "translateY(0)", easing: "ease-out" },
      { transform: `translateY(${y}px)`, offset: 0.35, easing: "ease-in-out" },
      { transform: `translateY(${-y * 0.2}px)`, offset: 0.72, easing: "ease-in-out" },
      { transform: "translateY(0)" },
    ],
    { duration: 460 },
  );
}

window.addEventListener("wheel", (e) => {
  if (e.deltaY) acomodar(ponta(Math.sign(e.deltaY)), 3);
}, { passive: true });

window.addEventListener("touchstart", (e) => {
  inicioY = e.touches[0].clientY;
  ultimoToque = Date.now();
}, { passive: true });

// Arrastar além da ponta: a página já não rola, mas o gesto continua.
window.addEventListener("touchend", (e) => {
  if (inicioY === null) return;
  const arrasto = inicioY - e.changedTouches[0].clientY;
  inicioY = null;
  ultimoToque = Date.now();
  if (Math.abs(arrasto) > 24) acomodar(ponta(Math.sign(arrasto)), 7);
}, { passive: true });

window.addEventListener("scroll", () => {
  const { topo, maximo } = medir();
  const direcao = Math.sign(topo - posicaoAnterior);
  posicaoAnterior = topo;
  // Saiu das pontas: a próxima chegada anima de novo.
  if (topo > 24 && topo < maximo - 24) limiteAtual = "";
  // No celular a página costuma chegar à ponta já sem o dedo, no embalo.
  else if (Date.now() - ultimoToque < 1800) acomodar(ponta(direcao), 7);
}, { passive: true });
