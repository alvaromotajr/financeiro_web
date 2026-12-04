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
          vencimento: venc, cliente: txt(g(r, 'cliente')), valor, nf: txt(g(r, 'nota fiscal')),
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

  /** Entradas previstas a partir de Títulos a Receber (só o que ainda não foi recebido). */
  function entradasDoReceber(rel) {
    const soma = {};
    rel.linhas.filter((l) => !l.recebido).forEach((l) => {
      const k = l.vencimento + '|' + l.cliente;
      soma[k] = (soma[k] || 0) + l.valor;
    });
    return Object.entries(soma).map(([k, v]) => {
      const [dia, cliente] = k.split('|');
      return { dia, descricao: `${cliente} (Teknisa)`, valor: round2(v), origem: 'teknisa' };
    });
  }

  // ---------- cálculos ----------
  const abertos = (S) => S.titulos.filter((t) => !t.baixa);

  function cpPorDia(S, ini, fim) {
    const nomes = S.empresas.map((e) => e.nome);
    const cods = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));
    const mapa = {};
    abertos(S).forEach((t) => {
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
    const ultimo = ab.length ? ab.map((t) => t.vencimento).sort().pop() : ini;
    fim = fim || (ultimo > ini ? ultimo : ini);
    const cp = {}, en = {};
    ab.forEach((t) => { cp[t.vencimento] = (cp[t.vencimento] || 0) + t.valor; });
    S.entradas.forEach((e) => { en[e.dia] = (en[e.dia] || 0) + (Number(e.valor) || 0); });
    let saldo = totalSaldos(S);
    return diasEntre(ini, fim).map((dia) => {
      const aj = S.ajustes[dia] || {};
      const e = en[dia] || 0, c = cp[dia] || 0, est = aj.estimativa || 0, pag = aj.pag_adiant || 0;
      const saidas = c + est + pag;
      saldo = round2(saldo + e - saidas);
      return { dia, entradas: round2(e), contas: round2(c), estimativa: est, pag_adiant: pag, saidas: round2(saidas), saldo };
    });
  }

  function topFornecedores(S, n = 5) {
    const m = {};
    abertos(S).forEach((t) => { m[t.fornecedor] = (m[t.fornecedor] || 0) + t.valor; });
    return Object.entries(m).map(([fornecedor, valor]) => ({ fornecedor, valor: round2(valor) }))
      .sort((a, b) => b.valor - a.valor).slice(0, n);
  }

  function alertas(S, hoje) {
    hoje = hoje || hojeISO();
    const out = [];
    const f = fluxo(S);
    const neg = f.filter((x) => x.saldo < 0);
    if (neg.length) {
      const pior = neg.reduce((a, b) => (b.saldo < a.saldo ? b : a));
      out.push(['erro', `O saldo projetado fica negativo a partir de ${fmtData(neg[0].dia)}. O pior dia é ${fmtData(pior.dia)}: ${brl(pior.saldo)}.`]);
    }
    const importadas = new Set((S.imports || []).map((i) => i.empresa_cod));
    S.empresas.forEach((e) => {
      if (!importadas.has(e.codigo)) out.push(['aviso', `Ainda não importei o relatório de ${e.nome} (código ${e.codigo}).`]);
    });
    const ab = abertos(S);
    if (ab.length) {
      const soma = (ls) => round2(ls.reduce((s, t) => s + t.valor, 0));
      const amanha = addDias(hoje, 1);
      const a = ab.filter((t) => t.vencimento === amanha);
      if (a.length) out.push(['info', `Amanhã (${fmtData(amanha)}) vencem ${a.length} títulos, somando ${brl(soma(a))}.`]);
      const h = ab.filter((t) => t.vencimento === hoje);
      out.push(['info', `Hoje (${fmtData(hoje)}): ` + (h.length ? `${h.length} títulos em aberto, somando ${brl(soma(h))}.` : 'nenhum título em aberto vence hoje.')]);
      const v = ab.filter((t) => t.vencimento < hoje);
      if (v.length) out.push(['aviso', `${v.length} títulos em aberto já venceram, somando ${brl(soma(v))}.`]);
    }
    const u = (S.imports || [])[0];
    if (u) out.push(['ok', `Último import: ${u.quando.replace('T', ' ')} (${u.arquivo}).`]);
    else out.push(['aviso', 'Nenhum relatório do Teknisa foi importado ainda.']);
    return out;
  }

  root.Fin = {
    SEMANA, round2, addDias, diaSemana, hojeISO, fmtData, fmtDiaMes, diasEntre, brl, norm, parseNum, parseData,
    parseRelatorio, resumePagar, entradasDoReceber, cpPorDia, totalSaldos, dataSaldo, fluxo, topFornecedores, alertas,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Fin;
})(typeof window !== 'undefined' ? window : globalThis);
