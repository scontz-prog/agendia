/**
 * Gera PDF e Excel (.xlsx) no próprio navegador, sem biblioteca externa.
 *
 * Uma "planilha" é { nome, linhas }, e cada linha é uma lista de células:
 * texto, número ou { reais: centavos } para dinheiro.
 */

const dinheiro = (c) => (c && typeof c === "object" ? c.reais / 100 : null);

export function baixar(nomeArquivo, bytes, tipo) {
  const url = URL.createObjectURL(new Blob([bytes], { type: tipo }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nomeArquivo;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---- Excel: um .xlsx é um ZIP de arquivos XML -------------------- */
const utf8 = new TextEncoder();
const xml = (v) => String(v)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TABELA_CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABELA_CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function juntar(partes) {
  const saida = new Uint8Array(partes.reduce((t, p) => t + p.length, 0));
  let pos = 0;
  for (const p of partes) { saida.set(p, pos); pos += p.length; }
  return saida;
}

/** ZIP sem compressão. */
function zip(arquivos) {
  const locais = [];
  const indice = [];
  let posicao = 0;
  const campos = (lista) => {
    const v = new DataView(new ArrayBuffer(lista.reduce((t, [n]) => t + n, 0)));
    let p = 0;
    for (const [n, valor] of lista) {
      if (n === 2) v.setUint16(p, valor, true); else v.setUint32(p, valor, true);
      p += n;
    }
    return new Uint8Array(v.buffer);
  };
  for (const [nome, texto] of arquivos) {
    const n = utf8.encode(nome);
    const dados = utf8.encode(texto);
    const comum = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(dados)],
      [4, dados.length], [4, dados.length], [2, n.length], [2, 0]];
    const local = juntar([campos([[4, 0x04034b50], ...comum]), n, dados]);
    indice.push(juntar([campos([[4, 0x02014b50], [2, 20], ...comum, [2, 0], [2, 0], [2, 0], [4, 0], [4, posicao]]), n]));
    locais.push(local);
    posicao += local.length;
  }
  const central = juntar(indice);
  const fim = campos([[4, 0x06054b50], [2, 0], [2, 0], [2, arquivos.length], [2, arquivos.length],
    [4, central.length], [4, posicao], [2, 0]]);
  return juntar([...locais, central, fim]);
}

const coluna = (i) => String.fromCharCode(65 + i);

export function gerarXlsx(planilhas) {
  const NS = "http://schemas.openxmlformats.org";
  const cabecalho = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const folha = ({ linhas }) => {
    const colunas = Math.max(...linhas.map((l) => l.length), 1);
    const larguras = Array.from({ length: colunas }, (_, i) =>
      `<col min="${i + 1}" max="${i + 1}" width="${i === 0 ? 24 : 18}" customWidth="1"/>`).join("");
    const corpo = linhas.map((linha, r) => `<row r="${r + 1}">${linha.map((c, i) => {
      const ref = `${coluna(i)}${r + 1}`;
      const reais = dinheiro(c);
      if (reais !== null) return `<c r="${ref}" s="2"><v>${reais}</v></c>`;
      if (typeof c === "number") return `<c r="${ref}"><v>${c}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="1"' : ""}><is><t>${xml(c ?? "")}</t></is></c>`;
    }).join("")}</row>`).join("");
    return `${cabecalho}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><cols>${larguras}</cols><sheetData>${corpo}</sheetData></worksheet>`;
  };

  const tipo = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  return zip([
    ["[Content_Types].xml", `${cabecalho}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${tipo}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${tipo}.styles+xml"/>${planilhas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${tipo}.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `${cabecalho}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${cabecalho}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets>${planilhas.map((p, i) => `<sheet name="${xml(p.nome.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${cabecalho}<Relationships xmlns="${NS}/package/2006/relationships">${planilhas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${planilhas.length + 1}" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `${cabecalho}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`],
    ...planilhas.map((p, i) => [`xl/worksheets/sheet${i + 1}.xml`, folha(p)]),
  ]);
}

/* ---- PDF: texto em Helvetica, uma tabela por planilha ------------ */
const latin = (texto) => Array.from(String(texto), (ch) => {
  if (ch === "—" || ch === "–") return "-";
  const c = ch.charCodeAt(0);
  if (c === 160 || ch === "\u202f") return " ";
  return c >= 32 && c <= 255 ? ch : "?";
}).join("").replace(/([\\()])/g, "\\$1");

export function gerarPdf(titulo, subtitulo, planilhas, formatar) {
  const paginas = [];
  let ops = [];
  let y = 0;
  const escrever = (x, texto, tamanho = 9, negrito = false) =>
    ops.push(`BT /F${negrito ? 2 : 1} ${tamanho} Tf ${x} ${y} Td (${latin(texto)}) Tj ET`);
  const novaPagina = () => {
    if (ops.length) paginas.push(ops.join("\n"));
    ops = [];
    y = 800;
  };

  novaPagina();
  escrever(40, titulo, 16, true); y -= 18;
  escrever(40, subtitulo, 10); y -= 14;

  for (const { nome, linhas, larguras } of planilhas) {
    const [topo, ...resto] = linhas;
    const linha = (celulas, negrito) => {
      let x = 40;
      celulas.forEach((c, i) => {
        const texto = c && typeof c === "object" ? formatar(c.reais) : String(c ?? "");
        // corta o que não cabe na coluna (≈4,8 pt por letra em 9 pt)
        const cabe = Math.floor(larguras[i] / 4.8);
        escrever(x, texto.length > cabe ? `${texto.slice(0, cabe - 1)}.` : texto, 9, negrito);
        x += larguras[i];
      });
      y -= 14;
    };
    if (y < 100) novaPagina();
    y -= 14;
    escrever(40, nome, 12, true); y -= 18;
    linha(topo, true);
    for (const l of resto) {
      if (y < 50) { novaPagina(); linha(topo, true); }
      linha(l, false);
    }
  }
  paginas.push(ops.join("\n"));

  // objetos: 1 catálogo, 2 páginas, 3 e 4 fontes, depois pares página/conteúdo
  const objetos = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${paginas.length} /Kids [${paginas.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  ];
  paginas.forEach((conteudo, i) => {
    objetos.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objetos.push(`<< /Length ${conteudo.length} >>\nstream\n${conteudo}\nendstream`);
  });

  // Todo caractere cabe em um byte, então posição no texto = posição no arquivo.
  let pdf = "%PDF-1.4\n";
  const posicoes = objetos.map((corpo, i) => {
    const p = pdf.length;
    pdf += `${i + 1} 0 obj\n${corpo}\nendobj\n`;
    return p;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n` +
    posicoes.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(pdf, (ch) => ch.charCodeAt(0));
}
