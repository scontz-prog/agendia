/**
 * Agendia — avisos por e-mail pelo Google Apps Script (sem cartão).
 * Passo a passo: apps-script/LEIA-ME.md
 * Não cole chaves ou senhas dentro deste arquivo.
 */

/* ------------------------------------------------------------------ */
/* Ajustes                                                             */
/* ------------------------------------------------------------------ */

const SITE = "https://scontz-prog.github.io/agendia";
const INTERVALO_MINUTOS = 5;
const TENTATIVAS_MAXIMAS = 5;

/* ------------------------------------------------------------------ */
/* Para rodar à mão no editor                                          */
/* ------------------------------------------------------------------ */

/** 1º) Confere a chave do Firebase e manda um e-mail de teste para você. */
function testar() {
  const contas = listarContas();
  const eu = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(eu, "Teste do Agendia",
    "Funcionou! Contas encontradas: " + contas.length);
  console.log("Contas: " + contas.length + ". E-mail de teste enviado para " + eu);
}

/** 2º) Liga o envio automático. Pode rodar de novo sem perder avisos. */
function instalar() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("verificar").timeBased().everyMinutes(INTERVALO_MINUTOS).create();
  verificar();
  console.log("Pronto. Verificando a cada " + INTERVALO_MINUTOS + " minutos.");
}

/** Desliga o envio automático. */
function desligar() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  console.log("Envio automático desligado.");
}

/* ------------------------------------------------------------------ */
/* Envio imediato: o site chama este endereço ao concluir uma operação */
/* ------------------------------------------------------------------ */

function doPost(e) {
  const bid = String((e && e.postData && e.postData.contents) || "").trim();
  // nada do que chega é usado além de saber QUAL fila olhar
  if (/^[A-Za-z0-9_-]{1,128}$/.test(bid)) {
    const trava = LockService.getScriptLock();
    if (trava.tryLock(25000)) {
      try {
        const conta = buscar("barbearias/" + bid);
        if (conta && contaPodeEnviar(conta)) processarAvisos(conta);
      } finally {
        trava.releaseLock();
      }
    }
  }
  return ContentService.createTextOutput("ok");
}

/* ------------------------------------------------------------------ */
/* Rotina de segurança: pega o que o envio imediato não conseguiu      */
/* ------------------------------------------------------------------ */

function verificar() {
  const trava = LockService.getScriptLock();
  if (!trava.tryLock(1000)) return;
  try {
    const lembrar = horaDeLembrar();
    listarContas().forEach((conta) => {
      if (!contaPodeEnviar(conta)) return;
      // uma conta com problema não pode parar as outras
      [processarAvisos, lembrar ? lembrarClientes : null].forEach((tarefa) => {
        if (!tarefa) return;
        try {
          tarefa(conta);
        } catch (erro) {
          console.error(conta.id + ": " + erro.message);
        }
      });
    });
  } finally {
    trava.releaseLock();
  }
}

/** Lembretes a cada meia hora bastam, e gastam menos leituras do banco. */
function horaDeLembrar() {
  const props = PropertiesService.getScriptProperties();
  const ultima = Number(props.getProperty("LEMBRETE_EM") || 0);
  if (Date.now() - ultima < 25 * 60 * 1000) return false;
  props.setProperty("LEMBRETE_EM", String(Date.now()));
  return true;
}

function contaPodeEnviar(conta) {
  return conta.ativa !== false && (conta.aprovacao || "aprovada") === "aprovada";
}

const emailValido = (v) =>
  typeof v === "string" && v.length <= 120 && /^[^@ ]+@[^@ ]+[.][^@ ]+$/.test(v);

function emailDaEmpresa(conta) {
  const proprio = conta.lembretes && conta.lembretes.emailAvisos;
  if (emailValido(proprio)) return proprio;
  return emailValido(conta.email) ? conta.email : null;
}

function linkDaConta(conta) {
  const cfg = conta.lembretes || {};
  if (cfg.linkPublico) return cfg.linkPublico;
  return conta.slug ? SITE + "/agendar.html?b=" + conta.slug : "";
}

/**
 * Vários serviços marcados juntos são vários registros no banco, gravados
 * no mesmo instante. Aqui viram um atendimento só: um e-mail, não um por serviço.
 */
function agrupar(agendamentos) {
  const grupos = {};
  agendamentos.forEach((a) => {
    const chave = [a.clienteId, a.dia, a.barbeiroId, a.criadoEm || a.id].join("|");
    (grupos[chave] = grupos[chave] || []).push(a);
  });
  return Object.keys(grupos).map((chave) => {
    const g = grupos[chave].sort((x, y) => x.inicioMin - y.inicioMin);
    return Object.assign({}, g[0], {
      servicoNome: g.map((a) => a.servicoNome).join(" + "),
      precoCentavos: g.reduce((s, a) => s + (a.precoCentavos || 0), 0),
      observacoes: (g.find((a) => a.observacoes) || {}).observacoes || null,
    });
  });
}

function processarAvisos(conta) {
  const fila = consultar(conta.id, "notificacoes",
    [filtro("emailStatus", "IN", { arrayValue: { values: [
      { stringValue: "pendente" }, { stringValue: "erro" }] } })]);
  fila.sort((a, b) => String(a.criadoEm).localeCompare(String(b.criadoEm)));
  fila.forEach((aviso) => {
    try {
      processarAviso(conta, aviso);
    } catch (erro) {
      console.error(conta.id + " " + aviso.id + ": " + erro.message);
    }
  });
}

function marcarAviso(conta, aviso, dados) {
  const mascara = Object.keys(dados).map((c) => "updateMask.fieldPaths=" + c).join("&");
  chamar("patch", "barbearias/" + conta.id + "/notificacoes/" +
    encodeURIComponent(aviso.id) + "?" + mascara, { fields: paraCampos(dados) });
}

/** O atendimento como está no banco AGORA; vários serviços viram um só. */
function atendimentoDoAviso(conta, aviso) {
  const ids = (aviso.agendamentoIds && aviso.agendamentoIds.length)
    ? aviso.agendamentoIds : [aviso.agendamentoId];
  const lidos = ids.slice(0, 10)
    .map((id) => buscar("barbearias/" + conta.id + "/agendamentos/" + id))
    .filter(Boolean);
  // id de outro cliente misturado na lista é ignorado
  const itens = lidos.filter((a) => a.clienteId === lidos[0].clienteId);
  if (itens.length) return agrupar(itens.map((a) => Object.assign({}, a, { criadoEm: "visita" })))[0];

  // excluído do histórico: sobra o que o aviso guardou
  if (aviso.tipo !== "agendamento_cancelado") return null;
  const barbeiro = buscar("barbearias/" + conta.id + "/barbeiros/" + aviso.barbeiroId);
  return {
    id: aviso.agendamentoId, clienteId: aviso.clienteId, clienteNome: aviso.clienteNome,
    barbeiroId: aviso.barbeiroId, barbeiroNome: barbeiro ? barbeiro.nome : "",
    dia: aviso.dia, inicioMin: aviso.inicioMin, servicoNome: "atendimento",
  };
}

function emailDoProfissional(conta, id) {
  const c = id ? buscar("barbearias/" + conta.id + "/contatos/" + id) : null;
  return c && emailValido(c.email) ? c.email : null;
}

const TITULOS = {
  agendamento_criado: "Novo agendamento",
  agendamento_cancelado: "Agendamento cancelado",
  agendamento_remarcado: "Agendamento remarcado",
};

const TEXTO_REMARCADO = {
  assunto: "Seu horário foi remarcado — {estabelecimento}",
  texto: "Olá, {nome}!\n\nSeu horário na {estabelecimento} foi remarcado. " +
    "Os novos dados são:\n\n{data} às {hora}\n{servico} com {profissional}\n\n" +
    "Dúvidas: {telefone_estabelecimento}\n\n{estabelecimento}",
};

/** E-mail de quem trabalha (profissional e estabelecimento). */
function textoInterno(titulo, a, conta) {
  const quando = dataLonga(a.dia) + " às " + minutosParaHora(a.inicioMin);
  return {
    assunto: titulo + ": " + (a.clienteNome || "cliente") + " — " + quando,
    texto: [
      titulo + " em " + (conta.nome || "seu estabelecimento") + ".",
      "",
      "Cliente: " + (a.clienteNome || "—"),
      "Telefone: " + (telefoneFormatado(a.clienteTelefone) || "—"),
      "Profissional: " + (a.barbeiroNome || "—"),
      "Serviço: " + (a.servicoNome || "—"),
      "Data e horário: " + quando,
    ].concat(a.observacoes ? ["", "Observação: " + a.observacoes] : []).join("\n"),
  };
}

/** Quem recebe o quê. Um endereço nunca recebe dois e-mails do mesmo evento. */
function destinatarios(conta, aviso, a) {
  const cfg = conta.lembretes || {};
  const tipo = aviso.tipo;
  const empresa = emailDaEmpresa(conta);
  const lista = [];

  let paraCliente = a.clienteEmail;
  if (!emailValido(paraCliente) && a.clienteId) {
    const ficha = buscar("barbearias/" + conta.id + "/clientes/" + a.clienteId);
    paraCliente = ficha && ficha.email;
  }
  const clienteQuer = tipo === "agendamento_criado" ? cfg.confirmacaoCliente !== false
    : tipo === "agendamento_cancelado" ? cfg.cancelamentos !== false : true;

  if (clienteQuer && emailValido(paraCliente)) {
    const modelo = tipo === "agendamento_criado" ? TEXTO_CONFIRMACAO
      : tipo === "agendamento_remarcado" ? TEXTO_REMARCADO
      : a.canceladoPeloCliente ? TEXTO_CANCELAMENTO_RECEBIDO : TEXTO_CANCELADO_PELA_EMPRESA;
    const valores = valoresDo(a, { nome: a.clienteNome }, conta, linkDaConta(conta));
    lista.push({ quem: "cliente", nome: "o cliente", para: paraCliente, responder: empresa,
      assunto: aplicarVariaveis(modelo.assunto, valores),
      texto: aplicarVariaveis(modelo.texto, valores) });
  }

  const interno = textoInterno(TITULOS[tipo], a, conta);
  const juntar = (quem, nome, para, t) => lista.push({ quem: quem, nome: nome, para: para,
    responder: a.clienteEmail, assunto: t.assunto, texto: t.texto });

  const profissional = emailDoProfissional(conta, a.barbeiroId);
  if (profissional) juntar("barbeiro", "o profissional", profissional, interno);
  if (aviso.barbeiroAnteriorId && aviso.barbeiroAnteriorId !== a.barbeiroId) {
    const anterior = emailDoProfissional(conta, aviso.barbeiroAnteriorId);
    if (anterior) juntar("anterior", "o profissional anterior", anterior, interno);
  }

  const empresaQuer = tipo === "agendamento_criado" ? cfg.avisoEmpresa !== false && a.origem === "publico"
    : tipo === "agendamento_cancelado" ? cfg.cancelamentos !== false && a.canceladoPeloCliente === true
    : a.origem === "publico";
  if (empresaQuer && empresa) juntar("empresa", "o estabelecimento", empresa, interno);

  const usados = {};
  return lista.filter((d) => {
    const chave = d.para.toLowerCase();
    if (usados[chave]) return false;
    return (usados[chave] = true);
  });
}

function processarAviso(conta, aviso) {
  const a = atendimentoDoAviso(conta, aviso);
  const passou = a && a.dia < agoraNoFuso(conta.timezone || "America/Sao_Paulo").dia;
  if (!a || passou) return marcarAviso(conta, aviso, { emailStatus: "nao-aplica" });

  const lista = destinatarios(conta, aviso, a);
  if (!lista.length) return marcarAviso(conta, aviso, { emailStatus: "sem-email" });

  const falhas = [];
  lista.forEach((d) => {
    const r = registrarEEnviar(conta, aviso.id + "_" + d.quem, a, aviso.tipo,
      d.para, d.assunto, d.texto, d.responder);
    if (r !== "enviado") falhas.push(d.nome + " (" + r + ")");
  });

  if (!falhas.length) return marcarAviso(conta, aviso, { emailStatus: "enviado", erro: null });
  const tentativas = (aviso.tentativas || 0) + 1;
  const desistiu = tentativas >= TENTATIVAS_MAXIMAS;
  const dados = {
    emailStatus: desistiu ? "falhou" : "erro",
    tentativas: tentativas,
    erro: ("Não enviado para " + falhas.join("; ")).slice(0, 300),
  };
  marcarAviso(conta, aviso, dados);
}

function lembrarClientes(conta) {
  const cfg = conta.lembretes || {};
  if (cfg.ativo !== true) return;

  const horas = Math.min(48, Math.max(1, Number(cfg.antecedenciaHoras) || 2));
  const agora = agoraNoFuso(conta.timezone || "America/Sao_Paulo");
  const quantosDias = Math.floor((agora.minutos + horas * 60) / 1440) + 1;

  let modelo = TEXTO_LEMBRETE;
  if (cfg.modeloId) {
    const m = buscar("barbearias/" + conta.id + "/modelos/" + cfg.modeloId);
    if (m && m.canal === "email") {
      modelo = { assunto: m.assunto || TEXTO_LEMBRETE.assunto, texto: m.texto };
    }
  }

  const ativos = consultar(conta.id, "agendamentos", [filtroDias(agora.dia, 0, quantosDias)])
    .filter((a) => a.status === "agendado" || a.status === "confirmado");

  agrupar(ativos).forEach((a) => {
    const faltam = minutosAte(agora, a.dia, a.inicioMin);
    if (faltam <= 0 || faltam > horas * 60) return;
    // quem marcou há menos de uma hora acabou de receber a confirmação
    if (a.criadoEm && Date.now() - new Date(a.criadoEm).getTime() < 60 * 60 * 1000) return;

    const ficha = a.clienteId ? buscar("barbearias/" + conta.id + "/clientes/" + a.clienteId) : null;
    if (ficha && ficha.aceitaMensagens === false) return;
    const email = emailValido(a.clienteEmail) ? a.clienteEmail : ficha && ficha.email;
    if (!emailValido(email)) return;

    const valores = valoresDo(a, ficha || { nome: a.clienteNome }, conta, linkDaConta(conta));
    registrarEEnviar(conta, "lembrete_" + a.id + "_" + a.dia, a, "lembrete", email,
      aplicarVariaveis(modelo.assunto, valores),
      aplicarVariaveis(modelo.texto, valores), emailDaEmpresa(conta));
  });
}

/* ------------------------------------------------------------------ */
/* Envio, com registro para nunca repetir                              */
/* ------------------------------------------------------------------ */

/** Devolve "enviado" ou o motivo da falha. O que já saiu não sai de novo. */
function registrarEEnviar(conta, idRegistro, a, tipo, para, assunto, texto, responderPara) {
  // sem cota hoje: interrompe e deixa na fila
  if (MailApp.getRemainingDailyQuota() < 1) throw new Error("Limite diário de e-mails atingido.");

  const colecao = "barbearias/" + conta.id + "/comunicacoes";
  const caminho = colecao + "/" + encodeURIComponent(idRegistro);
  const atualizar = (dados) => chamar("patch", caminho + "?" +
    Object.keys(dados).map((c) => "updateMask.fieldPaths=" + c).join("&"), { fields: paraCampos(dados) });

  const criado = chamar("post", colecao + "?documentId=" + encodeURIComponent(idRegistro), {
    fields: paraCampos({
      tipo: tipo,
      canal: "email",
      clienteId: a.clienteId || null,
      clienteNome: a.clienteNome || null,
      clienteEmail: para,
      agendamentoId: a.id,
      assunto: assunto,
      texto: texto,
      automatico: true,
      status: "enviando",
      enviadoEm: new Date(),
    }),
  }, [409]);
  if (!criado) {
    const anterior = buscar(caminho);
    if (!anterior || anterior.status !== "falhou") {
      return anterior && anterior.status === "enviado" ? "enviado" : "envio interrompido, confira os Enviados";
    }
    atualizar({ status: "enviando", clienteEmail: para });
  }

  try {
    const opcoes = { to: para, subject: assunto, body: texto, name: conta.nome || "Agendia" };
    if (emailValido(responderPara)) opcoes.replyTo = responderPara;
    MailApp.sendEmail(opcoes);
  } catch (erro) {
    console.error(idRegistro + ": " + erro.message);
    atualizar({ status: "falhou", erro: String(erro.message).slice(0, 500) });
    return String(erro.message).slice(0, 120);
  }
  atualizar({ status: "enviado" });
  return "enviado";
}

/* ------------------------------------------------------------------ */
/* Acesso ao Firebase                                                  */
/* ------------------------------------------------------------------ */

function chaveFirebase() {
  const texto = PropertiesService.getScriptProperties().getProperty("FIREBASE_CHAVE");
  if (!texto) throw new Error("Falta a propriedade FIREBASE_CHAVE (veja o passo a passo).");
  return JSON.parse(texto);
}

function tokenDeAcesso() {
  const cache = CacheService.getScriptCache();
  const guardado = cache.get("token");
  if (guardado) return guardado;

  const chave = chaveFirebase();
  const b64 = (v) => Utilities.base64EncodeWebSafe(v).replace(/=+$/, "");
  const agora = Math.floor(Date.now() / 1000);
  const corpo = b64(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64(JSON.stringify({
    iss: chave.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: agora,
    exp: agora + 3600,
  }));
  const jwt = corpo + "." + b64(Utilities.computeRsaSha256Signature(corpo, chave.private_key));

  const resposta = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
    method: "post",
    payload: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt },
  });
  const token = JSON.parse(resposta.getContentText()).access_token;
  cache.put("token", token, 3000);
  return token;
}

/** Devolve o JSON da resposta, ou null quando o código está em `tolerar`. */
function chamar(metodo, caminho, corpo, tolerar) {
  const url = "https://firestore.googleapis.com/v1/projects/" + chaveFirebase().project_id +
    "/databases/(default)/documents" + (caminho.charAt(0) === ":" ? "" : "/") + caminho;
  const opcoes = {
    method: metodo,
    headers: { Authorization: "Bearer " + tokenDeAcesso() },
    muteHttpExceptions: true,
  };
  if (corpo) {
    opcoes.contentType = "application/json";
    opcoes.payload = JSON.stringify(corpo);
  }
  const resposta = UrlFetchApp.fetch(url, opcoes);
  const codigo = resposta.getResponseCode();
  if (tolerar && tolerar.indexOf(codigo) >= 0) return null;
  if (codigo >= 300) {
    throw new Error("Firebase " + codigo + ": " + resposta.getContentText().slice(0, 300));
  }
  return JSON.parse(resposta.getContentText());
}

function listarContas() {
  let contas = [];
  let pagina = "";
  do {
    const r = chamar("get", "barbearias?pageSize=300" + (pagina ? "&pageToken=" + pagina : ""));
    contas = contas.concat((r.documents || []).map(deDocumento));
    pagina = r.nextPageToken;
  } while (pagina);
  return contas;
}

function buscar(caminho) {
  const r = chamar("get", caminho, null, [404]);
  return r ? deDocumento(r) : null;
}

function filtro(campo, op, valor) {
  return { fieldFilter: { field: { fieldPath: campo }, op: op, value: valor } };
}

function filtroDias(hoje, base, quantos) {
  const valores = [];
  for (let i = 0; i < quantos; i += 1) valores.push({ stringValue: somarDias(hoje, base + i) });
  return filtro("dia", "IN", { arrayValue: { values: valores } });
}

function consultar(bid, colecao, filtros) {
  const where = filtros.length === 1 ? filtros[0]
    : { compositeFilter: { op: "AND", filters: filtros } };
  const linhas = chamar("post", "barbearias/" + bid + ":runQuery",
    { structuredQuery: { from: [{ collectionId: colecao }], where: where } });
  return linhas.filter((l) => l.document).map((l) => deDocumento(l.document));
}

function deValor(v) {
  if ("integerValue" in v) return Number(v.integerValue);
  if ("mapValue" in v) return deCampos(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(deValor);
  if ("nullValue" in v) return null;
  return v[Object.keys(v)[0]];
}

function deCampos(campos) {
  const o = {};
  Object.keys(campos).forEach((k) => { o[k] = deValor(campos[k]); });
  return o;
}

function deDocumento(d) {
  return Object.assign(deCampos(d.fields || {}), { id: d.name.split("/").pop() });
}

function paraCampos(o) {
  const campos = {};
  Object.keys(o).forEach((k) => {
    const v = o[k];
    campos[k] = v === null ? { nullValue: null }
      : v instanceof Date ? { timestampValue: v.toISOString() }
      : typeof v === "boolean" ? { booleanValue: v }
      : typeof v === "number" ? { integerValue: String(v) }
      : { stringValue: String(v) };
  });
  return campos;
}

/* ------------------------------------------------------------------ */
/* Datas, valores e textos dos e-mails                                 */
/* ------------------------------------------------------------------ */

/** { dia: "2026-09-08", hora: 18 } no fuso informado. */
function agoraNoFuso(timeZone = "America/Sao_Paulo", agora = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const p = Object.fromEntries(
    fmt.formatToParts(agora).map((x) => [x.type, x.value]),
  );

  const hora = Number(p.hour) % 24; // "24" aparece à meia-noite em algumas engines
  return {
    dia: `${p.year}-${p.month}-${p.day}`,
    hora,
    minutos: hora * 60 + Number(p.minute),
  };
}

/** Dias corridos de `de` até `ate` ("2026-09-19" → "2026-09-20" = 1). */
function diasEntre(de, ate) {
  const a = Date.UTC(...de.split("-").map((n, i) => Number(n) - (i === 1 ? 1 : 0)));
  const b = Date.UTC(...ate.split("-").map((n, i) => Number(n) - (i === 1 ? 1 : 0)));
  return Math.round((b - a) / 86400000);
}

/**
 * Quantos minutos faltam, no relógio do estabelecimento, para um
 * atendimento marcado em `dia` às `inicioMin`. Negativo se já passou.
 *
 * Tudo em hora local: o agendamento é gravado assim (dia + minutos desde
 * a meia-noite), e `agora` vem de `agoraNoFuso` no fuso da conta.
 */
function minutosAte(agora, dia, inicioMin) {
  return diasEntre(agora.dia, dia) * 1440 + Number(inicioMin) - agora.minutos;
}

/**
 * "2026-09-08" + 1 -> "2026-09-09".
 *
 * O meio-dia UTC no meio não é enfeite: ancorar à meia-noite faria a
 * conta cair no dia anterior em qualquer fuso a oeste de Greenwich — que
 * é o caso do Brasil inteiro.
 */
function somarDias(dia, n) {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(n));
  return d.toISOString().slice(0, 10);
}

const DIAS = [
  "Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira",
  "Quinta-feira", "Sexta-feira", "Sábado",
];

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/**
 * "Quarta-feira, 09 de setembro".
 *
 * O dia vai com dois dígitos porque é assim que o painel escreve
 * (`dataLonga` em js/lib/formato.js usa `day: "2-digit"`). A prévia que o
 * dono aprova e o e-mail que o cliente recebe têm que ser a mesma frase —
 * diferença aqui faz parecer que são dois sistemas.
 */
function dataLonga(dia) {
  const d = new Date(`${dia}T12:00:00Z`);
  const numero = String(d.getUTCDate()).padStart(2, "0");
  return `${DIAS[d.getUTCDay()]}, ${numero} de ${MESES[d.getUTCMonth()]}`;
}

function minutosParaHora(min) {
  const h = Math.floor(Number(min) / 60);
  const m = Number(min) % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function moeda(centavos) {
  const [reais, cent] = (Number(centavos || 0) / 100).toFixed(2).split(".");
  return "R$ " + reais.replace(/\B(?=(\d{3})+$)/g, ".") + "," + cent;
}

function telefoneFormatado(numero) {
  const d = String(numero ?? "").replace(/\D/g, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}

/**
 * Troca {variavel} pelo valor. Variável desconhecida sai como está —
 * some do texto seria pior: ninguém descobriria que escreveu errado.
 */
function aplicarVariaveis(texto, valores) {
  return String(texto ?? "").replace(/\{(\w+)\}/g, (original, chave) =>
    chave in valores ? valores[chave] : original,
  );
}

/** Os valores das variáveis para um agendamento. */
function valoresDo(agendamento, cliente, barbearia, link = "") {
  const nomeCompleto = String(cliente?.nome ?? agendamento.clienteNome ?? "").trim();

  return {
    nome: nomeCompleto.split(/\s+/)[0] ?? "",
    nome_completo: nomeCompleto,
    estabelecimento: barbearia?.nome ?? "",
    link,
    data: dataLonga(agendamento.dia),
    hora: minutosParaHora(agendamento.inicioMin),
    servico: agendamento.servicoNome ?? "",
    profissional: agendamento.barbeiroNome ?? "",
    valor: moeda(agendamento.precoCentavos),
    telefone_estabelecimento: telefoneFormatado(
      barbearia?.whatsapp || barbearia?.telefone,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Textos padrão                                                       */
/*                                                                     */
/* Usados quando a conta não escolheu um modelo próprio. Sem nome de    */
/* procedimento no assunto: em clínica, o assunto do e-mail aparece na  */
/* tela bloqueada do celular de quem estiver por perto.                 */
/* ------------------------------------------------------------------ */

const TEXTO_CONFIRMACAO = {
  assunto: "Horário confirmado — {estabelecimento}",
  texto: [
    "Olá, {nome}!",
    "",
    "Seu horário na {estabelecimento} está marcado:",
    "",
    "{data} às {hora}",
    "{servico} com {profissional}",
    "",
    "Se precisar cancelar ou remarcar, use o mesmo link em que você agendou " +
      "ou fale com a gente pelo {telefone_estabelecimento}.",
    "",
    "{estabelecimento}",
  ].join("\n"),
};

const TEXTO_LEMBRETE = {
  assunto: "Lembrete do seu horário — {estabelecimento}",
  texto: [
    "Olá, {nome}!",
    "",
    "Passando para lembrar do seu horário na {estabelecimento}:",
    "",
    "{data} às {hora}",
    "{servico} com {profissional}",
    "",
    "Se não puder comparecer, avise pelo {telefone_estabelecimento}.",
    "",
    "{estabelecimento}",
  ].join("\n"),
};

/** Aviso para o estabelecimento: vai para quem trabalha, então é direto. */
function textoAvisoEmpresa(a, barbearia) {
  const quando = `${dataLonga(a.dia)} às ${minutosParaHora(a.inicioMin)}`;
  return {
    assunto: `Novo agendamento: ${a.clienteNome ?? "cliente"} — ${quando}`,
    texto: [
      `Novo agendamento pelo link de ${barbearia?.nome ?? "seu estabelecimento"}.`,
      "",
      `Cliente: ${a.clienteNome ?? "—"}`,
      `Telefone: ${telefoneFormatado(a.clienteTelefone) || "—"}`,
      `E-mail: ${a.clienteEmail ?? "—"}`,
      "",
      `${a.servicoNome ?? ""} com ${a.barbeiroNome ?? ""}`,
      quando,
      `Valor: ${moeda(a.precoCentavos)}`,
      ...(a.observacoes ? ["", `Observação do cliente: ${a.observacoes}`] : []),
      "",
      "O atendimento já está na agenda do painel.",
    ].join("\n"),
  };
}

/* ------------------------------------------------------------------ */
/* Cancelamento                                                        */
/*                                                                     */
/* Cancelar tem dois lados e cada um precisa de um texto diferente.    */
/* Quem cancelou já sabe que cancelou: para essa pessoa o e-mail é     */
/* recibo, curto. Quem foi avisado precisa saber o que aconteceu com o */
/* horário dela e o que fazer agora — por isso este texto convida a    */
/* remarcar, e o recibo não.                                           */
/* ------------------------------------------------------------------ */

/** Vai para o cliente quando o estabelecimento cancelou. */
const TEXTO_CANCELADO_PELA_EMPRESA = {
  assunto: "Seu horário foi cancelado — {estabelecimento}",
  texto: [
    "Olá, {nome}.",
    "",
    "Seu horário na {estabelecimento} foi cancelado:",
    "",
    "{data} às {hora}",
    "{servico} com {profissional}",
    "",
    "Se quiser remarcar, é só escolher um novo horário por aqui:",
    "{link}",
    "",
    "Qualquer dúvida, fale com a gente pelo {telefone_estabelecimento}.",
    "",
    "{estabelecimento}",
  ].join("\n"),
};

/** Vai para o cliente que cancelou sozinho pelo link. É só recibo. */
const TEXTO_CANCELAMENTO_RECEBIDO = {
  assunto: "Cancelamento confirmado — {estabelecimento}",
  texto: [
    "Olá, {nome}.",
    "",
    "Seu cancelamento foi registrado. O horário abaixo está livre de novo:",
    "",
    "{data} às {hora}",
    "{servico} com {profissional}",
    "",
    "Quando quiser marcar outro, o link é este:",
    "{link}",
    "",
    "{estabelecimento}",
  ].join("\n"),
};

/** Vai para o estabelecimento quando foi o cliente que cancelou. */
function textoCancelamentoEmpresa(a, barbearia) {
  const quando = `${dataLonga(a.dia)} às ${minutosParaHora(a.inicioMin)}`;
  return {
    assunto: `Cancelamento: ${a.clienteNome ?? "cliente"} — ${quando}`,
    texto: [
      `${a.clienteNome ?? "Um cliente"} cancelou pelo link de ${barbearia?.nome ?? "seu estabelecimento"}.`,
      "",
      `Telefone: ${telefoneFormatado(a.clienteTelefone) || "—"}`,
      `E-mail: ${a.clienteEmail ?? "—"}`,
      "",
      `${a.servicoNome ?? ""} com ${a.barbeiroNome ?? ""}`,
      quando,
      `Valor: ${moeda(a.precoCentavos)}`,
      "",
      "O horário já voltou a aparecer como livre no link de agendamento.",
    ].join("\n"),
  };
}
