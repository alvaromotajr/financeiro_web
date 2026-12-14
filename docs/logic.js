/* Regras do Sistema Financeiro (sem tela, sem Firebase). Testável no Node. */
(function (root) {
  'use strict';

  const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
  const pad = (n) => String(n).padStart(2, '0');

  // ---------- datas (sempre texto AAAA-MM-DD, sem fuso) ----------
  function isoDe(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }
  function addDias(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return isoDe(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  function diaSemana(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return SEMANA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  }
  function hojeISO() {
    const t = new Date();
    return isoDe(t.getFullYear(), t.getMonth() + 1, t.getDate());
  }
  function fmtData(iso) { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; }
  function fmtDiaMes(iso) { const [, m, d] = iso.split('-'); return `${d}/${m}`; }
  function diasEntre(ini, fim) {
    const out = [];
    for (let d = ini; d <= fim; d = addDias(d, 1)) out.push(d);
    return out;
  }
  function brl(n) {
    n = Number(n) || 0;
    const neg = n < 0 && round2(n) !== 0;
    const [i, f] = Math.abs(n).toFixed(2).split('.');
    return (neg ? '-' : '') + 'R$ ' + i.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + f;
  }

  // ---------- leitura de valores ----------
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  }
  function parseNum(v) {
    if (v == null || String(v).trim() === '') return null;
    if (typeof v === 'number') return v;
    let s = String(v).replace('R$', '').trim();
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');        // 550.000 = quinhentos e cinquenta mil
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }
  function parseData(v) {
    if (v == null || String(v).trim() === '') return null;
    if (v instanceof Date) {
      const t = new Date(v.getTime() + 12 * 3600 * 1000); // evita virar o dia por fuso
      return isoDe(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
    }
    if (typeof v === 'number' && v > 20000) {
      const t = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return isoDe(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
    }
    const s = String(v).trim().slice(0, 10);
    let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
    if (m) return isoDe(m[3], m[2], m[1]);
    m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) return s;
    return undefined;
  }
  function codEmpresa(v) {
    const s = String(v == null ? '' : v).trim();
    return /^\d+(\.0)?$/.test(s) ? pad(parseInt(s, 10)) : s;
  }

  /** rows = matriz de linhas do Excel. Devolve {tipo:'pagar'|'receber', linhas, invalidas}. */
  function parseRelatorio(rows) {
    let cab = -1, idx = {};
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const nomes = (rows[i] || []).map(norm);
      if (nomes.includes('vencimento')) {
        cab = i;
        nomes.forEach((n, k) => { if (n && !(n in idx)) idx[n] = k; });
        break;
      }
    }
    if (cab < 0) throw new Error("Não encontrei a linha de títulos (coluna 'Vencimento'). Esse é o relatório do Teknisa?");
    let tipo, obrig;
    if ('fornecedor' in idx) { tipo = 'pagar'; obrig = ['vencimento', 'fornecedor', 'valor r$', 'codigo empresa']; }
    else if ('cliente' in idx) { tipo = 'receber'; obrig = ['vencimento', 'cliente', 'valor original']; }
    else throw new Error("Não reconheci o relatório: faltam as colunas 'Fornecedor' ou 'Cliente'.");
    const falta = obrig.filter((c) => !(c in idx));
    if (falta.length) throw new Error('Faltam colunas no relatório: ' + falta.join(', '));

    const g = (r, n) => (n in idx ? r[idx[n]] : null);
    const txt = (v) => String(v == null ? '' : v).trim();
    const linhas = [];
    let invalidas = 0;
    for (const r of rows.slice(cab + 1)) {
      if (!r || r.every((c) => c == null || c === '')) continue;
      const venc = parseData(g(r, 'vencimento'));
      if (!venc) { invalidas++; continue; }
      if (tipo === 'pagar') {
        const valor = parseNum(g(r, 'valor r$'));
        const baixa = parseData(g(r, 'baixa'));
        if (valor == null || Number.isNaN(valor) || baixa === undefined) { invalidas++; continue; }
        linhas.push({
          empresa_cod: codEmpresa(g(r, 'codigo empresa')), vencimento: venc, fornecedor: txt(g(r, 'fornecedor')),
          valor, nf: txt(g(r, 'nota fiscal')), uan: txt(g(r, 'uan')), parcela: txt(g(r, 'parcela')),
          baixa: baixa || null, descricao: txt(g(r, 'descricao')),
        });
      } else {
        const valor = parseNum(g(r, 'valor original'));
        if (valor == null || Number.isNaN(valor)) { invalidas++; continue; }
        linhas.push({
          vencimento: venc, cliente: txt(g(r, 'cliente')), cnpj: txt(g(r, 'cnpj/cpf')), valor, nf: txt(g(r, 'nota fiscal')),
          recebido: txt(g(r, 'conta corrente')) !== '',
        });
      }
    }
    return { tipo, linhas, invalidas };
  }

  function resumePagar(rel, empresas) {
    const nomes = Object.fromEntries(empresas.map((e) => [e.codigo, e.nome]));
    const por = {};
    rel.linhas.forEach((l) => { (por[l.empresa_cod] = por[l.empresa_cod] || []).push(l); });
    return Object.keys(por).sort().map((cod) => {
      const ls = por[cod];
      const ab = ls.filter((l) => !l.baixa), bx = ls.filter((l) => l.baixa);
      const datas = ls.map((l) => l.vencimento).sort();
      return {
        codigo: cod, empresa: nomes[cod] || null, lidos: ls.length, abertos: ab.length, baixados: bx.length,
        total_aberto: round2(ab.reduce((s, l) => s + l.valor, 0)),
        total_baixado: round2(bx.reduce((s, l) => s + l.valor, 0)),
        venc_min: datas[0], venc_max: datas[datas.length - 1],
      };
    });
  }

  /** Resumo de um relatório de Títulos a Receber, antes de gravar. */
  function resumeReceber(rel) {
    const ab = rel.linhas.filter((l) => !l.recebido), rc = rel.linhas.filter((l) => l.recebido);
    const datas = rel.linhas.map((l) => l.vencimento).sort();
    const soma = (ls) => round2(ls.reduce((s, l) => s + l.valor, 0));
    return {
      lidos: rel.linhas.length, abertos: ab.length, recebidos: rc.length,
      total_aberto: soma(ab), total_recebido: soma(rc),
      venc_min: datas[0], venc_max: datas[datas.length - 1],
    };
  }

  // ---------- cálculos ----------
  const abertos = (S) => S.titulos.filter((t) => !t.baixa);
  const abertosRec = (S) => (S.receber || []).filter((t) => !t.recebido);

  function cpPorDia(S, ini, fim, lista) {
    const nomes = S.empresas.map((e) => e.nome);
    const cods = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));
    const mapa = {};
    (lista || abertos(S)).forEach((t) => {
      if ((ini && t.vencimento < ini) || (fim && t.vencimento > fim)) return;
      const d = (mapa[t.vencimento] = mapa[t.vencimento] || { dia: t.vencimento, valores: Object.fromEntries(nomes.map((n) => [n, 0])), n: 0, total: 0 });
      const nome = cods[t.empresa_cod] || t.empresa_cod;
      d.valores[nome] = round2((d.valores[nome] || 0) + t.valor);
      d.n += 1;
      d.total = round2(d.total + t.valor);
    });
    return Object.values(mapa).sort((a, b) => (a.dia < b.dia ? -1 : 1));
  }

  const totalSaldos = (S) => round2(S.saldos.reduce((s, x) => s + (Number(x.valor) || 0), 0));
  const dataSaldo = (S) => (S.config && S.config.data_saldo) || hojeISO();

  function fluxo(S, fim) {
    const ini = addDias(dataSaldo(S), 1);
    const ab = abertos(S);
    const datas = ab.map((t) => t.vencimento).concat(abertosRec(S).map((t) => t.vencimento)).sort();
    const ultimo = datas.length ? datas[datas.length - 1] : ini;
    fim = fim || (ultimo > ini ? ultimo : ini);
    const cp = {}, en = {}, rc = {};
    ab.forEach((t) => { cp[t.vencimento] = (cp[t.vencimento] || 0) + t.valor; });
    // entradas digitadas à mão (as de origem 'teknisa' da versão antiga são ignoradas: agora vêm de Contas a receber)
    S.entradas.filter((e) => e.origem !== 'teknisa').forEach((e) => { en[e.dia] = (en[e.dia] || 0) + (Number(e.valor) || 0); });
    abertosRec(S).forEach((t) => { rc[t.vencimento] = (rc[t.vencimento] || 0) + t.valor; });
    let saldo = totalSaldos(S);
    return diasEntre(ini, fim).map((dia) => {
      const aj = S.ajustes[dia] || {};
      const m = en[dia] || 0, r = rc[dia] || 0, e = m + r;
      const c = cp[dia] || 0, est = aj.estimativa || 0, pag = aj.pag_adiant || 0;
      const saidas = c + est + pag;
      saldo = round2(saldo + e - saidas);
      return { dia, entradas: round2(e), manual: round2(m), receber: round2(r), contas: round2(c), estimativa: est, pag_adiant: pag, saidas: round2(saidas), saldo };
    });
  }

  /** Hoje, semana (segunda a domingo), mês e vencidos de uma lista de títulos em aberto. */
  function periodos(lista, hoje) {
    hoje = hoje || hojeISO();
    const off = (SEMANA.indexOf(diaSemana(hoje)) + 6) % 7;      // segunda = 0
    const semIni = addDias(hoje, -off), semFim = addDias(semIni, 6);
    const [y, m] = hoje.split('-').map(Number);
    const mesIni = isoDe(y, m, 1), mesFim = addDias(m === 12 ? isoDe(y + 1, 1, 1) : isoDe(y, m + 1, 1), -1);
    const soma = (ls) => ({ n: ls.length, total: round2(ls.reduce((s, t) => s + t.valor, 0)) });
    const entre = (a, b) => lista.filter((t) => t.vencimento >= a && t.vencimento <= b);
    return {
      hoje: { ...soma(entre(hoje, hoje)), ini: hoje, fim: hoje },
      semana: { ...soma(entre(semIni, semFim)), ini: semIni, fim: semFim },
      mes: { ...soma(entre(mesIni, mesFim)), ini: mesIni, fim: mesFim },
      vencidos: soma(lista.filter((t) => t.vencimento < hoje)),
    };
  }

  // ---------- data/hora da importação ----------
  function agoraLocal() {
    const t = new Date();
    return `${isoDe(t.getFullYear(), t.getMonth() + 1, t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
  }
  /** Importações antigas (sem lv) foram gravadas em UTC; as novas, em horário local. */
  function quandoData(imp) {
    return imp.lv ? new Date(imp.quando) : new Date(imp.quando + 'Z');
  }
  function fmtQuando(imp) {
    const d = quandoData(imp);
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function ultimaAtualizacao(S, tipo) {
    const l = (S.imports || []).filter((i) => i.quando && (i.tipo || 'pagar') === tipo)
      .sort((a, b) => quandoData(b) - quandoData(a));
    return l.length ? fmtQuando(l[0]) : null;
  }

  function topFornecedores(S, n = 5) {
    const m = {};
    abertos(S).forEach((t) => { m[t.fornecedor] = (m[t.fornecedor] || 0) + t.valor; });
    return Object.entries(m).map(([fornecedor, valor]) => ({ fornecedor, valor: round2(valor) }))
      .sort((a, b) => b.valor - a.valor).slice(0, n);
  }

  function topClientes(S, n = 5) {
    const m = {};
    abertosRec(S).forEach((t) => { m[t.cliente] = (m[t.cliente] || 0) + t.valor; });
    return Object.entries(m).map(([cliente, valor]) => ({ cliente, valor: round2(valor) }))
      .sort((a, b) => b.valor - a.valor).slice(0, n);
  }

  function alertas(S, hoje) {
    hoje = hoje || hojeISO();
    const out = [];
    const f = fluxo(S);
    const neg = f.filter((x) => x.saldo < 0);
    if (neg.length) {
      const pior = neg.reduce((a, b) => (b.saldo < a.saldo ? b : a));
      out.push(['erro', `O saldo projetado fica negativo a partir de ${fmtData(neg[0].dia)}. O pior dia é ${fmtData(pior.dia)}: ${brl(pior.saldo)}.`, { p: 'saldos' }]);
    }
    const importadas = new Set((S.imports || []).filter((i) => (i.tipo || 'pagar') === 'pagar').map((i) => i.empresa_cod));
    S.empresas.forEach((e) => {
      if (!importadas.has(e.codigo)) out.push(['aviso', `Ainda não importei o relatório de ${e.nome} (código ${e.codigo}).`, { p: 'contas' }]);
    });
    const ab = abertos(S);
    if (ab.length) {
      const soma = (ls) => round2(ls.reduce((s, t) => s + t.valor, 0));
      const amanha = addDias(hoje, 1);
      const a = ab.filter((t) => t.vencimento === amanha);
      if (a.length) out.push(['info', `Amanhã (${fmtData(amanha)}) vencem ${a.length} títulos, somando ${brl(soma(a))}.`, { p: 'contas', ini: amanha, fim: amanha, rot: 'Contas a pagar de amanhã (' + fmtData(amanha) + ')' }]);
      const h = ab.filter((t) => t.vencimento === hoje);
      out.push(['info', `Hoje (${fmtData(hoje)}): ` + (h.length ? `${h.length} títulos em aberto, somando ${brl(soma(h))}.` : 'nenhum título em aberto vence hoje.'), { p: 'contas', ini: hoje, fim: hoje, rot: 'Contas a pagar de hoje (' + fmtData(hoje) + ')' }]);
      const v = ab.filter((t) => t.vencimento < hoje);
      if (v.length) out.push(['aviso', `${v.length} títulos em aberto já venceram, somando ${brl(soma(v))}.`, { p: 'contas', ini: '0000-01-01', fim: addDias(hoje, -1), rot: 'Contas a pagar vencidas' }]);
    }
    const rec = abertosRec(S);
    if (!(S.receber || []).length) out.push(['aviso', 'Nenhum relatório de contas a receber foi importado ainda.', { p: 'receber' }]);
    else {
      const somaR = (ls) => round2(ls.reduce((s, t) => s + t.valor, 0));
      const rh = rec.filter((t) => t.vencimento === hoje);
      if (rh.length) out.push(['info', `A receber hoje: ${rh.length} títulos, somando ${brl(somaR(rh))}.`, { p: 'receber', ini: hoje, fim: hoje, rot: 'Contas a receber de hoje (' + fmtData(hoje) + ')' }]);
      const rv = rec.filter((t) => t.vencimento < hoje);
      if (rv.length) out.push(['aviso', `${rv.length} títulos a receber já venceram, somando ${brl(somaR(rv))}.`, { p: 'receber', ini: '0000-01-01', fim: addDias(hoje, -1), rot: 'Contas a receber vencidas' }]);
    }
    const up = ultimaAtualizacao(S, 'pagar'), ur = ultimaAtualizacao(S, 'receber');
    if (up || ur) out.push(['ok', `Última atualização — contas a pagar: ${up || 'nunca'} · contas a receber: ${ur || 'nunca'}.`]);
    else out.push(['aviso', 'Nenhum relatório do Teknisa foi importado ainda.', { p: 'contas' }]);
    return out;
  }

  // ---- Aplicações financeiras
  const aliqIR = (dias) => (dias <= 180 ? 0.225 : dias <= 360 ? 0.2 : dias <= 720 ? 0.175 : 0.15);
  function simulaAplic(valor, taxaAno, dias) {          // 252 dias úteis por ano, como na planilha
    const ano = valor * taxaAno, mes = ano / 12, dia = ano / 252, ir = aliqIR(dias);
    return { ir, ano: round2(ano), mes: round2(mes), dia: round2(dia),
      liqAno: round2(ano * (1 - ir)), liqMes: round2(mes * (1 - ir)), liqDia: round2(dia * (1 - ir)) };
  }
  function resumoAplic(ap) {                            // ap = {itens, resgates, limite}
    const itens = (ap && ap.itens) || [], limite = Number(ap && ap.limite) || 0;
    const porEmp = {};
    itens.forEach((a) => {
      const k = a.empresa || '?';
      porEmp[k] = porEmp[k] || { empresa: k, investido: 0, atual: 0, n: 0 };
      porEmp[k].investido += Number(a.investido) || 0; porEmp[k].atual += Number(a.atual) || 0; porEmp[k].n++;
    });
    const lista = Object.values(porEmp).map((x) => ({ ...x, investido: round2(x.investido), atual: round2(x.atual), rend: round2(x.atual - x.investido) }));
    const investido = round2(lista.reduce((s, x) => s + x.investido, 0)), atual = round2(lista.reduce((s, x) => s + x.atual, 0));
    return { lista, investido, atual, rend: round2(atual - investido), limite, disponivel: round2(atual - limite) };
  }

  // ---- Extrato de conta corrente do Sicoob (Excel)
  function parseExtrato(rows) {
    let h = -1;
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const n = (rows[i] || []).map(norm);
      if (n.includes('data') && n.some((x) => x.startsWith('hist'))) { h = i; break; }
    }
    if (h < 0) throw new Error('Não achei o cabeçalho DATA / HISTÓRICO. Esse não parece um extrato de conta corrente.');
    const cab = rows[h].map(norm), ix = (p) => cab.findIndex((x) => x.startsWith(p));
    const cD = ix('data'), cDoc = ix('doc'), cH = ix('hist'), cV = ix('valor');
    let saldo = null, dataSaldo = null, lidos = 0;
    const movs = [], tarifas = [];
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i] || [], data = parseData(r[cD]), hist = norm(r[cH]);
      if (!data || !hist) continue;
      lidos++;
      const valor = parseNum(r[cV]);
      if (hist === 'saldo do dia' && Number.isFinite(valor) && (!dataSaldo || data > dataSaldo)) { dataSaldo = data; saldo = valor; }
      const tf = Number.isFinite(valor) && valor < 0 ? classificaTarifa(r[cH]) : null;
      if (tf) tarifas.push({ data, nome: tf, valor: round2(-valor) });
      const m = hist.match(/^(aplicacao|resgate) rdc/);
      if (m && Number.isFinite(valor)) {
        const num = (String(r[cDoc] || '').match(/(\d+)\s*$/) || [])[1] || '';
        movs.push({ data, num, tipo: m[1] === 'aplicacao' ? 'aplicacao' : 'resgate', valor: round2(Math.abs(valor)) });
      }
    }
    if (saldo == null) throw new Error('Não achei a linha "SALDO DO DIA" nesse extrato.');
    movs.sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
    return { saldo: round2(saldo), dataSaldo, movs, tarifas, lidos };
  }

  // ---- Extrato de apropriação diária de uma aplicação (texto do PDF do Sicoob)
  function parseAplicPdf(txt) {
    const t = String(txt || '').replace(/\u00a0/g, ' ');
    const m1 = t.match(/Conta:\s*([\d.\-]+)\s*\/\s*([^\n]+?)\s*(?:\n|$)/);
    const num = (t.match(/N[úu]mero da aplica[çc][ãa]o:\s*(\d+)/i) || [])[1];
    const dap = (t.match(/Data aplica[çc][ãa]o:\s*(\d{2}\/\d{2}\/\d{4})/i) || [])[1];
    const ant = (t.match(/SALDO ANTERIOR\s+([\d.,]+)\s*C/i) || [])[1];
    const br = t.match(/Saldo bruto em\s*(\d{2}\/\d{2}\/\d{4}):?\s*([\d.,]+)\s*C/i);
    const li = t.match(/Saldo dispon[íi]vel em\s*(\d{2}\/\d{2}\/\d{4}):?\s*([\d.,]+)\s*C/i);
    if (!num || !br) throw new Error('Não parece um "Extrato de apropriação diária" de aplicação do Sicoob.');
    let rend = 0, dias = 0;
    const re = /(\d{2}\/\d{2}\/\d{4})\s+APROPRIA[ÇC][ÃA]O[^\n]*?([\d.,]+)\s*C/gi;
    let m;
    while ((m = re.exec(t))) { rend += parseNum(m[2]); dias++; }
    return {
      conta: m1 ? m1[1] : '', titular: m1 ? m1[2].trim() : '', num, data: dap ? parseData(dap) : '',
      anterior: ant ? parseNum(ant) : null, posicao: parseData(br[1]), bruto: parseNum(br[2]),
      liquido: li ? parseNum(li[2]) : null, rendimento: round2(rend), dias,
    };
  }

  // ---- Impostos (identificados pelo nome no contas a pagar do Teknisa) e faturamento
  const IMPOSTOS = ['PIS', 'COFINS', 'ICMS', 'IRPJ', 'CSLL', 'ISS', 'IRRF', 'DAS'];
  const ENCARGOS = ['FGTS', 'INSS'];
  function classificaImposto(t) {
    const casa = (x) => {
      if (/simples nacional|^das\s*($|[-–(\/:]|parc|\d)|\bdas (parc|\d)/.test(x)) return 'DAS';   // "das" sozinho é só a palavra (ex.: Distribuidora das Américas)
      if (/\bfgts\b/.test(x)) return 'FGTS';
      if (/\binss\b/.test(x)) return 'INSS';
      if (/\bcofins\b/.test(x)) return 'COFINS';
      if (/\bpis\b/.test(x)) return 'PIS';
      if (/\bicms\b/.test(x)) return 'ICMS';
      if (/\birpj\b/.test(x)) return 'IRPJ';
      if (/\bcsll\b/.test(x)) return 'CSLL';
      if (/\bissqn?\b/.test(x)) return 'ISS';
      if (/\birrf\b/.test(x)) return 'IRRF';
      return null;
    };
    return casa(norm(t.fornecedor)) || casa(norm(t.descricao));   // o nome do fornecedor manda; a descrição só ajuda
  }
  const mesDe = (iso, modo) => {                       // modo 'comp' = competência (mês anterior ao vencimento)
    let a = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
    if (modo === 'comp') { m -= 1; if (m === 0) { m = 12; a -= 1; } }
    return { a, m };
  };
  function impostosAno(S, ano, modo) {                 // -> { [empresa_cod]: { cats: {PIS:[12 meses]}, total:[12], encargos:[12], tributos:[12] } }
    const out = {};
    (S.titulos || []).forEach((t) => {
      const cat = classificaImposto(t);
      if (!cat) return;
      const { a, m } = mesDe(t.vencimento, modo);
      if (a !== ano) return;
      const e = (out[t.empresa_cod] = out[t.empresa_cod] || { cats: {}, tributos: Array(12).fill(0), encargos: Array(12).fill(0) });
      const v = (e.cats[cat] = e.cats[cat] || Array(12).fill(0));
      v[m - 1] = round2(v[m - 1] + t.valor);
      const alvo = ENCARGOS.includes(cat) ? e.encargos : e.tributos;
      alvo[m - 1] = round2(alvo[m - 1] + t.valor);
    });
    return out;
  }
  function faturamentoAno(S, ano, unidadeDe) {         // faturamento = títulos a receber (recebidos ou não) por mês de vencimento
    const out = {};
    (S.receber || []).forEach((t) => {
      if (Number(t.vencimento.slice(0, 4)) !== ano) return;
      const u = unidadeDe(t), m = Number(t.vencimento.slice(5, 7));
      const v = (out[u] = out[u] || Array(12).fill(0));
      v[m - 1] = round2(v[m - 1] + t.valor);
    });
    return out;
  }

  // ---- DRE mensal (mesma lógica da aba DRE da planilha)
  function dreMes(p) {            // p: receita, impostos, encargos, custos, folha, despesas, invest, financ, presumido (true = Lucro Presumido)
    const n = (x) => Number(x) || 0;
    const receita = n(p.receita), impostos = n(p.impostos), custos = n(p.custos), despesas = n(p.despesas);
    const salarios = n(p.folha) + n(p.encargos) - despesas;   // na planilha, as despesas adm saem da folha
    const rl = receita - impostos, lb = rl - custos - salarios, lo = lb - despesas;
    const lair = lo + n(p.invest) - n(p.financ);
    let irpj = 0, csll = 0;
    if (p.presumido) {
      const base = receita * 0.08;
      irpj = base > 20000 ? base * 0.15 + (base - 20000) * 0.1 : base * 0.15;
      csll = receita * 0.12 * 0.09;
    }
    const r = round2;
    return { receita: r(receita), impostos: r(impostos), rl: r(rl), custos: r(custos), salarios: r(salarios), lb: r(lb), despesas: r(despesas),
      lo: r(lo), invest: r(n(p.invest)), financ: r(n(p.financ)), lair: r(lair), irpj: r(irpj), csll: r(csll), resultado: r(lair - irpj - csll) };
  }
  function somaDre(a, b) {
    const o = {};
    Object.keys(a).forEach((k) => { o[k] = round2(a[k] + b[k]); });
    return o;
  }

  // ---- Importar só o relatório do dia (sem duplicar) e ler texto colado / .txt / .csv
  const chaveTitulo = (t) => [t.empresa_cod, t.vencimento, round2(t.valor).toFixed(2), norm(t.fornecedor)].join('|');
  function mesclaPagar(existentes, linhas) {      // existentes: títulos a pagar já gravados (com id); linhas: lidas do relatório
    const mapa = {};
    existentes.forEach((t) => { (mapa[chaveTitulo(t)] = mapa[chaveTitulo(t)] || []).push(t); });
    const novos = [], baixar = [];
    let iguais = 0;
    linhas.forEach((l) => {
      const b = mapa[chaveTitulo(l)];
      if (b && b.length) {
        const ex = b.shift();
        if (l.baixa && !ex.baixa) baixar.push({ id: ex.id, baixa: l.baixa }); else iguais++;
      } else novos.push(l);
    });
    return { novos, baixar, iguais };
  }
  function textoParaLinhas(txt) {
    const linhas = String(txt || '').replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '');
    if (!linhas.length) throw new Error('O texto está vazio.');
    const sep = linhas.some((l) => l.includes('\t')) ? '\t' : linhas.some((l) => l.includes(';')) ? ';' : ',';
    return linhas.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, '')));
  }
  const CAB_PAGAR = ['Vencimento', 'Fornecedor', 'Valor R$', 'Código Empresa', 'Baixa', 'Nota Fiscal', 'UAN', 'Parcela', 'Descrição'];
  function parseTexto(txt) {                      // aceita com ou sem a linha de títulos das colunas
    const rows = textoParaLinhas(txt);
    try { return parseRelatorio(rows); }
    catch (e) {
      const r = parseRelatorio([CAB_PAGAR, ...rows]);   // sem cabeçalho: usa a ordem do relatório de Títulos a Pagar
      return r;
    }
  }

  // ---------------------------------------------------------------- Custos mensais
  const FORN_PADRAO = {
    gas: ['SUPERGASBRAS ENERGIA'], lixo: ['COLETA INDUSTRIAL FIMAVAN'],
    ceasaBRG: ['MERCADINHO IRIS', 'PRO ATIVA ALIMENTOS', 'P.R. NETTO IND. COM DE ALIMENTOS'],
    ceasaORION: ['J. F. A. DA SILVA DISTRIBUIDORA', 'H D DE SOUZA COSTA DISTRIBUIDORA'],
  };
  function normForn(s) { return norm(s).replace(/[^a-z0-9]+/g, ' ').trim(); }
  function casaForn(nome, lista) {
    const n = ' ' + normForn(nome) + ' ';
    return (lista || []).some((f) => { const k = normForn(f); return k && n.indexOf(' ' + k + ' ') >= 0 || (k && n.indexOf(k) >= 0); });
  }
  /** soma por mês (12 posições) dos títulos a pagar cujo fornecedor casa com a lista */
  function custoFornMes(titulos, lista, ano, modo) {
    const r = Array(12).fill(0);
    (titulos || []).forEach((t) => {
      if (!t.vencimento || !casaForn(t.fornecedor, lista)) return;
      let a = Number(t.vencimento.slice(0, 4)), m = Number(t.vencimento.slice(5, 7));
      if (modo === 'comp') { m -= 1; if (m < 1) { m = 12; a -= 1; } }
      if (a === ano) r[m - 1] += Number(t.valor) || 0;
    });
    return r.map(round2);
  }
  function porRefeicao(custo, refeicoes) { return refeicoes > 0 ? round2(custo / refeicoes) : 0; }
  function consumoLinha(l) {   // luz e água: valor por kWh / m³
    const q = Number(l.qtd) || 0, v = Number(l.valor) || 0;
    return { ...l, unit: q > 0 ? Math.round((v / q) * 10000) / 10000 : 0, porDia: Number(l.dias) > 0 ? round2(v / Number(l.dias)) : 0 };
  }
  function combustivel(rows) {
    const o = (rows || []).filter((r) => r.data).slice().sort((a, b) => (a.data < b.data ? -1 : 1));
    return o.map((r, i) => {
      const lit = Number(r.litros) || 0, pr = Number(r.preco) || 0, km = Number(r.km) || 0;
      const dif = i > 0 && km > 0 && Number(o[i - 1].km) > 0 ? km - Number(o[i - 1].km) : 0;
      const total = round2(lit * pr);
      return { ...r, total, dif, kml: dif > 0 && lit > 0 ? Math.round((dif / lit) * 100) / 100 : 0, rskm: dif > 0 ? Math.round((total / dif) * 10000) / 10000 : 0 };
    });
  }
  function mediaRsKm(calc) {
    const v = (calc || []).map((x) => x.rskm).filter((x) => x > 0);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
  }
  function manutencao(r, par, media) {
    const p = (par.unid || {})[r.unidade] || { dist: 0, pedagio: 0 };
    const mo = (par.mo || []).find((x) => x.nome === r.tipoMO);
    const dias = Number(r.dias) || 0;
    const moV = mo ? round2((Number(mo.salario) || 0) / 30 * dias) : 0;
    const desl = p.dist > 0 ? round2(Number(p.dist) * media + Number(p.pedagio || 0)) : 0;
    const man = Number(r.valor) || 0;
    return { mo: moV, desl, man, total: round2(moV + man + desl) };
  }

  // ---------------------------------------------------------------- Empréstimo (tabela Price com juros por dias corridos, como a aba AR)
  function addMeses(iso, n) {            // EDATE
    const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)) - 1, d = Number(iso.slice(8, 10));
    const t = new Date(Date.UTC(y, m + n, 1)), ult = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(d, ult));
    return t.toISOString().slice(0, 10);
  }
  function diaUtilApos(iso) {            // WORKDAY(data-1, 1): a própria data se for dia útil (seg a sex), senão a segunda
    const d = new Date(iso + 'T00:00:00Z'); const w = d.getUTCDay();
    if (w === 6) d.setUTCDate(d.getUTCDate() + 2); else if (w === 0) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  function emprestimo(p) {
    const V = Number(p.valor) || 0, taxa = (Number(p.taxa) || 0) / 100, n = Math.max(0, Math.floor(Number(p.parcelas) || 0)), d0 = p.data;
    if (!V || !n || !d0) return { parcelas: [], valorParcela: 0, totalJuros: 0, liquido: V, totalPago: 0 };
    const venc = [], fat = []; let ant = d0, acum = 0, soma = 0;
    for (let i = 1; i <= n; i++) {
      const v = diaUtilApos(addMeses(d0, i)); const dias = Math.round((new Date(v + 'T00:00:00Z') - new Date(ant + 'T00:00:00Z')) / 86400000);
      const f = Math.pow(1 + taxa, dias / 30) - 1; acum = i === 1 ? 1 / (1 + f) : acum / (1 + f); soma += acum; venc.push([v, dias]); fat.push(f); ant = v;
    }
    const parc = V / soma; let saldo = V; const out = [];
    for (let i = 0; i < n; i++) {
      const juros = saldo * fat[i], amort = i === n - 1 ? saldo : round2(parc - juros), fim = round2(saldo - amort);
      out.push({ n: i + 1, venc: venc[i][0], dias: venc[i][1], fat: fat[i], saldoIni: round2(saldo), juros: round2(juros), amort: round2(amort), parcela: round2(parc), saldoFin: fim });
      saldo = fim;
    }
    const liq = round2(V - (Number(p.iof) || 0) - (Number(p.tac) || 0) - (Number(p.seguro) || 0));
    return { parcelas: out, valorParcela: round2(parc), totalJuros: round2(out.reduce((s, x) => s + x.juros, 0)), liquido: liq, totalPago: round2(out.reduce((s, x) => s + x.parcela, 0)) };
  }
  function jurosEmpMes(itens, ano) {       // { DBSB:[12], '3AB':[12] } juros por mês de vencimento da parcela
    const o = { DBSB: Array(12).fill(0), '3AB': Array(12).fill(0) };
    (itens || []).forEach((e) => {
      const g = e.empresa === 'DBSB' ? 'DBSB' : '3AB';
      emprestimo(e).parcelas.forEach((x) => { if (Number(x.venc.slice(0, 4)) === ano) o[g][Number(x.venc.slice(5, 7)) - 1] = round2(o[g][Number(x.venc.slice(5, 7)) - 1] + x.juros); });
    });
    return o;
  }

  // ---------------------------------------------------------------- Tarifas bancárias
  const TARIFAS = ['TARIFA PIX', 'DÉB.RATEIO ADM.FINANCEIRA', 'DEB.PARCELAS SUBSC./INTEGR', 'DÉBITO PACOTE SERVIÇOS', 'TARIFA DE COBRANCA', 'ENCARGOS EMPREST C/C', 'IOF S/EMPREST C/C', 'TAR PG SALARIO IB/CNB', 'TED', 'JUROS CONTA GARANTIDA'];
  function classificaTarifa(hist) {
    const h = norm(hist);
    if (/tarifa pix/.test(h)) return TARIFAS[0];
    if (/rateio adm/.test(h)) return TARIFAS[1];
    if (/parcelas subsc/.test(h)) return TARIFAS[2];
    if (/pacote/.test(h)) return TARIFAS[3];
    if (/tarifa cobranca/.test(h)) return TARIFAS[4];
    if (/encargos/.test(h)) return TARIFAS[5];
    if (/\biof\b/.test(h)) return TARIFAS[6];
    if (/tarifa pagamento salario|tar pg salario/.test(h)) return TARIFAS[7];
    if (/juros conta garantida/.test(h)) return TARIFAS[9];
    return null;
  }
  function tarifasAno(tar, ano, grupoDe) {  // tar = {ano:{conta:{tarifa:{mes:valor}}}} -> { DBSB:[12], '3AB':[12] }
    const o = { DBSB: Array(12).fill(0), '3AB': Array(12).fill(0) };
    Object.entries(((tar || {})[ano]) || {}).forEach(([conta, ts]) => {
      const g = grupoDe(conta);
      Object.values(ts || {}).forEach((ms) => Object.entries(ms || {}).forEach(([m, v]) => { o[g][Number(m) - 1] = round2(o[g][Number(m) - 1] + (Number(v) || 0)); }));
    });
    return o;
  }
  function lanchoneteAno(S, ano, nomes, unidadeDe) {   // faturamento (a receber) de clientes que casam com a lista, por unidade
    const out = {};
    if (!(nomes || []).length) return out;
    (S.receber || []).forEach((t) => {
      if (Number(t.vencimento.slice(0, 4)) !== ano || !casaForn(t.cliente, nomes)) return;
      const u = unidadeDe(t), m = Number(t.vencimento.slice(5, 7));
      const v = (out[u] = out[u] || Array(12).fill(0)); v[m - 1] = round2(v[m - 1] + t.valor);
    });
    return out;
  }

  root.Fin = {
    SEMANA, round2, addDias, diaSemana, hojeISO, fmtData, fmtDiaMes, diasEntre, brl, norm, parseNum, parseData,
    parseRelatorio, resumePagar, resumeReceber, cpPorDia, totalSaldos, dataSaldo, fluxo, topFornecedores, topClientes,
    alertas, periodos, abertosRec, agoraLocal, fmtQuando, ultimaAtualizacao, aliqIR, simulaAplic, resumoAplic, parseExtrato, parseAplicPdf, IMPOSTOS, ENCARGOS, classificaImposto, impostosAno, faturamentoAno, dreMes, somaDre, chaveTitulo, mesclaPagar, parseTexto, FORN_PADRAO, normForn, casaForn, custoFornMes, porRefeicao, consumoLinha, combustivel, mediaRsKm, manutencao, addMeses, diaUtilApos, emprestimo, jurosEmpMes, TARIFAS, classificaTarifa, tarifasAno, lanchoneteAno,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Fin;
})(typeof window !== 'undefined' ? window : globalThis);
