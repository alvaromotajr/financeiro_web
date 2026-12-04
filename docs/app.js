/* SISTEMA FINANCEIRO - telas. As regras de cálculo ficam em logic.js. */
(function () {
  'use strict';
  const VERSAO = 'v0.1.0';
  const F = window.Fin;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COR = ['#1F4E79', '#D9822B', '#2E8B6E', '#7A5195'];

  let db, auth, user = null, pagina = 'inicio', bootstrapping = false;
  let S = vazio();
  let pendentes = [];                 // relatórios lidos, ainda não gravados
  let receberPend = null;             // relatório a receber lido
  let filtro = { ini: F.hojeISO(), fim: F.addDias(F.hojeISO(), 30) };
  let diaSel = null;
  let draftSaldos = null, draftEntradas = null, draftEmpresas = null, draftAjustes = {};
  let usuarios = [];

  function vazio() {
    return { empresas: [], titulos: [], ajustes: {}, saldos: [], entradas: [], config: {}, imports: [] };
  }

  // ---------------------------------------------------------------- avisos
  function toast(msg, erro) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'on' + (erro ? ' erro' : '');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.className = ''; }, erro ? 6000 : 3000);
  }
  const erroMsg = (e) => (e && e.code === 'permission-denied' ? 'Sem permissão para essa ação.' : (e && e.message) || String(e));

  // ---------------------------------------------------------------- banco
  const emailDe = (u) => {
    u = String(u || '').trim().toLowerCase();
    return u.includes('@') ? u : u.replace(/[^a-z0-9._-]/g, '') + '@financeiro.app';
  };
  async function lista(col, query) {
    const ref = query ? query(db.collection(col)) : db.collection(col);
    const snap = await ref.get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
  async function lotes(ops) {            // ops: [{tipo:'set'|'del', ref, data}]
    for (let i = 0; i < ops.length; i += 400) {
      const b = db.batch();
      ops.slice(i, i + 400).forEach((o) => (o.tipo === 'del' ? b.delete(o.ref) : b.set(o.ref, o.data)));
      await b.commit();
    }
  }
  async function substitui(col, linhas) {   // apaga tudo da coleção e grava de novo
    const atuais = await lista(col);
    const ops = atuais.map((a) => ({ tipo: 'del', ref: db.collection(col).doc(a.id) }));
    linhas.forEach((l) => ops.push({ tipo: 'set', ref: db.collection(col).doc(), data: l }));
    await lotes(ops);
  }

  async function carrega() {
    const corte = F.addDias(F.hojeISO(), -90);
    const [empresas, titulos, ajustes, saldos, entradas, config, imports] = await Promise.all([
      lista('empresas'),
      lista('titulos', (c) => c.where('vencimento', '>=', corte)),
      lista('ajustes'), lista('saldos'), lista('entradas'), lista('config'),
      lista('imports', (c) => c.orderBy('quando', 'desc').limit(30)),
    ]);
    S.empresas = empresas.sort((a, b) => (a.codigo < b.codigo ? -1 : 1));
    S.titulos = titulos;
    S.ajustes = Object.fromEntries(ajustes.map((a) => [a.id, { estimativa: a.estimativa || 0, pag_adiant: a.pag_adiant || 0 }]));
    S.saldos = saldos.sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
    S.entradas = entradas.sort((a, b) => (a.dia < b.dia ? -1 : 1));
    S.config = Object.fromEntries(config.map((c) => [c.id, c.valor]));
    S.imports = imports;
    draftSaldos = draftEntradas = draftEmpresas = null;
    draftAjustes = {};
  }

  async function semente() {
    const ops = [];
    [['01', 'DBSB'], ['02', '3AB M e F']].forEach(([codigo, nome]) =>
      ops.push({ tipo: 'set', ref: db.collection('empresas').doc(codigo), data: { codigo, nome } }));
    [['DBSB SICOOB', '4273 | 123.645-8', 32694.9], ['3AB M SICOOB', '4273 | 123.661-0', 6428.86],
      ['3AB F SICOOB', '4273 | 127.820-7', 6918.53], ['DBSB ITAÚ', '0077 | 98.215-5', 352.26],
      ['3AB M ITAÚ', '0077 | 98.247-8', 162.05], ['DBSB BB', '1744-2 | 24820-7', 0]].forEach(([banco, conta, valor], i) =>
      ops.push({ tipo: 'set', ref: db.collection('saldos').doc(), data: { banco, conta, valor, ordem: i } }));
    [['2026-12-04', 'COOP', 6000], ['2026-12-06', 'ORION', 50000], ['2026-12-10', 'BRG', 250000],
      ['2026-12-22', 'ORION', 50000], ['2026-12-28', 'BRG', 250000]].forEach(([dia, descricao, valor]) =>
      ops.push({ tipo: 'set', ref: db.collection('entradas').doc(), data: { dia, descricao, valor, origem: 'manual' } }));
    [['2026-12-04', 9500, 80000], ['2026-12-10', 9500, 0], ['2026-12-11', 8000, 0]].forEach(([dia, estimativa, pag_adiant]) =>
      ops.push({ tipo: 'set', ref: db.collection('ajustes').doc(dia), data: { estimativa, pag_adiant } }));
    ops.push({ tipo: 'set', ref: db.collection('config').doc('data_saldo'), data: { valor: '2026-11-30' } });
    await lotes(ops);
  }

  // ---------------------------------------------------------------- acesso
  function iniciaAuth() {
    firebase.initializeApp(FIREBASE_CONFIG);
    auth = firebase.auth();
    db = firebase.firestore();
    auth.onAuthStateChanged(async (u) => {
      if (bootstrapping) return;
      if (!u) { user = null; telaLogin(); return; }
      await entra(u);
    });
  }

  async function entra(u) {
    try {
      const d = await db.collection('usuarios').doc(u.uid).get();
      if (!d.exists) { telaSemPermissao(); return; }
      user = { uid: u.uid, ...d.data() };
      await carrega();
      if (user.perfil !== 'admin') pagina = 'diretor';
      desenha();
    } catch (e) {
      $('#app').innerHTML = `<div class="login"><div class="card"><h2>Não consegui abrir os dados</h2><p class="erro-txt">${esc(erroMsg(e))}</p>
        <button class="btn" data-act="sair">Sair</button></div></div>`;
    }
  }

  function telaLogin(primeiro, msg) {
    $('#app').innerHTML = `<div class="login"><div class="card">
      <h1 class="titulo" style="font-size:18px">Sistema Financeiro</h1>
      <form id="f-login" class="form" style="flex-direction:column;align-items:stretch">
        <label>Usuário<input name="u" autocomplete="username" required></label>
        <label>Senha${primeiro ? ' (mínimo 6 caracteres)' : ''}<input name="s" type="password" autocomplete="${primeiro ? 'new-password' : 'current-password'}" required></label>
        <button class="btn pri" type="submit">${primeiro ? 'Criar administrador' : 'Entrar'}</button>
      </form>
      <p class="erro-txt" id="msg">${esc(msg || '')}</p>
      <a href="#" data-act="${primeiro ? 'ir-login' : 'ir-primeiro'}" class="nota">${primeiro ? 'Voltar ao login' : 'Primeiro acesso do sistema'}</a>
      <p class="nota">${VERSAO}</p></div></div>`;
    $('#f-login').onsubmit = async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const usuario = String(f.get('u')).trim(), senha = String(f.get('s'));
      $('#msg').textContent = '';
      try {
        if (primeiro) await primeiroAcesso(usuario, senha);
        else await auth.signInWithEmailAndPassword(emailDe(usuario), senha);
      } catch (e) {
        const m = { 'auth/invalid-credential': 'Usuário ou senha incorretos.', 'auth/wrong-password': 'Usuário ou senha incorretos.',
          'auth/user-not-found': 'Usuário ou senha incorretos.', 'auth/weak-password': 'A senha precisa ter pelo menos 6 caracteres.',
          'auth/email-already-in-use': 'Esse usuário já existe.' }[e.code];
        $('#msg').textContent = m || erroMsg(e);
      }
    };
  }

  async function primeiroAcesso(usuario, senha) {
    bootstrapping = true;
    try {
      const cred = await auth.createUserWithEmailAndPassword(emailDe(usuario), senha);
      try {
        await db.collection('usuarios').doc(cred.user.uid).set({ usuario, perfil: 'admin' });
      } catch (e) {
        await cred.user.delete();
        throw new Error('Já existe um administrador. Peça a ele para criar o seu usuário.');
      }
      await db.collection('config').doc('admin').set({ valor: cred.user.uid });
      await semente();
      bootstrapping = false;
      await entra(cred.user);
    } finally { bootstrapping = false; }
  }

  function telaSemPermissao() {
    $('#app').innerHTML = `<div class="login"><div class="card"><h2>Sem permissão</h2>
      <p>Esse usuário ainda não foi liberado. Peça ao administrador.</p><button class="btn" data-act="sair">Sair</button></div></div>`;
  }

  // ---------------------------------------------------------------- estrutura
  const PAGINAS = [['inicio', 'Início'], ['contas', 'Contas a pagar'], ['saldos', 'Saldos e fluxo de caixa'],
    ['diretor', 'Painel do diretor'], ['cadastros', 'Cadastros']];

  function desenha() {
    const admin = user.perfil === 'admin';
    const itens = PAGINAS.filter(([k]) => admin || k === 'diretor');
    $('#app').innerHTML = `<div class="layout">
      <nav class="menu" aria-label="Menu principal">
        <div class="marca"><b>SISTEMA FINANCEIRO</b><span>${esc(S.empresas.map((e) => e.nome).join(' · '))}</span></div>
        ${itens.map(([k, n]) => `<a data-act="ir" data-p="${k}" class="${k === pagina ? 'ativo' : ''}">${n}</a>`).join('')}
        <div class="rodape"><span>Usuário: <b>${esc(user.usuario)}</b></span><button data-act="sair">Sair</button><span class="versao">${VERSAO}</span></div>
      </nav>
      <main id="pg"></main></div>`;
    pg();
  }

  function pg() {
    const fn = { inicio: pInicio, contas: pContas, saldos: pSaldos, diretor: pDiretor, cadastros: pCadastros }[pagina];
    $('#pg').innerHTML = fn();
    if (pagina === 'contas') recalcContas();
  }

  const titulo = (t, sub) => `<h1 class="titulo">${t}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}`;
  const alertasHtml = (l) => l.map(([t, x]) => `<div class="alerta ${t}"><b>${{ erro: 'ATENÇÃO', aviso: 'AVISO', info: 'INFO', ok: 'OK' }[t]}</b><span>${esc(x)}</span></div>`).join('');
  const kpi = (r, v, d, neg) => `<div class="card kpi"><div class="rot">${r}</div><div class="val ${neg ? 'neg' : ''}">${v}</div><div class="dica">${d || ''}</div></div>`;

  // ---------------------------------------------------------------- gráficos
  function graficoEmpilhado(dias, nomes) {
    const max = Math.max(1, ...dias.map((d) => d.total));
    const col = dias.map((d) => `<div class="col" title="${F.fmtDiaMes(d.dia)}: ${esc(F.brl(d.total))}">` +
      nomes.slice().reverse().map((n, i) => { const k = nomes.length - 1 - i; return `<div style="height:${Math.round((d.valores[n] || 0) / max * 180)}px;background:${COR[k % 4]}"></div>`; }).join('') + '</div>').join('');
    return `<div class="legenda">${nomes.map((n, i) => `<span><i style="background:${COR[i % 4]}"></i>${esc(n)}</span>`).join('')}</div>
      <div class="graf">${col}</div><div class="eixo">${dias.map((d) => `<span>${d.dia.slice(8)}</span>`).join('')}</div>`;
  }
  function graficoSaldo(f) {
    if (!f.length) return '';
    const mp = Math.max(1, ...f.map((x) => Math.max(x.saldo, 0))), mn = Math.max(1, ...f.map((x) => Math.max(-x.saldo, 0)));
    const alto = Math.round(mp / (mp + mn) * 220), baixo = 220 - alto;
    const col = f.map((x) => `<div class="col" title="${F.fmtDiaMes(x.dia)}: ${esc(F.brl(x.saldo))}">
      <div style="height:${alto}px;display:flex;align-items:flex-end"><div style="width:100%;height:${x.saldo > 0 ? Math.round(x.saldo / mp * alto) : 0}px;background:${COR[0]}"></div></div>
      <div style="height:${baixo}px"><div style="width:100%;height:${x.saldo < 0 ? Math.round(-x.saldo / mn * baixo) : 0}px;background:${COR[1]}"></div></div></div>`).join('');
    return `<div class="legenda"><span><i style="background:${COR[0]}"></i>Positivo</span><span><i style="background:${COR[1]}"></i>Negativo</span></div>
      <div class="graf saldo">${col}</div><div class="eixo">${f.map((x) => `<span>${x.dia.slice(8)}</span>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------- Início
  function resumoKpis() {
    const ab = S.titulos.filter((t) => !t.baixa), hoje = F.hojeISO(), f = F.fluxo(S);
    const soma = (ls) => F.round2(ls.reduce((s, t) => s + t.valor, 0));
    const prox = ab.filter((t) => t.vencimento >= hoje && t.vencimento <= F.addDias(hoje, 6));
    const menor = f.length ? Math.min(...f.map((x) => x.saldo)) : 0;
    return { ab, soma, prox, menor, f, hoje };
  }

  function pInicio() {
    const { ab, soma, prox, menor, hoje } = resumoKpis();
    const nomes = S.empresas.map((e) => e.nome);
    const dias = F.cpPorDia(S, hoje, F.addDias(hoje, 13));
    const forn = F.topFornecedores(S);
    return titulo('Painel inicial', 'Hoje é ' + F.fmtData(hoje)) +
      `<section>${alertasHtml(F.alertas(S))}</section>
      <section class="kpis">
        ${kpi(`Saldo em bancos (${F.fmtData(F.dataSaldo(S))})`, F.brl(F.totalSaldos(S)), `${S.saldos.length} contas`)}
        ${kpi('A pagar (em aberto)', F.brl(soma(ab)), `${ab.length} títulos`)}
        ${kpi('A pagar nos próx. 7 dias', F.brl(soma(prox)), `${prox.length} títulos`)}
        ${kpi('Menor saldo projetado', F.brl(menor), '', menor < 0)}
      </section>
      <div class="linhas">
        <section class="card" style="flex:2 1 460px"><h2>Contas a pagar por dia (próximos 14 dias)</h2>${dias.length ? graficoEmpilhado(dias, nomes) : '<p class="nota">Sem títulos em aberto nesse período. Importe o relatório em Contas a pagar.</p>'}</section>
        <section class="card" style="flex:1 1 300px"><h2>Maiores fornecedores em aberto</h2>
          ${forn.map((f) => `<div class="forn"><span>${esc(f.fornecedor)}</span><span>${F.brl(f.valor)}</span></div>`).join('') || '<p class="nota">Nada em aberto.</p>'}</section>
      </div>`;
  }

  // ---------------------------------------------------------------- Contas a pagar
  function pContas() {
    const prev = pendentes.map((p) => {
      if (p.erro) return `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: ${esc(p.erro)}</span></div>`;
      if (p.rel.tipo !== 'pagar') return `<div class="alerta aviso"><b>AVISO</b><span>${esc(p.nome)} é de Títulos a Receber. Importe esse na tela Saldos e fluxo de caixa.</span></div>`;
      return p.resumo.map((r) => r.empresa
        ? `<div class="alerta ok"><b>LIDO</b><span>${esc(p.nome)} → ${esc(r.empresa)} (código ${r.codigo}): ${r.lidos} títulos, ${r.abertos} em aberto (${F.brl(r.total_aberto)}), ${r.baixados} já baixados (${F.brl(r.total_baixado)}). Vencimentos de ${F.fmtData(r.venc_min)} a ${F.fmtData(r.venc_max)}.</span></div>`
        : `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: código de empresa ${esc(r.codigo)} não cadastrado (${r.lidos} títulos). Cadastre em Cadastros e envie de novo.</span></div>`).join('')
        + (p.rel.invalidas ? `<div class="alerta aviso"><b>AVISO</b><span>${esc(p.nome)}: ${p.rel.invalidas} linhas inválidas foram ignoradas.</span></div>` : '');
    }).join('');
    const podeGravar = pendentes.some((p) => !p.erro && p.rel.tipo === 'pagar' && p.resumo.some((r) => r.empresa));

    const nomes = S.empresas.map((e) => e.nome);
    const dias = F.cpPorDia(S, filtro.ini, filtro.fim);
    const linhas = dias.map((d) => {
      const aj = draftAjustes[d.dia] || S.ajustes[d.dia] || {};
      const sem = F.diaSemana(d.dia);
      return `<tr class="${sem === 'sáb' || sem === 'dom' ? 'fds' : ''}" data-dia="${d.dia}" data-base="${d.total}">
        <td>${F.fmtData(d.dia)} <small>${sem} · ${d.n} títulos</small></td>
        ${nomes.map((n) => `<td>${d.valores[n] ? F.brl(d.valores[n]) : '—'}</td>`).join('')}
        <td><input data-aj="${d.dia}" data-c="estimativa" inputmode="decimal" value="${aj.estimativa ? String(aj.estimativa).replace('.', ',') : ''}" aria-label="Estimativa ${F.fmtData(d.dia)}"></td>
        <td><input data-aj="${d.dia}" data-c="pag_adiant" inputmode="decimal" value="${aj.pag_adiant ? String(aj.pag_adiant).replace('.', ',') : ''}" aria-label="Pagamento ou adiantamento ${F.fmtData(d.dia)}"></td>
        <td><b data-tot="${d.dia}"></b></td></tr>`;
    }).join('');
    if (!diaSel || !dias.some((d) => d.dia === diaSel)) diaSel = dias.length ? dias[0].dia : null;
    const detalhe = diaSel ? S.titulos.filter((t) => !t.baixa && t.vencimento === diaSel) : [];
    const nomeEmp = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));

    return titulo('Contas a pagar') + `
      <section class="card"><h2>1. Importar relatório do Teknisa</h2>
        <label class="soltar" style="cursor:pointer"><b>Escolha os relatórios "Títulos a Pagar/Pagos" (Excel)</b>
          <span class="nota">Pode marcar todos de uma vez, um por empresa. O sistema reconhece a empresa pelo código.</span>
          <span class="btn pri" style="display:inline-flex;align-items:center;margin-top:8px">Escolher arquivos</span>
          <input type="file" id="arq-pagar" accept=".xlsx,.xlsm" multiple></label>
        ${prev}${podeGravar ? '<div class="acoes"><button class="btn pri" data-act="gravar-import">Gravar no sistema</button></div>' : ''}
      </section>
      <section class="card"><h2>2. Totais por dia e empresa</h2>
        <div class="form"><label>De<input type="date" id="f-ini" value="${filtro.ini}"></label><label>Até<input type="date" id="f-fim" value="${filtro.fim}"></label></div>
        ${dias.length ? `<div class="rolagem"><table><thead><tr><th>Dia</th>${nomes.map((n) => `<th>${esc(n)}</th>`).join('')}<th>Estimativa</th><th>Pag./Adiant.</th><th>Total do dia</th></tr></thead>
          <tbody>${linhas}</tbody></table></div>
          <div class="kpis">${kpi('Total do período (contas + estimativa + pag./adiant.)', '<span id="tot-per"></span>')}</div>
          <div class="acoes"><button class="btn pri" data-act="salvar-ajustes">Salvar estimativas e pagamentos</button></div>
          <p class="nota">Estimativa e Pag./Adiant. são digitados por você, como na aba CP. Fim de semana fica destacado.</p>` : '<p class="nota">Nenhum título em aberto nesse período.</p>'}
      </section>
      ${dias.length ? `<section class="card"><h2>Títulos de um dia</h2>
        <div class="form"><label>Dia<select id="f-dia">${dias.map((d) => `<option value="${d.dia}" ${d.dia === diaSel ? 'selected' : ''}>${F.fmtData(d.dia)}</option>`).join('')}</select></label></div>
        <div class="rolagem"><table><thead><tr><th>Empresa</th><th class="txt">Fornecedor</th><th>Valor</th><th class="txt">Nota fiscal</th><th class="txt">UAN</th><th class="txt">Descrição</th></tr></thead><tbody>
        ${detalhe.map((t) => `<tr><td class="txt">${esc(nomeEmp[t.empresa_cod] || t.empresa_cod)}</td><td class="txt">${esc(t.fornecedor)}</td><td>${F.brl(t.valor)}</td><td class="txt">${esc(t.nf)}</td><td class="txt">${esc(t.uan)}</td><td class="txt">${esc(t.descricao)}</td></tr>`).join('')}
        </tbody></table></div></section>` : ''}`;
  }

  function recalcContas() {
    let total = 0;
    document.querySelectorAll('tr[data-dia]').forEach((tr) => {
      const dia = tr.dataset.dia, aj = draftAjustes[dia] || S.ajustes[dia] || {};
      const t = F.round2(Number(tr.dataset.base) + (aj.estimativa || 0) + (aj.pag_adiant || 0));
      tr.querySelector('[data-tot]').textContent = F.brl(t);
      total += t;
    });
    const el = $('#tot-per');
    if (el) el.textContent = F.brl(total);
  }

  async function lerArquivos(files) {
    const out = [];
    for (const f of files) {
      try {
        const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
        const rel = F.parseRelatorio(rows);
        out.push({ nome: f.name, rel, resumo: rel.tipo === 'pagar' ? F.resumePagar(rel, S.empresas) : null });
      } catch (e) { out.push({ nome: f.name, erro: e.message || String(e) }); }
    }
    return out;
  }

  async function gravarImport() {
    let total = 0, ignorados = 0;
    const quando = new Date().toISOString().slice(0, 19);
    for (const p of pendentes) {
      if (p.erro || p.rel.tipo !== 'pagar') continue;
      for (const r of p.resumo) {
        if (!r.empresa) { ignorados += r.lidos; continue; }
        const velhos = (await lista('titulos', (c) => c.where('vencimento', '>=', r.venc_min).where('vencimento', '<=', r.venc_max)))
          .filter((t) => t.empresa_cod === r.codigo);
        const ops = velhos.map((t) => ({ tipo: 'del', ref: db.collection('titulos').doc(t.id) }));
        p.rel.linhas.filter((l) => l.empresa_cod === r.codigo).forEach((l) => ops.push({ tipo: 'set', ref: db.collection('titulos').doc(), data: l }));
        ops.push({ tipo: 'set', ref: db.collection('imports').doc(), data: { quando, usuario: user.usuario, arquivo: p.nome, empresa_cod: r.codigo, lidos: r.lidos, abertos: r.abertos, baixados: r.baixados, total_aberto: r.total_aberto, venc_min: r.venc_min, venc_max: r.venc_max } });
        await lotes(ops);
        total += r.total_aberto;
      }
    }
    pendentes = [];
    await carrega();
    pg();
    toast(`Gravado. Total em aberto importado: ${F.brl(total)}.` + (ignorados ? ` ${ignorados} títulos de empresa não cadastrada ficaram de fora.` : ''));
  }

  async function salvarAjustes() {
    const ops = Object.entries(draftAjustes).map(([dia, a]) => ({ tipo: 'set', ref: db.collection('ajustes').doc(dia), data: { estimativa: a.estimativa || 0, pag_adiant: a.pag_adiant || 0 } }));
    await lotes(ops);
    await carrega();
    pg();
    toast('Salvo.');
  }

  // ---------------------------------------------------------------- Saldos e fluxo
  function pSaldos() {
    if (!draftSaldos) draftSaldos = S.saldos.map((s) => ({ banco: s.banco, conta: s.conta, valor: s.valor }));
    if (!draftEntradas) draftEntradas = S.entradas.map((e) => ({ dia: e.dia, descricao: e.descricao, valor: e.valor, origem: e.origem || 'manual' }));
    const tot = F.round2(draftSaldos.reduce((s, x) => s + (Number(x.valor) || 0), 0));
    const f = F.fluxo(S);
    const rec = receberPend && receberPend.rel ? receberPend.rel.linhas.filter((l) => !l.recebido) : null;
    return titulo('Saldos e fluxo de caixa') + `
      <div class="linhas">
        <section class="card"><h2>Saldos bancários</h2>
          <div class="form"><label>Conferido em<input type="date" id="d-saldo" value="${F.dataSaldo(S)}"></label></div>
          <div class="rolagem"><table><thead><tr><th class="txt">Banco</th><th class="txt">Conta</th><th>Saldo</th><th></th></tr></thead><tbody>
          ${draftSaldos.map((s, i) => `<tr><td class="txt"><input class="esq" data-d="saldos" data-i="${i}" data-c="banco" value="${esc(s.banco)}"></td>
            <td class="txt"><input class="esq" data-d="saldos" data-i="${i}" data-c="conta" value="${esc(s.conta)}"></td>
            <td><input data-d="saldos" data-i="${i}" data-c="valor" inputmode="decimal" value="${String(s.valor == null ? '' : s.valor).replace('.', ',')}"></td>
            <td><button class="btn mini" data-act="del-saldo" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}
          </tbody></table></div>
          <div class="kpis">${kpi('Total bruto', `<span id="tot-saldos">${F.brl(tot)}</span>`)}</div>
          <div class="acoes"><button class="btn" data-act="add-saldo">Adicionar conta</button><button class="btn pri" data-act="salvar-saldos">Salvar saldos</button></div>
        </section>
        <section class="card"><h2>Entradas previstas</h2>
          <div class="rolagem"><table><thead><tr><th class="txt">Dia</th><th class="txt">Descrição</th><th>Valor</th><th></th></tr></thead><tbody>
          ${draftEntradas.map((e, i) => `<tr><td class="txt"><input type="date" data-d="entradas" data-i="${i}" data-c="dia" value="${esc(e.dia)}"></td>
            <td class="txt"><input class="esq" data-d="entradas" data-i="${i}" data-c="descricao" value="${esc(e.descricao)}"></td>
            <td><input data-d="entradas" data-i="${i}" data-c="valor" inputmode="decimal" value="${String(e.valor == null ? '' : e.valor).replace('.', ',')}"></td>
            <td><button class="btn mini" data-act="del-entrada" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}
          </tbody></table></div>
          <div class="acoes"><button class="btn" data-act="add-entrada">Adicionar entrada</button><button class="btn pri" data-act="salvar-entradas">Salvar entradas</button></div>
          <h2 style="margin-top:8px">Puxar do Teknisa (Títulos a Receber)</h2>
          <label class="soltar" style="cursor:pointer"><span>Escolha o relatório Títulos a Receber (Excel)</span><input type="file" id="arq-receber" accept=".xlsx,.xlsm"></label>
          ${receberPend && receberPend.erro ? `<div class="alerta erro"><b>ERRO</b><span>${esc(receberPend.erro)}</span></div>` : ''}
          ${receberPend && receberPend.rel && receberPend.rel.tipo !== 'receber' ? '<div class="alerta aviso"><b>AVISO</b><span>Esse arquivo não é de Títulos a Receber.</span></div>' : ''}
          ${rec ? `<div class="alerta ok"><b>LIDO</b><span>${rec.length} títulos a receber, somando ${F.brl(rec.reduce((s, l) => s + l.valor, 0))}.</span></div>
            <div class="acoes"><button class="btn pri" data-act="add-receber">Adicionar às entradas</button></div>
            <p class="nota">Se já digitou o mesmo valor à mão, apague a linha manual para não contar duas vezes.</p>` : ''}
        </section>
      </div>
      <section class="card"><h2>Fluxo de caixa projetado</h2>
        ${f.length ? `<div class="rolagem"><table><thead><tr><th>Dia</th><th>Entradas</th><th>Saídas</th><th>Saldo projetado</th><th class="txt">Situação</th></tr></thead><tbody>
        ${f.map((x) => `<tr><td>${F.fmtData(x.dia)} <small>${F.diaSemana(x.dia)}</small></td><td>${x.entradas ? F.brl(x.entradas) : '—'}</td><td>${x.saidas ? F.brl(x.saidas) : '—'}</td>
          <td class="${x.saldo < 0 ? 'neg' : ''}"><b>${F.brl(x.saldo)}</b></td><td class="txt"><span class="tag ${x.saldo < 0 ? 'neg' : 'ok'}">${x.saldo < 0 ? 'NEGATIVO' : 'OK'}</span></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="nota">Importe os títulos para ver a projeção.</p>'}
        <p class="nota">Saldo de partida: total dos bancos na data conferida. Saídas = contas do Teknisa + estimativas + pag./adiant.</p>
      </section>`;
  }

  async function salvarSaldos() {
    const d = $('#d-saldo').value;
    const linhas = draftSaldos.filter((s) => (s.banco || '').trim()).map((s, i) => ({ banco: s.banco.trim(), conta: s.conta || '', valor: Number(F.parseNum(s.valor)) || 0, ordem: i }));
    await substitui('saldos', linhas);
    await db.collection('config').doc('data_saldo').set({ valor: d });
    await carrega();
    pg();
    toast('Saldos salvos.');
  }
  async function salvarEntradas() {
    const linhas = draftEntradas.filter((e) => e.dia).map((e) => ({ dia: e.dia, descricao: e.descricao || '', valor: Number(F.parseNum(e.valor)) || 0, origem: e.origem || 'manual' }));
    await substitui('entradas', linhas);
    await carrega();
    pg();
    toast('Entradas salvas.');
  }

  // ---------------------------------------------------------------- Painel do diretor
  function pDiretor() {
    const { ab, soma, prox, menor, f, hoje } = resumoKpis();
    return titulo('Painel do diretor', 'Somente leitura · posição de ' + F.fmtData(hoje)) + `
      <div class="acoes" style="justify-content:flex-end"><button class="btn pri" data-act="excel">Baixar Excel enxuto</button></div>
      <section class="kpis">
        ${kpi(`Saldo em bancos (${F.fmtData(F.dataSaldo(S))})`, F.brl(F.totalSaldos(S)))}
        ${kpi('A pagar nos próx. 7 dias', F.brl(soma(prox)))}
        ${kpi('A pagar (em aberto)', F.brl(soma(ab)), `${ab.length} títulos`)}
        ${kpi('Menor saldo projetado', F.brl(menor), '', menor < 0)}
      </section>
      <section class="card"><h2>Saldo projetado por dia</h2>${f.length ? graficoSaldo(f.slice(0, 31)) : '<p class="nota">Sem projeção ainda.</p>'}</section>
      <section class="card"><h2>Pontos de atenção</h2>${alertasHtml(F.alertas(S))}</section>`;
  }

  async function exportaExcel() {
    const wb = new ExcelJS.Workbook();
    const f = F.fluxo(S), nomes = S.empresas.map((e) => e.nome);
    const cp = F.cpPorDia(S), { ab, soma } = resumoKpis();
    function aba(nome, cab, linhas, larg) {
      const ws = wb.addWorksheet(nome);
      ws.addRow(cab);
      linhas.forEach((l) => ws.addRow(l));
      ws.columns.forEach((c, i) => { c.width = larg[i] || 16; });
      ws.eachRow((row, n) => row.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: n === 1, color: n === 1 ? { argb: 'FFFFFFFF' } : undefined };
        if (n === 1) { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14324F' } }; cell.alignment = { horizontal: 'center' }; }
        else if (typeof cell.value === 'number') cell.numFmt = '#,##0.00;[Red]-#,##0.00';
      }));
    }
    aba('Resumo', ['Indicador', 'Valor'], [
      ['Saldo em bancos', F.totalSaldos(S)], ['Em aberto a pagar', soma(ab)],
      ['Menor saldo projetado', f.length ? Math.min(...f.map((x) => x.saldo)) : 0],
      ['Entradas previstas', F.round2(f.reduce((s, x) => s + x.entradas, 0))]], [34, 18]);
    aba('Fluxo por dia', ['Dia', 'Entradas', 'Contas (Teknisa)', 'Estimativa', 'Pag./Adiant.', 'Saídas', 'Saldo projetado'],
      f.map((x) => [F.fmtData(x.dia), x.entradas, x.contas, x.estimativa, x.pag_adiant, x.saidas, x.saldo]), [14]);
    aba('Contas por dia', ['Dia', ...nomes, 'Títulos'], cp.map((d) => [F.fmtData(d.dia), ...nomes.map((n) => d.valores[n] || 0), d.n]), [14]);
    aba('Alertas', ['Tipo', 'Alerta'], F.alertas(S).map(([t, x]) => [t.toUpperCase(), x]), [10, 110]);
    baixa(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      `resumo_financeiro_${F.hojeISO().replace(/-/g, '')}.xlsx`);
  }
  function baixa(blob, nome) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ---------------------------------------------------------------- Cadastros
  function pCadastros() {
    if (!draftEmpresas) draftEmpresas = S.empresas.map((e) => ({ codigo: e.codigo, nome: e.nome }));
    return titulo('Cadastros') + `
      <section class="card"><h2>Empresas (código do Teknisa)</h2>
        <div class="rolagem"><table><thead><tr><th class="txt">Código no Teknisa</th><th class="txt">Nome na planilha</th><th></th></tr></thead><tbody>
        ${draftEmpresas.map((e, i) => `<tr><td class="txt"><input class="esq" data-d="empresas" data-i="${i}" data-c="codigo" value="${esc(e.codigo)}"></td>
          <td class="txt"><input class="esq" data-d="empresas" data-i="${i}" data-c="nome" value="${esc(e.nome)}"></td>
          <td><button class="btn mini" data-act="del-empresa" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}</tbody></table></div>
        <div class="acoes"><button class="btn" data-act="add-empresa">Adicionar empresa</button><button class="btn pri" data-act="salvar-empresas">Salvar empresas</button></div>
      </section>
      <section class="card"><h2>Usuários</h2>
        <p class="nota">Perfil diretor só vê o Painel do diretor, sem alterar nada.</p>
        <div class="rolagem"><table><thead><tr><th class="txt">Usuário</th><th class="txt">Perfil</th></tr></thead><tbody>
        ${usuarios.map((u) => `<tr><td class="txt">${esc(u.usuario)}</td><td class="txt">${esc(u.perfil)}</td></tr>`).join('') || '<tr><td class="txt" colspan="2"><a href="#" data-act="ver-usuarios">Carregar lista</a></td></tr>'}</tbody></table></div>
        <form id="f-novo" class="form"><label>Novo usuário<input name="u" required></label><label>Senha (mínimo 6)<input name="s" type="password" autocomplete="new-password" required></label>
          <label>Perfil<select name="p"><option value="diretor">diretor</option><option value="admin">admin</option></select></label><button class="btn pri" type="submit">Criar usuário</button></form>
        <form id="f-senha" class="form"><label>Trocar a minha senha<input name="s" type="password" autocomplete="new-password" required></label><button class="btn" type="submit">Trocar senha</button></form>
      </section>
      <section class="card"><h2>Backup</h2><div class="acoes"><button class="btn" data-act="backup">Baixar backup dos dados</button></div></section>`;
  }

  async function criaUsuario(usuario, senha, perfil) {
    const nome = firebase.apps.find((a) => a.name === 'sec') || firebase.initializeApp(FIREBASE_CONFIG, 'sec');
    const cred = await nome.auth().createUserWithEmailAndPassword(emailDe(usuario), senha);
    await nome.auth().signOut();
    await db.collection('usuarios').doc(cred.user.uid).set({ usuario: usuario.trim().toLowerCase(), perfil });
  }

  async function backup() {
    const dados = { versao: VERSAO, quando: new Date().toISOString() };
    for (const c of ['empresas', 'titulos', 'imports', 'ajustes', 'saldos', 'entradas', 'config']) dados[c] = await lista(c);
    baixa(new Blob([JSON.stringify(dados, null, 1)], { type: 'application/json' }), `backup_financeiro_${F.hojeISO().replace(/-/g, '')}.json`);
  }

  // ---------------------------------------------------------------- eventos
  const roda = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(erroMsg(e), true); } };

  document.addEventListener('click', roda(async (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act, i = Number(el.dataset.i);
    if (el.tagName === 'A') ev.preventDefault();
    const acoes = {
      'ir': () => { pagina = el.dataset.p; desenha(); },
      'sair': () => auth.signOut(),
      'ir-login': () => telaLogin(false),
      'ir-primeiro': () => telaLogin(true),
      'gravar-import': gravarImport,
      'salvar-ajustes': salvarAjustes,
      'add-saldo': () => { draftSaldos.push({ banco: '', conta: '', valor: 0 }); pg(); },
      'del-saldo': () => { draftSaldos.splice(i, 1); pg(); },
      'salvar-saldos': salvarSaldos,
      'add-entrada': () => { draftEntradas.push({ dia: '', descricao: '', valor: 0, origem: 'manual' }); pg(); },
      'del-entrada': () => { draftEntradas.splice(i, 1); pg(); },
      'salvar-entradas': salvarEntradas,
      'add-receber': () => {
        const novas = F.entradasDoReceber(receberPend.rel);
        const dias = new Set(novas.map((n) => n.dia));
        draftEntradas = draftEntradas.filter((e) => !(e.origem === 'teknisa' && dias.has(e.dia))).concat(novas);
        receberPend = null;
        pg();
        toast(`${novas.length} entradas adicionadas. Clique em Salvar entradas para gravar.`);
      },
      'excel': exportaExcel,
      'add-empresa': () => { draftEmpresas.push({ codigo: '', nome: '' }); pg(); },
      'del-empresa': () => { draftEmpresas.splice(i, 1); pg(); },
      'salvar-empresas': async () => {
        const ok = draftEmpresas.filter((e) => e.codigo.trim() && e.nome.trim()).map((e) => ({ codigo: F.parseNum(e.codigo) != null && /^\d+$/.test(e.codigo.trim()) ? e.codigo.trim().padStart(2, '0') : e.codigo.trim(), nome: e.nome.trim() }));
        const velhos = await lista('empresas');
        await lotes(velhos.map((v) => ({ tipo: 'del', ref: db.collection('empresas').doc(v.id) })).concat(ok.map((e) => ({ tipo: 'set', ref: db.collection('empresas').doc(e.codigo), data: e }))));
        await carrega();
        desenha();
        toast('Empresas salvas.');
      },
      'ver-usuarios': async () => { usuarios = await lista('usuarios'); pg(); },
      'backup': backup,
    };
    if (acoes[act]) await acoes[act]();
  }));

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset.aj) {                                   // estimativa / pag. na tela de contas
      const dia = t.dataset.aj;
      const a = (draftAjustes[dia] = draftAjustes[dia] || { ...(S.ajustes[dia] || { estimativa: 0, pag_adiant: 0 }) });
      const v = F.parseNum(t.value);
      a[t.dataset.c] = Number.isFinite(v) && v > 0 ? v : 0;
      recalcContas();
    } else if (t.dataset.d) {                              // tabelas editáveis
      const lista_ = { saldos: draftSaldos, entradas: draftEntradas, empresas: draftEmpresas }[t.dataset.d];
      lista_[Number(t.dataset.i)][t.dataset.c] = t.value;
      if (t.dataset.d === 'saldos' && t.dataset.c === 'valor') {
        const tot = draftSaldos.reduce((s, x) => s + (Number(F.parseNum(x.valor)) || 0), 0);
        $('#tot-saldos').textContent = F.brl(tot);
      }
    }
  });

  document.addEventListener('change', roda(async (ev) => {
    const t = ev.target;
    if (t.id === 'arq-pagar') { pendentes = await lerArquivos(Array.from(t.files)); pg(); }
    else if (t.id === 'arq-receber') {
      const r = (await lerArquivos([t.files[0]]))[0];
      receberPend = r.erro ? { erro: r.erro } : { rel: r.rel };
      pg();
    } else if (t.id === 'f-ini' || t.id === 'f-fim') {
      filtro = { ini: $('#f-ini').value || filtro.ini, fim: $('#f-fim').value || filtro.fim };
      pg();
    } else if (t.id === 'f-dia') { diaSel = t.value; pg(); }
  }));

  document.addEventListener('submit', roda(async (ev) => {
    const form = ev.target;
    if (form.id === 'f-novo') {
      ev.preventDefault();
      const f = new FormData(form);
      await criaUsuario(String(f.get('u')), String(f.get('s')), String(f.get('p')));
      usuarios = await lista('usuarios');
      pg();
      toast('Usuário criado.');
    } else if (form.id === 'f-senha') {
      ev.preventDefault();
      try {
        await auth.currentUser.updatePassword(String(new FormData(form).get('s')));
        form.reset();
        toast('Senha trocada.');
      } catch (e) {
        throw new Error(e.code === 'auth/requires-recent-login' ? 'Saia e entre de novo, depois troque a senha.' : e.code === 'auth/weak-password' ? 'A senha precisa ter pelo menos 6 caracteres.' : erroMsg(e));
      }
    }
  }));

  // ---------------------------------------------------------------- início
  if (typeof FIREBASE_CONFIG === 'undefined' || /COLE_AQUI/.test(FIREBASE_CONFIG.apiKey)) {
    $('#app').innerHTML = '<div class="login"><div class="card"><h2>Falta configurar o Firebase</h2><p>Abra o arquivo <b>firebase-config.js</b> e cole a configuração do seu projeto. O passo a passo está no LEIA-ME.</p></div></div>';
  } else {
    iniciaAuth();
  }
})();
