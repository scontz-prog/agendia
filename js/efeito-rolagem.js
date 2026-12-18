// Mantém o elástico nativo nos aparelhos táteis e simula uma pequena
// acomodação ao chegar ao fim em desktops que não oferecem esse efeito.
const movimentoReduzido = window.matchMedia("(prefers-reduced-motion: reduce)");
const dispositivoApontador = window.matchMedia("(hover: hover) and (pointer: fine)");

if (!movimentoReduzido.matches && dispositivoApontador.matches) {
  let noFim = false;
  let timer;

  const verificarFim = () => {
    const pagina = document.scrollingElement;
    if (!pagina) return;

    const distancia = pagina.scrollHeight - (pagina.scrollTop + window.innerHeight);
    const chegouAoFim = pagina.scrollHeight > window.innerHeight + 80 && distancia <= 2;

    if (chegouAoFim && !noFim) {
      noFim = true;
      document.body.classList.remove("rolagem-elastica");
      void document.body.offsetWidth;
      document.body.classList.add("rolagem-elastica");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => document.body.classList.remove("rolagem-elastica"), 320);
    } else if (!chegouAoFim && distancia > 24) {
      noFim = false;
    }
  };

  window.addEventListener("scroll", verificarFim, { passive: true });
}

