// Mantém o elástico nativo nos aparelhos táteis e simula uma pequena
// acomodação ao chegar ao fim em desktops que não oferecem esse efeito.
const movimentoReduzido = window.matchMedia("(prefers-reduced-motion: reduce)");
const dispositivoApontador = window.matchMedia("(hover: hover) and (pointer: fine)");

if (!movimentoReduzido.matches && dispositivoApontador.matches) {
  let posicaoLimite = "";
  let timer;

  const verificarLimite = (evento) => {
    const pagina = document.scrollingElement;
    if (!pagina) return;

    const maximo = pagina.scrollHeight - window.innerHeight;
    if (maximo < 80) return;
    const tentativaFim = evento.deltaY > 0 && pagina.scrollTop >= maximo - 1;
    const tentativaInicio = evento.deltaY < 0 && pagina.scrollTop <= 1;
    const atual = tentativaFim ? "fim" : tentativaInicio ? "inicio" : "";

    if (atual && atual !== posicaoLimite) {
      posicaoLimite = atual;
      document.body.dataset.rolagemLimite = atual;
      document.body.classList.remove("rolagem-elastica");
      void document.body.offsetWidth;
      document.body.classList.add("rolagem-elastica");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        document.body.classList.remove("rolagem-elastica");
        delete document.body.dataset.rolagemLimite;
      }, 360);
    } else if (!atual) {
      posicaoLimite = "";
    }
  };

  window.addEventListener("wheel", verificarLimite, { passive: true });
}
