/* SISTEMA FINANCEIRO - telas. As regras de cálculo ficam em logic.js. */
(function () {
  'use strict';
  const VERSAO = 'v1.2.0';
  const F = window.Fin;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COR = ['#1F4E79', '#D9822B', '#2E8B6E', '#7A5195'];
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

  let db, auth, user = null, pagina = 'inicio', bootstrapping = false;
  let S = vazio();
  let modoImport = 'periodo', bxSel = new Set(), bxData = '';   // modo da importação; boletos marcados para baixa; data da baixa
  let pendentes = [];                 // relatórios a pagar lidos, ainda não gravados
  let recPend = [];                   // relatórios a receber lidos, ainda não gravados (cada um com a empresa escolhida)
  let aplicPdfPend = [];              // extratos de aplicação (PDF) lidos, ainda não gravados
  let extratoPend = null;             // extrato Sicoob lido, ainda não gravado
  let filtro = { ini: F.hojeISO(), fim: F.addDias(F.hojeISO(), 30) };
  let filtroRec = { ini: F.hojeISO(), fim: F.addDias(F.hojeISO(), 30) };
  let diaSel = null, diaSelRec = null, foco = null;   // foco = filtro vindo de um clique no painel
  let draftAplic = null, draftResg = null, draftLimite = null, sim = { valor: 1000000, taxa: '13,96', dias: 30 };
  let draftSaldos = null, draftEntradas = null, draftEmpresas = null, draftAjustes = {};
  let usuarios = [];

  function vazio() {
    return { empresas: [], titulos: [], receber: [], ajustes: {}, saldos: [], entradas: [], config: {}, imports: [] };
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
      ops.slice(i, i + 400).forEach((o) => (o.tipo === 'del' ? b.delete(o.ref) : o.tipo === 'upd' ? b.update(o.ref, o.data) : b.set(o.ref, o.data)));
      await b.commit();
    }
  }
  async function substitui(col, linhas) {   // apaga tudo da coleção e grava de novo
    const atuais = await lista(col);
    const ops = atuais.map((a) => ({ tipo: 'del', ref: db.collection(col).doc(a.id) }));
    linhas.forEach((l) => ops.push({ tipo: 'set', ref: db.collection(col).doc(), data: l }));
    await lotes(ops);
  }

  // as 3 unidades (CNPJs): DBSB, 3AB M e 3AB F (no Teknisa, 3AB M e F saem juntas no código 02)
  const unidades = () => (S.config && Array.isArray(S.config.unidades) && S.config.unidades.length ? S.config.unidades : ['DBSB', '3AB M', '3AB F']);
  const prim = (x) => F.norm(x).split(' ')[0];
  const empDaUnidade = (u) => { const e = (S.empresas || []).find((x) => prim(x.nome) === prim(u)); return e ? e.codigo : ((S.empresas || [])[0] || {}).codigo; };
  const unidadeDe = (t) => t.unidade || (t.empresa_cod === empDaUnidade(unidades()[0]) ? unidades()[0] : unidades()[1] || unidades()[0]);
  const unidadeDoBanco = (banco) => { const b = F.norm(banco); return unidades().find((u) => b.startsWith(F.norm(u))) || null; };

  async function carrega() {
    const corte = [F.addDias(F.hojeISO(), -90), F.hojeISO().slice(0, 4) + '-01-01'].sort()[0];   // guarda o ano todo (impostos e faturamento)
    const [empresas, titulos, ajustes, saldos, entradas, config, imports] = await Promise.all([
      lista('empresas'),
      lista('titulos', (c) => c.where('vencimento', '>=', corte)),
      lista('ajustes'), lista('saldos'), lista('entradas'), lista('config'),
      lista('imports', (c) => c.orderBy('quando', 'desc').limit(40)),
    ]);
    S.empresas = empresas.sort((a, b) => (a.codigo < b.codigo ? -1 : 1));
    S.titulos = titulos.filter((t) => (t.tipo || 'pagar') === 'pagar');   // sem tipo = contas a pagar (v0.1)
    S.receber = titulos.filter((t) => t.tipo === 'receber');
    S.ajustes = Object.fromEntries(ajustes.map((a) => [a.id, { estimativa: a.estimativa || 0, pag_adiant: a.pag_adiant || 0 }]));
    S.saldos = saldos.sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
    S.entradas = entradas.sort((a, b) => (a.dia < b.dia ? -1 : 1));
    S.config = Object.fromEntries(config.map((c) => [c.id, c.valor]));
    S.imports = imports;
    draftSaldos = draftEntradas = draftEmpresas = draftAplic = draftResg = draftLimite = null; draftCustos = null; draftEmp = null; draftTar = null;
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
        <label>Usuário<input name="u" autocomplete="username" autocapitalize="none" autocorrect="off" required></label>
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
  const PAGINAS = [['inicio', 'Início'], ['contas', 'Contas a pagar'], ['receber', 'Contas a receber'],
    ['saldos', 'Saldos e fluxo de caixa'], ['aplic', 'Aplicações'], ['fat', 'Faturamento e impostos'], ['dre', 'DRE'], ['custos', 'Custos mensais'], ['emp', 'Empréstimos'], ['tar', 'Tarifas bancárias'], ['cbs', 'Crédito de CBS'], ['diretor', 'Painel do diretor'], ['cadastros', 'Cadastros']];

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
    const fn = { inicio: pInicio, contas: pContas, receber: pReceber, saldos: pSaldos, aplic: pAplic, fat: pFat, dre: pDre, custos: pCustos, emp: pEmprestimos, tar: pTarifas, cbs: pCbs, diretor: pDiretor, cadastros: pCadastros }[pagina];
    $('#pg').innerHTML = fn() + apagarBloco(pagina);
    if (pagina === 'contas') recalcContas();
  }

  const titulo = (t, sub) => `<h1 class="titulo">${t}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}`;
  // avisos que podem ser fechados, adiados ou minimizados (guardado só neste navegador)
  const AV = 'fin_avisos_v1';
  let avMem = {};
  const avLer = () => { try { return { ...avMem, ...JSON.parse(localStorage.getItem(AV) || '{}') }; } catch (e) { return avMem; } };
  const avGravar = (o) => { avMem = o; try { localStorage.setItem(AV, JSON.stringify(o)); } catch (e) { /* sem armazenamento */ } };
  const avChave = (t, x) => { let h = 0; const z = t + x; for (let i = 0; i < z.length; i++) h = (h * 31 + z.charCodeAt(i)) | 0; return 'a' + h; };
  function alertasHtml(l, id) {
    id = id || 'inicio';
    const est = avLer(), agora = Date.now(), min = !!est['min_' + id];
    const rot = { erro: 'ATENÇÃO', aviso: 'AVISO', info: 'INFO', ok: 'OK' };
    const vis = [], ocultos = [];
    l.forEach(([t, x, go]) => { const k = avChave(t, x); (est[k] && est[k] > agora ? ocultos : vis).push([t, x, k, go]); });
    const topo = `<div class="avtopo"><b>Avisos (${vis.length})</b><span>${ocultos.length ? `<button class="btn mini" data-act="av-mostrar" data-id="${id}">Mostrar ${ocultos.length} oculto(s)</button>` : ''}<button class="btn mini" data-act="av-min" data-id="${id}">${min ? 'Expandir' : 'Minimizar'}</button></span></div>`;
    if (min) return `<div class="avbloco">${topo}</div>`;
    return `<div class="avbloco">${topo}${vis.map(([t, x, k, go]) => `<div class="alerta ${t}"><b>${rot[t]}</b><span>${esc(x)}</span><span class="avbtn">${go && ehAdmin() ? `<button data-act="ir-foco" data-p="${go.p}" data-ini="${go.ini || ''}" data-fim="${go.fim || ''}" data-rot="${esc(go.rot || '')}" title="Ir para o local do aviso">Ver</button>` : ''}<button data-act="av-depois" data-k="${k}" title="Lembrar daqui a 2 horas">Lembrar depois</button><button data-act="av-fechar" data-k="${k}" title="Fechar até amanhã" aria-label="Fechar">✕</button></span></div>`).join('') || '<p class="nota">Nenhum aviso agora.</p>'}</div>`;
  }
  const ehAdmin = () => !!user && user.perfil === 'admin';
  const goAttr = (go) => (go && ehAdmin() ? ` data-act="ir-foco" data-p="${go.p}" data-ini="${go.ini || ''}" data-fim="${go.fim || ''}" data-rot="${esc(go.rot || '')}" role="link" tabindex="0" title="Clique para ver"` : '');
  const kpi = (r, v, d, neg, go) => `<div class="card kpi${go && ehAdmin() ? ' link' : ''}"${goAttr(go)}><div class="rot">${r}</div><div class="val ${neg ? 'neg' : ''}">${v}</div><div class="dica">${d || ''}</div></div>`;
  const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;

  /** Hoje, semana e mês de contas a pagar ou a receber, com a data da última atualização. */
  function blocoPeriodos(rotulo, lista, tipo) {
    const hoje = F.hojeISO(), p = F.periodos(lista, hoje), up = F.ultimaAtualizacao(S, tipo);
    const d = (iso) => F.fmtDiaMes(iso);
    const mes = MESES[Number(hoje.slice(5, 7)) - 1];
    const pag = tipo === 'pagar' ? 'contas' : 'receber', nm = tipo === 'pagar' ? 'Contas a pagar' : 'Contas a receber';
    const go = (x, r) => ({ p: pag, ini: x.ini, fim: x.fim, rot: `${nm}: ${r}` });
    return `<section class="bloco">
      <div class="cab"><h2>${rotulo}</h2><span class="nota">Última atualização: <b>${up ? esc(up) : 'nenhuma importação ainda'}</b></span></div>
      <div class="kpis">
        ${kpi(`Hoje · ${d(hoje)}`, F.brl(p.hoje.total), plural(p.hoje.n, 'título', 'títulos'), false, go(p.hoje, 'hoje'))}
        ${kpi(`Esta semana · ${d(p.semana.ini)} a ${d(p.semana.fim)}`, F.brl(p.semana.total), plural(p.semana.n, 'título', 'títulos'), false, go(p.semana, 'esta semana'))}
        ${kpi(`Este mês · ${mes}`, F.brl(p.mes.total), plural(p.mes.n, 'título', 'títulos'), false, go(p.mes, 'este mês'))}
      </div>
      ${p.vencidos.n ? `<p class="nota neg">${plural(p.vencidos.n, 'título em aberto já venceu', 'títulos em aberto já venceram')}: ${F.brl(p.vencidos.total)} ${ehAdmin() ? `<button class="btn mini" data-act="ir-foco" data-p="${pag}" data-ini="0000-01-01" data-fim="${F.addDias(hoje, -1)}" data-rot="${nm}: vencidos">Ver vencidos</button>` : ''}</p>` : ''}
    </section>`;
  }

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
    const menor = f.length ? Math.min(...f.map((x) => x.saldo)) : 0;
    return { ab, soma, menor, f, hoje, rec: F.abertosRec(S) };
  }

  function pInicio() {
    const { ab, soma, menor, hoje, rec } = resumoKpis();
    const nomes = S.empresas.map((e) => e.nome);
    const dias = F.cpPorDia(S, hoje, F.addDias(hoje, 13));
    const forn = F.topFornecedores(S), cli = F.topClientes(S);
    const lista = (arr, k) => arr.map((x) => `<div class="forn"><span>${esc(x[k])}</span><span>${F.brl(x.valor)}</span></div>`).join('') || '<p class="nota">Nada em aberto.</p>';
    return titulo('Painel inicial', 'Hoje é ' + F.fmtData(hoje)) +
      `<section>${alertasHtml(F.alertas(S), 'inicio')}</section>
      <section class="kpis">
        ${kpi(`Saldo em bancos (${F.fmtData(F.dataSaldo(S))})`, F.brl(F.totalSaldos(S)), `${S.saldos.length} contas`, false, { p: 'saldos' })}
        ${kpi('A pagar (em aberto)', F.brl(soma(ab)), plural(ab.length, 'título', 'títulos'), false, { p: 'contas', ini: '0000-01-01', fim: '9999-12-31', rot: 'Contas a pagar: todos em aberto' })}
        ${kpi('A receber (em aberto)', F.brl(soma(rec)), plural(rec.length, 'título', 'títulos'), false, { p: 'receber', ini: '0000-01-01', fim: '9999-12-31', rot: 'Contas a receber: todos em aberto' })}
        ${kpi('Menor saldo projetado', F.brl(menor), '', menor < 0, { p: 'saldos' })}
        ${(() => { const ra = F.resumoAplic(aplicSalva()); return kpi('Aplicações (valor atual)', F.brl(ra.atual), 'acima do limite: ' + F.brl(ra.disponivel), ra.disponivel < 0, { p: 'aplic' }); })()}
      </section>
      ${blocoPeriodos('Contas a pagar', ab, 'pagar')}
      ${blocoPeriodos('Contas a receber', rec, 'receber')}
      <div class="linhas">
        <section class="card" style="flex:2 1 460px"><h2>Contas a pagar por dia (próximos 14 dias)</h2>${dias.length ? graficoEmpilhado(dias, nomes) : '<p class="nota">Sem títulos em aberto nesse período. Importe o relatório em Contas a pagar.</p>'}</section>
        <section class="card" style="flex:1 1 300px"><h2>Maiores fornecedores em aberto</h2>${lista(forn, 'fornecedor')}</section>
        <section class="card" style="flex:1 1 300px"><h2>Maiores clientes a receber</h2>${lista(cli, 'cliente')}</section>
      </div>`;
  }

  // ---------------------------------------------------------------- tabelas de títulos (pagar e receber)
  function tabelaDetalhe(itens, tipo) {
    const nomeEmp = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));
    const total = F.round2(itens.reduce((s, t) => s + t.valor, 0));
    if (tipo === 'pagar') {
      return `<div class="rolagem"><table><thead><tr><th class="txt">Empresa</th><th class="txt">Fornecedor</th><th>Valor</th><th class="txt">Nota fiscal</th><th class="txt">UAN</th><th class="txt">Descrição</th></tr></thead><tbody>
        ${itens.map((t) => `<tr><td class="txt nw">${esc(nomeEmp[t.empresa_cod] || t.empresa_cod)}</td><td class="txt larga">${esc(t.fornecedor)}</td><td>${F.brl(t.valor)}</td><td class="txt nw">${esc(t.nf)}</td><td class="txt nw">${esc(t.uan)}</td><td class="txt larga">${esc(t.descricao)}</td></tr>`).join('')}
        <tr class="total"><td class="txt" colspan="2">Total do dia</td><td>${F.brl(total)}</td><td colspan="3"></td></tr></tbody></table></div>`;
    }
    return `<div class="rolagem"><table><thead><tr><th class="txt">Empresa</th><th class="txt">Cliente</th><th>Valor</th><th class="txt">Nota fiscal</th><th class="txt">CNPJ/CPF</th></tr></thead><tbody>
      ${itens.map((t) => `<tr><td class="txt nw">${esc(nomeEmp[t.empresa_cod] || t.empresa_cod)}</td><td class="txt larga">${esc(t.cliente)}</td><td>${F.brl(t.valor)}</td><td class="txt nw">${esc(t.nf)}</td><td class="txt nw">${esc(t.cnpj)}</td></tr>`).join('')}
      <tr class="total"><td class="txt" colspan="2">Total do dia</td><td>${F.brl(total)}</td><td colspan="2"></td></tr></tbody></table></div>`;
  }

  // ---------------------------------------------------------------- Contas a pagar
  function pContas() {
    const prev = pendentes.map((p) => {
      if (p.erro) return `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: ${esc(p.erro)}</span></div>`;
      if (p.rel.tipo !== 'pagar') return `<div class="alerta aviso"><b>AVISO</b><span>${esc(p.nome)} é de Títulos a Receber. Importe esse na tela Contas a receber.</span></div>`;
      return p.resumo.map((r) => r.empresa
        ? `<div class="alerta ok"><b>LIDO</b><span>${esc(p.nome)} → ${esc(r.empresa)} (código ${r.codigo}): ${r.lidos} títulos, ${r.abertos} em aberto (${F.brl(r.total_aberto)}), ${r.baixados} já baixados (${F.brl(r.total_baixado)}). Vencimentos de ${F.fmtData(r.venc_min)} a ${F.fmtData(r.venc_max)}.</span></div>`
        : `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: código de empresa ${esc(r.codigo)} não cadastrado (${r.lidos} títulos). Cadastre em Cadastros e envie de novo.</span></div>`).join('')
        + (p.rel.invalidas ? `<div class="alerta aviso"><b>AVISO</b><span>${esc(p.nome)}: ${p.rel.invalidas} linhas inválidas foram ignoradas.</span></div>` : '');
    }).join('');
    const podeGravar = pendentes.some((p) => !p.erro && p.rel.tipo === 'pagar' && p.resumo.some((r) => r.empresa));
    const prevNovos = modoImport !== 'novos' ? '' : pendentes.filter((p) => !p.erro && p.rel.tipo === 'pagar').map((p) => p.resumo.filter((r) => r.empresa).map((r) => {
      const m = F.mesclaPagar(S.titulos.filter((t) => ehPagar(t) && t.empresa_cod === r.codigo), p.rel.linhas.filter((l) => l.empresa_cod === r.codigo));
      return `<div class="alerta info"><b>INFO</b><span>${esc(r.empresa)}: ${m.novos.length} novo(s) a acrescentar (${F.brl(F.round2(m.novos.filter((l) => !l.baixa).reduce((a, l) => a + l.valor, 0)))} em aberto), ${m.iguais} já existiam, ${m.baixar.length} baixa(s) a atualizar.</span></div>`;
    }).join('')).join('');
    if (!bxData) bxData = F.hojeISO();

    const nomes = S.empresas.map((e) => e.nome);
    const dias = F.cpPorDia(S, filtro.ini, filtro.fim);
    const linhas = dias.map((d) => {
      const aj = draftAjustes[d.dia] || S.ajustes[d.dia] || {};
      const sem = F.diaSemana(d.dia);
      return `<tr class="${sem === 'sáb' || sem === 'dom' ? 'fds' : ''}" data-dia="${d.dia}" data-base="${d.total}">
        <td>${F.fmtData(d.dia)} <small>${sem} · ${plural(d.n, 'título', 'títulos')}</small></td>
        ${nomes.map((n) => `<td>${d.valores[n] ? F.brl(d.valores[n]) : '—'}</td>`).join('')}
        <td><input data-aj="${d.dia}" data-c="estimativa" class="moeda" inputmode="decimal" value="${aj.estimativa ? F.brl(aj.estimativa) : ''}" aria-label="Estimativa ${F.fmtData(d.dia)}"></td>
        <td><input data-aj="${d.dia}" data-c="pag_adiant" class="moeda" inputmode="decimal" value="${aj.pag_adiant ? F.brl(aj.pag_adiant) : ''}" aria-label="Pagamento ou adiantamento ${F.fmtData(d.dia)}"></td>
        <td><b data-tot="${d.dia}"></b></td></tr>`;
    }).join('');
    if (!diaSel || !dias.some((d) => d.dia === diaSel)) diaSel = dias.length ? dias[0].dia : null;
    const detalhe = diaSel ? S.titulos.filter((t) => !t.baixa && t.vencimento === diaSel) : [];

    return titulo('Contas a pagar') + blocoPeriodos('Resumo das contas a pagar', S.titulos.filter((t) => !t.baixa), 'pagar') + focoHtml('pagar') + `
      <section class="card"><h2>1. Importar relatório do Teknisa</h2>
        <label class="soltar" style="cursor:pointer"><b>Escolha os relatórios "Títulos a Pagar/Pagos" (Excel)</b>
          <span class="nota">Pode marcar todos de uma vez, um por empresa. O sistema reconhece a empresa pelo código.</span>
          <span class="btn pri" style="display:inline-flex;align-items:center;margin-top:8px">Escolher arquivos</span>
          <input type="file" id="arq-pagar" accept=".xlsx,.xlsm,.txt,.csv" multiple></label>
        <p class="nota" style="margin:0">Ou cole o texto copiado do Teknisa (ou escolha um arquivo .txt / .csv):</p>
        <textarea id="txt-pagar" rows="4" placeholder="Cole aqui as linhas do relatório (colunas separadas por tab ou ponto e vírgula)"></textarea>
        <div class="acoes"><button class="btn" data-act="ler-texto">Ler texto colado</button>
          <label class="btn" style="display:inline-flex;align-items:center;cursor:pointer">Arquivo .txt / .csv<input type="file" id="arq-txt" accept=".txt,.csv,text/plain,text/csv" style="display:none"></label></div>
        ${prev}${prevNovos}
        ${pendentes.length ? `<div class="form"><label>Como gravar<select id="modo-import"><option value="periodo" ${modoImport === 'periodo' ? 'selected' : ''}>Trocar o período do arquivo (relatório completo)</option><option value="novos" ${modoImport === 'novos' ? 'selected' : ''}>Só acrescentar os novos (relatório do dia)</option></select></label></div>` : ''}
        ${podeGravar ? '<div class="acoes"><button class="btn pri" data-act="gravar-import">Gravar no sistema</button></div>' : ''}
      </section>
      <section class="card"><h2>Incluir boleto manualmente</h2>
        <div class="form">
          <label>Empresa<select id="m-emp">${S.empresas.map((e) => `<option value="${esc(e.codigo)}">${esc(e.nome)}</option>`).join('')}</select></label>
          <label>Vencimento<input type="date" id="m-venc" value="${F.hojeISO()}"></label>
          <label>Fornecedor<input id="m-forn" placeholder="Nome do fornecedor"></label>
          <label>Valor<input id="m-valor" class="moeda" inputmode="decimal" placeholder="R$ 0,00"></label>
          <label>Nota fiscal<input id="m-nf"></label>
          <label>Descrição<input id="m-desc"></label></div>
        <div class="acoes"><button class="btn pri" data-act="add-manual">Incluir boleto</button></div>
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
        ${tabelaBaixa(detalhe)}
        ${blocoBaixados()}</section>` : ''}`;
  }

  function tabelaBaixa(itens) {
    const nomeEmp = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));
    const total = F.round2(itens.reduce((s, t) => s + t.valor, 0));
    if (!itens.length) return '<p class="nota">Nenhum título em aberto nesse dia.</p>';
    return `<div class="rolagem"><table><thead><tr><th class="txt"><input type="checkbox" id="bx-todos" aria-label="Marcar todos" style="min-height:0;width:auto"></th><th class="txt">Empresa</th><th class="txt">Fornecedor</th><th>Valor</th><th class="txt">Nota fiscal</th><th class="txt">UAN</th><th class="txt">Descrição</th></tr></thead><tbody>
      ${itens.map((t) => `<tr><td class="txt"><input type="checkbox" data-bx="${esc(t.id)}" ${bxSel.has(t.id) ? 'checked' : ''} aria-label="Marcar" style="min-height:0;width:auto"></td><td class="txt nw">${esc(nomeEmp[t.empresa_cod] || t.empresa_cod)}</td><td class="txt larga">${esc(t.fornecedor)}${t.origem === 'manual' ? ' <small>manual</small>' : ''}</td><td>${F.brl(t.valor)}</td><td class="txt nw">${esc(t.nf)}</td><td class="txt nw">${esc(t.uan)}</td><td class="txt">${esc(t.descricao)}</td></tr>`).join('')}
      <tr class="total"><td></td><td class="txt" colspan="2">Total do dia</td><td>${F.brl(total)}</td><td colspan="3"></td></tr></tbody></table></div>
      <div class="form"><label>Data do pagamento<input type="date" id="bx-data" value="${esc(bxData)}"></label></div>
      <div class="acoes"><button class="btn pri" data-act="baixar-sel">Dar baixa nos marcados</button><button class="btn" data-act="baixar-dia">Dar baixa em todos do dia</button><button class="btn" data-act="del-sel" title="Apaga os títulos marcados (use para boleto lançado por engano)">Excluir marcados</button></div>`;
  }
  function blocoBaixados() {
    const pagos = S.titulos.filter((t) => ehPagar(t) && t.baixa && t.vencimento === diaSel);
    if (!pagos.length) return '';
    return `<h2 style="margin-top:8px">Já baixados neste dia</h2><div class="rolagem"><table><thead><tr><th class="txt">Fornecedor</th><th>Valor</th><th class="txt">Pago em</th><th></th></tr></thead><tbody>
      ${pagos.map((t) => `<tr><td class="txt larga">${esc(t.fornecedor)}</td><td>${F.brl(t.valor)}</td><td class="txt nw">${F.fmtData(t.baixa)}</td><td><button class="btn mini" data-act="desfazer-baixa" data-id="${esc(t.id)}">Desfazer</button></td></tr>`).join('')}</tbody></table></div>`;
  }
  async function baixar(ids) {
    if (!ids.length) { toast('Marque pelo menos um boleto.', true); return; }
    const data = ($('#bx-data') && $('#bx-data').value) || F.hojeISO();
    bxData = data;
    await lotes(ids.map((id) => ({ tipo: 'upd', ref: db.collection('titulos').doc(id), data: { baixa: data } })));
    bxSel = new Set();
    await carrega(); pg();
    toast(`${ids.length} boleto(s) baixado(s).`);
  }
  async function incluirManual() {
    const forn = $('#m-forn').value.trim(), venc = $('#m-venc').value, valor = Number(F.parseNum($('#m-valor').value));
    if (!forn || !venc || !Number.isFinite(valor) || valor <= 0) { toast('Preencha fornecedor, vencimento e valor.', true); return; }
    await db.collection('titulos').add({ tipo: 'pagar', origem: 'manual', empresa_cod: $('#m-emp').value, vencimento: venc, fornecedor: forn, valor: F.round2(valor), nf: $('#m-nf').value.trim(), uan: '', parcela: '', baixa: null, descricao: $('#m-desc').value.trim() });
    await carrega(); diaSel = venc; pg();
    toast('Boleto incluído.');
  }
  function lerTexto(txt, nome) {
    try {
      const rel = F.parseTexto(txt);
      pendentes = [{ nome, rel, resumo: F.resumePagar(rel, S.empresas) }];
      modoImport = 'novos';
    } catch (e) { pendentes = [{ nome, erro: e.message || String(e) }]; }
    pg();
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
        let rows;
        if (/\.(txt|csv)$/i.test(f.name)) rows = F.textoParaLinhas(await f.text());
        else {
          const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
          rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
        }
        const rel = /\.(txt|csv)$/i.test(f.name) ? F.parseTexto(rows.map((r) => r.join('\t')).join('\n')) : F.parseRelatorio(rows);
        out.push({ nome: f.name, rel, resumo: rel.tipo === 'pagar' ? F.resumePagar(rel, S.empresas) : F.resumeReceber(rel) });
      } catch (e) { out.push({ nome: f.name, erro: e.message || String(e) }); }
    }
    return out;
  }

  const ehPagar = (t) => (t.tipo || 'pagar') === 'pagar';
  function focoHtml(tipo) {
    if (!foco || foco.p !== (tipo === 'pagar' ? 'contas' : 'receber')) return '';
    const base = tipo === 'pagar' ? S.titulos.filter((t) => !t.baixa) : F.abertosRec(S);
    const itens = base.filter((t) => t.vencimento >= foco.ini && t.vencimento <= foco.fim).sort((a, b) => (a.vencimento < b.vencimento ? -1 : a.vencimento > b.vencimento ? 1 : 0));
    const nomeEmp = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));
    const total = F.round2(itens.reduce((s, t) => s + t.valor, 0));
    const per = foco.ini <= '0000-01-01' ? (foco.fim >= '9999' ? '' : ' até ' + F.fmtData(foco.fim)) : (foco.ini === foco.fim ? ' · ' + F.fmtData(foco.ini) : ' · ' + F.fmtData(foco.ini) + ' a ' + F.fmtData(foco.fim));
    const corpo = !itens.length ? '<p class="nota">Nenhum título nesse filtro.</p>' : tipo === 'pagar'
      ? `<div class="rolagem"><table><thead><tr><th class="txt"><input type="checkbox" id="bx-todos" aria-label="Marcar todos" style="min-height:0;width:auto"></th><th class="txt">Vencimento</th><th class="txt">Empresa</th><th class="txt">Fornecedor</th><th>Valor</th><th class="txt">Nota fiscal</th></tr></thead><tbody>
        ${itens.map((t) => `<tr><td class="txt"><input type="checkbox" data-bx="${esc(t.id)}" ${bxSel.has(t.id) ? 'checked' : ''} aria-label="Marcar" style="min-height:0;width:auto"></td><td class="txt nw">${F.fmtData(t.vencimento)}</td><td class="txt nw">${esc(nomeEmp[t.empresa_cod] || t.empresa_cod)}</td><td class="txt larga">${esc(t.fornecedor)}</td><td>${F.brl(t.valor)}</td><td class="txt nw">${esc(t.nf)}</td></tr>`).join('')}
        <tr class="total"><td></td><td class="txt" colspan="3">Total (${plural(itens.length, 'título', 'títulos')})</td><td>${F.brl(total)}</td><td></td></tr></tbody></table></div>
        <div class="form"><label>Data do pagamento<input type="date" id="bx-data" value="${esc(bxData || F.hojeISO())}"></label></div>
        <div class="acoes"><button class="btn pri" data-act="baixar-sel">Dar baixa nos marcados</button></div>`
      : `<div class="rolagem"><table><thead><tr><th class="txt">Vencimento</th><th class="txt">Empresa</th><th class="txt">Cliente</th><th>Valor</th><th class="txt">Nota fiscal</th></tr></thead><tbody>
        ${itens.map((t) => `<tr><td class="txt nw">${F.fmtData(t.vencimento)}</td><td class="txt nw">${esc(nomeEmp[t.empresa_cod] || t.empresa_cod)}</td><td class="txt larga">${esc(t.cliente)}</td><td>${F.brl(t.valor)}</td><td class="txt nw">${esc(t.nf)}</td></tr>`).join('')}
        <tr class="total"><td class="txt" colspan="3">Total (${plural(itens.length, 'título', 'títulos')})</td><td>${F.brl(total)}</td><td></td></tr></tbody></table></div>`;
    return `<section class="card" id="foco" style="border:2px solid var(--laranja)"><div class="cab"><h2>${esc(foco.rot || 'Títulos filtrados')}</h2><button class="btn mini" data-act="limpa-foco">Fechar filtro</button></div>${corpo}</section>`;
  }

  async function gravarImport() {
    let total = 0, ignorados = 0;
    const quando = F.agoraLocal();
    for (const p of pendentes) {
      if (p.erro || p.rel.tipo !== 'pagar') continue;
      for (let r of p.resumo) {
        if (!r.empresa) { ignorados += r.lidos; continue; }
        let ops;
        if (modoImport === 'novos') {
          const m = F.mesclaPagar((await lista('titulos')).filter((t) => t.empresa_cod === r.codigo && ehPagar(t)), p.rel.linhas.filter((l) => l.empresa_cod === r.codigo));
          ops = m.novos.map((l) => ({ tipo: 'set', ref: db.collection('titulos').doc(), data: { ...l, tipo: 'pagar' } }));
          m.baixar.forEach((b) => ops.push({ tipo: 'upd', ref: db.collection('titulos').doc(b.id), data: { baixa: b.baixa } }));
          r = { ...r, lidos: m.novos.length, abertos: m.novos.filter((l) => !l.baixa).length, baixados: m.baixar.length + m.novos.filter((l) => l.baixa).length, total_aberto: F.round2(m.novos.filter((l) => !l.baixa).reduce((a, l) => a + l.valor, 0)) };
        } else {
          const velhos = (await lista('titulos', (c) => c.where('vencimento', '>=', r.venc_min).where('vencimento', '<=', r.venc_max)))
            .filter((t) => t.empresa_cod === r.codigo && ehPagar(t));
          ops = velhos.map((t) => ({ tipo: 'del', ref: db.collection('titulos').doc(t.id) }));
          p.rel.linhas.filter((l) => l.empresa_cod === r.codigo).forEach((l) => ops.push({ tipo: 'set', ref: db.collection('titulos').doc(), data: { ...l, tipo: 'pagar' } }));
        }
        ops.push({ tipo: 'set', ref: db.collection('imports').doc(), data: { tipo: 'pagar', lv: 1, quando, usuario: user.usuario, arquivo: p.nome, empresa_cod: r.codigo, lidos: r.lidos, abertos: r.abertos, baixados: r.baixados, total_aberto: r.total_aberto, venc_min: r.venc_min, venc_max: r.venc_max } });
        await lotes(ops);
        total += r.total_aberto;
      }
    }
    pendentes = []; modoImport = 'periodo';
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

  // ---------------------------------------------------------------- Contas a receber
  function pReceber() {
    const optsEmp = (sel) => unidades().map((u) => `<option ${u === sel ? 'selected' : ''}>${esc(u)}</option>`).join('');
    const prev = recPend.map((p, i) => {
      if (p.erro) return `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: ${esc(p.erro)}</span></div>`;
      if (p.rel.tipo !== 'receber') return `<div class="alerta aviso"><b>AVISO</b><span>${esc(p.nome)} é de Títulos a Pagar. Importe esse na tela Contas a pagar.</span></div>`;
      const r = p.resumo;
      return `<div class="alerta ok"><b>LIDO</b><span>${esc(p.nome)}: ${r.lidos} títulos, ${r.abertos} a receber (${F.brl(r.total_aberto)}) e ${r.recebidos} já recebidos (${F.brl(r.total_recebido)}). Vencimentos de ${F.fmtData(r.venc_min)} a ${F.fmtData(r.venc_max)}.</span></div>
        <div class="form"><label>Esse arquivo é de qual empresa (CNPJ)?<select data-recemp="${i}">${optsEmp(p.emp)}</select></label></div>
        ${p.rel.invalidas ? `<div class="alerta aviso"><b>AVISO</b><span>${p.rel.invalidas} linhas inválidas foram ignoradas.</span></div>` : ''}`;
    }).join('');
    const podeGravar = recPend.some((p) => !p.erro && p.rel.tipo === 'receber');

    const nomes = S.empresas.map((e) => e.nome);
    const rec = F.abertosRec(S);
    const dias = F.cpPorDia(S, filtroRec.ini, filtroRec.fim, rec);
    if (!diaSelRec || !dias.some((d) => d.dia === diaSelRec)) diaSelRec = dias.length ? dias[0].dia : null;
    const detalhe = diaSelRec ? rec.filter((t) => t.vencimento === diaSelRec) : [];
    const totalPer = F.round2(dias.reduce((s, d) => s + d.total, 0));

    return titulo('Contas a receber') + blocoPeriodos('Resumo das contas a receber', rec, 'receber') + focoHtml('receber') + `
      <section class="card"><h2>1. Importar relatório do Teknisa</h2>
        <label class="soltar" style="cursor:pointer"><b>Escolha os relatórios "Títulos a Receber/Recebidos" (Excel)</b>
          <span class="nota">Pode marcar todos de uma vez. O relatório do Teknisa não traz a empresa: depois de ler, escolha a empresa de cada arquivo.</span>
          <span class="btn pri" style="display:inline-flex;align-items:center;margin-top:8px">Escolher arquivos</span>
          <input type="file" id="arq-receber" accept=".xlsx,.xlsm" multiple></label>
        ${prev}${podeGravar ? '<div class="acoes"><button class="btn pri" data-act="gravar-receber">Gravar no sistema</button></div>' : ''}
      </section>
      <section class="card"><h2>2. A receber por dia e empresa</h2>
        <div class="form"><label>De<input type="date" id="fr-ini" value="${filtroRec.ini}"></label><label>Até<input type="date" id="fr-fim" value="${filtroRec.fim}"></label></div>
        ${dias.length ? `<div class="rolagem"><table><thead><tr><th>Dia</th>${nomes.map((n) => `<th>${esc(n)}</th>`).join('')}<th>Total do dia</th></tr></thead><tbody>
          ${dias.map((d) => { const sem = F.diaSemana(d.dia); return `<tr class="${sem === 'sáb' || sem === 'dom' ? 'fds' : ''}"><td>${F.fmtData(d.dia)} <small>${sem} · ${plural(d.n, 'título', 'títulos')}</small></td>${nomes.map((n) => `<td>${d.valores[n] ? F.brl(d.valores[n]) : '—'}</td>`).join('')}<td><b>${F.brl(d.total)}</b></td></tr>`; }).join('')}
          </tbody></table></div>
          <div class="kpis">${kpi('Total a receber no período', F.brl(totalPer))}</div>
          <p class="nota">Esses valores entram sozinhos nas entradas do fluxo de caixa.</p>` : '<p class="nota">Nenhum título a receber nesse período.</p>'}
      </section>
      ${dias.length ? `<section class="card"><h2>Títulos de um dia</h2>
        <div class="form"><label>Dia<select id="fr-dia">${dias.map((d) => `<option value="${d.dia}" ${d.dia === diaSelRec ? 'selected' : ''}>${F.fmtData(d.dia)}</option>`).join('')}</select></label></div>
        ${tabelaDetalhe(detalhe, 'receber')}</section>` : ''}`;
  }

  async function gravarReceber() {
    let total = 0;
    const quando = F.agoraLocal();
    for (const p of recPend) {
      if (p.erro || p.rel.tipo !== 'receber') continue;
      const r = p.resumo, emp = p.emp;
      const velhos = (await lista('titulos', (c) => c.where('vencimento', '>=', r.venc_min).where('vencimento', '<=', r.venc_max)))
        .filter((t) => t.tipo === 'receber' && unidadeDe(t) === emp);
      const ops = velhos.map((t) => ({ tipo: 'del', ref: db.collection('titulos').doc(t.id) }));
      p.rel.linhas.forEach((l) => ops.push({ tipo: 'set', ref: db.collection('titulos').doc(), data: { tipo: 'receber', unidade: emp, empresa_cod: empDaUnidade(emp), vencimento: l.vencimento, cliente: l.cliente, cnpj: l.cnpj, valor: l.valor, nf: l.nf, recebido: l.recebido } }));
      ops.push({ tipo: 'set', ref: db.collection('imports').doc(), data: { tipo: 'receber', lv: 1, quando, usuario: user.usuario, arquivo: p.nome, unidade: emp, empresa_cod: empDaUnidade(emp), lidos: r.lidos, abertos: r.abertos, baixados: r.recebidos, total_aberto: r.total_aberto, venc_min: r.venc_min, venc_max: r.venc_max } });
      await lotes(ops);
      total += r.total_aberto;
    }
    recPend = [];
    await carrega();
    pg();
    toast(`Gravado. Total a receber importado: ${F.brl(total)}.`);
  }

  // ---------------------------------------------------------------- Faturamento e impostos
  let fatAno = new Date().getFullYear(), fatModo = 'venc';
  const MES3 = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const soma12 = (v) => F.round2(v.reduce((s, x) => s + x, 0));
  function linhaMes(rot, v, cls) {
    return `<tr class="${cls || ''}"><td class="txt nw">${esc(rot)}</td>${v.map((x) => `<td>${x ? F.brl(x) : '—'}</td>`).join('')}<td><b>${F.brl(soma12(v))}</b></td></tr>`;
  }
  const cabMes = (p) => `<thead><tr><th class="txt">${p}</th>${MES3.map((m) => `<th>${m}</th>`).join('')}<th>Acumulado</th></tr></thead>`;
  function pFat() {
    const fat = F.faturamentoAno(S, fatAno, unidadeDe), imp = F.impostosAno(S, fatAno, fatModo);
    const un = unidades(), nomeEmp = Object.fromEntries(S.empresas.map((e) => [e.codigo, e.nome]));
    const soma = (arrs) => MES3.map((_, i) => F.round2(arrs.reduce((s, a) => s + ((a || [])[i] || 0), 0)));
    const zero = Array(12).fill(0);
    const unPorEmp = (cod) => un.filter((u) => empDaUnidade(u) === cod);
    const blocos = S.empresas.map((e) => {
      const d = imp[e.codigo] || { cats: {}, tributos: zero, encargos: zero };
      const fe = soma(unPorEmp(e.codigo).map((u) => fat[u]));
      const trib = F.IMPOSTOS.filter((c) => d.cats[c]), enc = F.ENCARGOS.filter((c) => d.cats[c]);
      const rel = MES3.map((_, i) => (fe[i] ? d.tributos[i] / fe[i] : 0));
      const relAc = soma12(fe) ? soma12(d.tributos) / soma12(fe) : 0;
      const pct = (x) => (x ? (x * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + '%' : '—');
      return `<section class="card"><h2>${esc(e.nome)} (código ${esc(e.codigo)})</h2>
        <div class="rolagem"><table>${cabMes('Impostos')}<tbody>
          ${trib.map((c) => linhaMes(c, d.cats[c])).join('') || `<tr><td class="txt nota" colspan="14">Nenhum imposto identificado neste ano. Importe o contas a pagar dos meses.</td></tr>`}
          ${linhaMes('TOTAL IMPOSTOS', d.tributos, 'total')}
          ${enc.map((c) => linhaMes(c, d.cats[c])).join('')}
          ${enc.length ? linhaMes('TOTAL ENCARGOS', d.encargos, 'total') : ''}
          ${linhaMes('FATURAMENTO', fe)}
          <tr><td class="txt nw">Impostos ÷ faturamento</td>${rel.map((x) => `<td>${pct(x)}</td>`).join('')}<td><b>${pct(relAc)}</b></td></tr>
        </tbody></table></div></section>`;
    }).join('');
    const nomesFat = Object.keys(fat);
    const unFat = [...un, ...nomesFat.filter((u) => !un.includes(u))];
    return titulo('Faturamento e impostos', 'Impostos identificados pelo nome no contas a pagar do Teknisa') + `
      <section class="card"><div class="form">
        <label>Ano<select id="fat-ano">${[0, 1, 2].map((k) => new Date().getFullYear() - k).map((a) => `<option ${a === fatAno ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <label>Mês dos impostos<select id="fat-modo"><option value="venc" ${fatModo === 'venc' ? 'selected' : ''}>Mês do vencimento</option><option value="comp" ${fatModo === 'comp' ? 'selected' : ''}>Competência (mês anterior ao vencimento)</option></select></label></div>
        <p class="nota">Só entram os meses que você já importou do Teknisa (contas a pagar e a receber). Impostos pagos e a pagar contam juntos.</p></section>
      <section class="card"><h2>Faturamento por empresa (CNPJ)</h2>
        <div class="rolagem"><table>${cabMes('Empresa')}<tbody>
          ${unFat.map((u) => linhaMes(u, fat[u] || zero)).join('')}
          ${linhaMes('TOTAL', soma(unFat.map((u) => fat[u])), 'total')}
        </tbody></table></div>
        <p class="nota">Faturamento = títulos a receber do Teknisa, no mês do vencimento. Na tela Contas a receber, escolha a empresa (CNPJ) de cada arquivo.</p></section>
      ${blocos}
      ${fatExtras(fat, un, zero)}
      <section class="card"><p class="nota">No Teknisa, 3AB matriz e filial saem juntas (código 02), por isso os impostos e encargos da 3AB aparecem somados. O faturamento já é separado por CNPJ.</p></section>`;
  }

  // ---------------------------------------------------------------- DRE
  let dreAno = new Date().getFullYear(), dreM = Math.max(1, new Date().getMonth()), draftDre = null;   // mês padrão = mês anterior
  const DRE_CAMPOS = [['custos', 'Custos (alimentos, insumos)'], ['folha', 'Folha de pagamento (total do mês, do RH)'], ['despesas', 'Despesas (adm, comerciais)'], ['invest', 'Resultado de investimentos'], ['financ', 'Custo financeiro']];
  const dreSalvo = () => (S.config && S.config.dre) || {};
  function dreEntSalva(ano, m) {
    const g = (e) => ((dreSalvo()[ano] || {})[e] || {})[m] || {};
    return { DBSB: { ...g('DBSB') }, '3AB': { ...g('3AB') } };
  }
  const dreAuto = () => ({ custos: 'off', financ: false, ...(S.config.dreauto || {}) });
  function dreCalc(ano, m, ent) {
    const fat = F.faturamentoAno(S, ano, unidadeDe), imp = F.impostosAno(S, ano, fatModo);
    const codD = empDaUnidade(unidades()[0]), outro = S.empresas.find((e) => e.codigo !== codD);
    const rec = (ehD) => unidades().filter((u) => (empDaUnidade(u) === codD) === ehD).reduce((s, u) => s + (((fat[u] || [])[m - 1]) || 0), 0);
    const iD = imp[codD] || { cats: {}, tributos: [], encargos: [] };
    const i3 = (outro && imp[outro.codigo]) || { cats: {}, tributos: [], encargos: [] };
    let impD = ['PIS', 'COFINS', 'ICMS', 'ISS'].reduce((s, c) => s + (((iD.cats[c] || [])[m - 1]) || 0), 0);   // IRPJ/CSLL entram como provisão
    let encD = (iD.encargos || [])[m - 1] || 0, imp3 = (i3.tributos || [])[m - 1] || 0, enc3 = (i3.encargos || [])[m - 1] || 0;
    let recD = rec(true), rec3 = rec(false);
    const h = ((S.config.hist || {})[ano]) || {};     // histórico da planilha nos meses sem contas a receber importado
    if (!recD && h.DBSB && h.DBSB.fat[m - 1]) { recD = h.DBSB.fat[m - 1]; impD = h.DBSB.imp[m - 1] || 0; encD = h.DBSB.enc[m - 1] || 0; }
    if (!rec3 && h['3AB'] && h['3AB'].fat[m - 1]) { rec3 = h['3AB'].fat[m - 1]; imp3 = h['3AB'].imp[m - 1] || 0; enc3 = h['3AB'].enc[m - 1] || 0; }
    const au = dreAuto(), e = { DBSB: { ...ent.DBSB }, '3AB': { ...ent['3AB'] } };
    if (au.custos === 'DBSB' || au.custos === '3AB') { const t = cuResumo(ano).total[m - 1]; if (!e[au.custos].custos) e[au.custos].custos = t; }
    if (au.financ) {
      const ta = F.tarifasAno(S.config.tarifas, ano, grupoDeConta), je = F.jurosEmpMes((S.config.emprestimos || {}).itens, ano);
      ['DBSB', '3AB'].forEach((g) => { if (!e[g].financ) e[g].financ = F.round2(ta[g][m - 1] + je[g][m - 1]); });
    }
    const dbsb = F.dreMes({ ...e.DBSB, receita: recD, impostos: impD, encargos: encD, presumido: true });
    const tres = F.dreMes({ ...e['3AB'], receita: rec3, impostos: imp3, encargos: enc3, presumido: false });
    return { dbsb, tres, grupo: F.somaDre(dbsb, tres) };
  }
  const DRE_LIN = [['receita', 'RECEITA BRUTA'], ['impostos', '(-) IMPOSTOS'], ['rl', 'RECEITA LÍQUIDA', 1], ['custos', '(-) CUSTOS (ALIMENTOS, INSUMOS)'], ['salarios', '(-) SALÁRIOS E ENCARGOS'], ['lb', 'LUCRO BRUTO', 1], ['despesas', '(-) DESPESAS (ADM, COMERCIAIS)'], ['lo', 'LUCRO OPERACIONAL', 1], ['invest', 'RESULTADO DE INVESTIMENTOS'], ['financ', '(-) CUSTO FINANCEIRO'], ['lair', 'LUCRO ANTES DO IR', 1], ['irpj', '(-) PROVISÃO IRPJ'], ['csll', '(-) PROVISÃO CSLL'], ['resultado', 'RESULTADO DA COMPETÊNCIA', 1]];
  function dreTabela() {
    const c = dreCalc(dreAno, dreM, draftDre);
    const cel = (v) => `<td class="${v < 0 ? 'neg' : ''}">${F.brl(v)}</td>`;
    const anoRes = Array.from({ length: 12 }, (_, i) => dreCalc(dreAno, i + 1, i + 1 === dreM ? draftDre : dreEntSalva(dreAno, i + 1)));
    const linhaAno = (rot, k) => `<tr><td class="txt nw">${rot}</td>${anoRes.map((x) => cel(x[k].resultado)).join('')}<td class="${anoRes.reduce((s, x) => s + x[k].resultado, 0) < 0 ? 'neg' : ''}"><b>${F.brl(F.round2(anoRes.reduce((s, x) => s + x[k].resultado, 0)))}</b></td></tr>`;
    return `<section class="card"><h2>DRE de ${MESES[dreM - 1]}/${dreAno}</h2>
      <div class="rolagem"><table><thead><tr><th class="txt"></th><th>DBSB</th><th>3AB (M e F)</th><th>Grupo 3AB</th></tr></thead><tbody>
      ${DRE_LIN.map(([k, r, t]) => `<tr class="${t ? 'total' : ''}"><td class="txt nw">${r}</td>${cel(c.dbsb[k])}${cel(c.tres[k])}${cel(c.grupo[k])}</tr>`).join('')}
      </tbody></table></div>
      <p class="nota">Receita = faturamento do Teknisa (a receber). Impostos, FGTS e INSS vêm do contas a pagar. DBSB: Lucro Presumido (IRPJ e CSLL provisionados). 3AB: Simples (DAS).</p></section>
      <section class="card"><h2>Resultado da competência, mês a mês (${dreAno})</h2>
      <div class="rolagem"><table>${cabMes('')}<tbody>${linhaAno('DBSB', 'dbsb')}${linhaAno('3AB', 'tres')}${linhaAno('Grupo 3AB', 'grupo')}</tbody></table></div>
      <p class="nota">Meses sem custos e folha preenchidos ainda mostram resultado incompleto.</p></section>`;
  }
  function pDre() {
    if (!draftDre) draftDre = dreEntSalva(dreAno, dreM);
    const campos = (emp, nome) => `<div class="card"><h2>${nome}</h2><div class="form">${DRE_CAMPOS.map(([k, r]) => `<label>${r}<input class="moeda" inputmode="decimal" data-dre="${emp}|${k}" value="${esc(draftDre[emp][k] ? F.brl(draftDre[emp][k]) : '')}"></label>`).join('')}</div></div>`;
    return titulo('DRE', 'Demonstrativo de resultado por mês') + `
      <section class="card"><div class="form">
        <label>Ano<select id="dre-ano">${[0, 1, 2].map((k) => new Date().getFullYear() - k).map((a) => `<option ${a === dreAno ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <label>Mês<select id="dre-mes">${MESES.map((m, i) => `<option value="${i + 1}" ${i + 1 === dreM ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
        <label>Mês dos impostos<select id="fat-modo2"><option value="venc" ${fatModo === 'venc' ? 'selected' : ''}>Mês do vencimento</option><option value="comp" ${fatModo === 'comp' ? 'selected' : ''}>Competência (mês anterior ao vencimento)</option></select></label></div></section>
      <section class="card"><div class="form">
        <label>Custos do sistema (Custos mensais) entram em<select id="dre-auto-custos">${[['off', 'Não usar'], ['DBSB', 'DBSB'], ['3AB', '3AB']].map(([v, r]) => `<option value="${v}" ${dreAuto().custos === v ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
        <label><span>Custo financeiro automático (tarifas + juros do empréstimo)</span><input type="checkbox" id="dre-auto-fin" ${dreAuto().financ ? 'checked' : ''}></label></div>
        <p class="nota">Só vale nos campos que você deixar em branco no mês. O que você digitar manda.</p>
        <div class="acoes"><button class="btn" data-act="excel-dre">Baixar Excel da DRE</button></div></section>
      <div id="dre-res">${dreTabela()}</div>
      <p class="nota">Custos mensais do sistema em ${MESES[dreM - 1]}: <b>${F.brl(cuResumo(dreAno).total[dreM - 1])}</b> (gás, lixo, coifa e Ceasa). Use como referência no campo de custos.</p>
      <section class="linhas">${campos('DBSB', 'DBSB: valores do mês')}${campos('3AB', '3AB: valores do mês')}</section>
      <div class="acoes"><button class="btn pri" data-act="salvar-dre">Salvar valores do mês</button></div>
      <p class="nota">O que não vem do Teknisa você digita aqui, uma vez por mês. A folha de pagamento é o total do mês (como na aba FO).</p>`;
  }
  async function salvarDre() {
    const todo = JSON.parse(JSON.stringify(dreSalvo()));
    todo[dreAno] = todo[dreAno] || {};
    ['DBSB', '3AB'].forEach((e) => {
      todo[dreAno][e] = todo[dreAno][e] || {};
      todo[dreAno][e][dreM] = Object.fromEntries(DRE_CAMPOS.map(([k]) => [k, Number(F.parseNum(draftDre[e][k])) || 0]));
    });
    await db.collection('config').doc('dre').set({ valor: todo });
    await carrega();
    draftDre = null;
    pg();
    toast('Valores do mês salvos.');
  }

  // ---------------------------------------------------------------- Custos mensais
  let cuTab = 'ref', cuAno = new Date().getFullYear(), draftCustos = null;
  const CU_ABAS = [['ref', 'Refeições e custos'], ['ea', 'Luz e água'], ['comb', 'Combustível'], ['man', 'Manutenção'], ['forn', 'Fornecedores']];
  const CU_GRUPOS = [['gas', 'Gás (GS)'], ['lixo', 'Lixo (LX)'], ['ceasaBRG', 'Ceasa BRG (CS)'], ['ceasaORION', 'Ceasa ORION (CS)']];
  function custosCfg() {
    if (!draftCustos) {
      const v = JSON.parse(JSON.stringify(S.config.custos || {}));
      v.forn = { ...JSON.parse(JSON.stringify(F.FORN_PADRAO)), ...(v.forn || {}) };
      ['ref', 'coifa'].forEach((k) => { v[k] = v[k] || {}; });
      ['luz', 'agua', 'comb', 'manut'].forEach((k) => { v[k] = v[k] || []; });
      v.par = v.par || { unid: { BRG: { dist: 45, pedagio: 0.8 }, ORION: { dist: 205, pedagio: 32.62 } }, mo: [{ nome: 'CONTRATADA/ROBERTO', salario: 3552 }] };
      draftCustos = v;
    }
    return draftCustos;
  }
  const cuGet = (p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), custosCfg());
  function cuSet(p, val) {
    const ks = p.split('.'); let o = custosCfg();
    ks.slice(0, -1).forEach((k, i) => { if (o[k] == null) o[k] = /^\d+$/.test(ks[i + 1]) && false ? [] : {}; o = o[k]; });
    o[ks[ks.length - 1]] = val;
  }
  const cuNum = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : String(v).replace('.', ','));
  const cuIn = (p, k, extra) => {
    const v = cuGet(p);
    if (k === 't') return `<input data-cu="${p}" data-k="t" value="${esc(v || '')}" ${extra || ''}>`;
    if (k === 'd') return `<input type="date" data-cu="${p}" data-k="t" value="${esc(v || '')}">`;
    if (k === 'm') return `<input class="moeda" inputmode="decimal" data-cu="${p}" data-k="n" value="${v ? esc(F.brl(v)) : ''}">`;
    return `<input class="mini" inputmode="decimal" data-cu="${p}" data-k="n" value="${esc(cuNum(v))}">`;
  };
  function cuResumo(ano) {
    const c = custosCfg(), T = S.titulos;
    const g = (k) => F.custoFornMes(T, c.forn[k], ano, fatModo);
    const arr = (o) => Array.from({ length: 12 }, (_, i) => Number((o || {})[i + 1]) || 0);
    const rb = arr(((c.ref[ano] || {}).BRG)), ro = arr(((c.ref[ano] || {}).ORION)), co = arr(c.coifa[ano]);
    const rt = rb.map((x, i) => x + ro[i]);
    const gas = g('gas'), lixo = g('lixo'), cb = g('ceasaBRG'), cor = g('ceasaORION');
    const div = (a, b) => a.map((x, i) => F.porRefeicao(x, b[i]));
    return { rb, ro, rt, co, gas, lixo, cb, cor, pGas: div(gas, rt), pLixo: div(lixo, rt), pCo: div(co, rt), pCb: div(cb, rb), pCor: div(cor, ro),
      total: gas.map((x, i) => F.round2(x + lixo[i] + co[i] + cb[i] + cor[i])) };
  }
  function cuTabRef() {
    const r = cuResumo(cuAno), c = custosCfg();
    const inp = (rot, base, k) => `<tr><td class="txt nw">${rot}</td>${Array.from({ length: 12 }, (_, i) => `<td>${cuIn(`${base}.${i + 1}`, k)}</td>`).join('')}</tr>`;
    const ln = (rot, v, cls) => `<tr class="${cls || ''}"><td class="txt nw">${rot}</td>${v.map((x) => `<td>${x ? F.brl(x) : '—'}</td>`).join('')}<td><b>${F.brl(soma12(v))}</b></td></tr>`;
    const q = (rot, v) => `<tr><td class="txt nw">${rot}</td>${v.map((x) => `<td>${x || '—'}</td>`).join('')}<td><b>${soma12(v) || '—'}</b></td></tr>`;
    c.ref[cuAno] = c.ref[cuAno] || { BRG: {}, ORION: {} };
    return `<section class="card"><h2>Digite por mês (${cuAno})</h2>
      <div class="rolagem"><table><thead><tr><th class="txt"></th>${MES3.map((m) => `<th>${m}</th>`).join('')}</tr></thead><tbody>
        ${inp('Refeições BRG', `ref.${cuAno}.BRG`, 'n')}${inp('Refeições ORION', `ref.${cuAno}.ORION`, 'n')}${inp('Coifa (R$)', `coifa.${cuAno}`, 'm')}
      </tbody></table></div>
      <p class="nota">Refeições = almoço + jantar + ceia + H.E. do mês. Gás, lixo e Ceasa vêm sozinhos do contas a pagar.</p></section>
      <section class="card" id="cu-res">${cuTabelaRes(r)}</section>`;
  }
  function cuTabelaRes(r) {
    const ln = (rot, v, cls) => `<tr class="${cls || ''}"><td class="txt nw">${rot}</td>${v.map((x) => `<td>${x ? F.brl(x) : '—'}</td>`).join('')}<td><b>${F.brl(soma12(v))}</b></td></tr>`;
    const q = (rot, v) => `<tr><td class="txt nw">${rot}</td>${v.map((x) => `<td>${x || '—'}</td>`).join('')}<td><b>${soma12(v) || '—'}</b></td></tr>`;
    return `<h2>Custos do mês</h2><div class="rolagem"><table>${cabMes('')}<tbody>
      ${q('Refeições (total)', r.rt)}${ln('Gás', r.gas)}${ln('Lixo', r.lixo)}${ln('Coifa', r.co)}${ln('Ceasa BRG', r.cb)}${ln('Ceasa ORION', r.cor)}${ln('TOTAL DOS CUSTOS', r.total, 'total')}
      </tbody></table></div>
      <h2 style="margin-top:14px">Custo por refeição</h2><div class="rolagem"><table>${cabMes('').replace('Acumulado', 'Média')}<tbody>
      ${ln('Gás', r.pGas)}${ln('Lixo', r.pLixo)}${ln('Coifa', r.pCo)}${ln('Ceasa BRG', r.pCb)}${ln('Ceasa ORION', r.pCor)}
      </tbody></table></div>
      <p class="nota">Gás, lixo e coifa ÷ refeições totais. Ceasa BRG ÷ refeições BRG; Ceasa ORION ÷ refeições ORION. A coluna final soma os meses (não é média).</p>`;
  }
  function cuTabelaLin(l, rot, un, extraCab, extraCol) {
    const c = custosCfg(), rows = c[l].map((x, i) => [x, i]).reverse();
    return `<section class="card"><div class="cab"><h2>${rot}</h2><button class="btn" data-act="cu-add" data-l="${l}">+ Nova leitura</button></div>
      <div class="rolagem"><table><thead><tr><th class="txt">Competência</th><th>Data leitura</th><th>Valor</th><th>${un}</th><th>Dias</th>${extraCab}<th>R$ por ${un}</th><th></th></tr></thead><tbody>
      ${rows.map(([x, i]) => `<tr><td>${cuIn(`${l}.${i}.comp`, 't', 'class="mini" maxlength="8"')}</td><td>${cuIn(`${l}.${i}.data`, 'd')}</td><td>${cuIn(`${l}.${i}.valor`, 'm')}</td><td>${cuIn(`${l}.${i}.qtd`, 'n')}</td><td>${cuIn(`${l}.${i}.dias`, 'n')}</td>${extraCol(l, i)}<td><b data-calc="un|${l}|${i}"></b></td><td><button class="btn mini" data-act="cu-del" data-l="${l}" data-i="${i}">Excluir</button></td></tr>`).join('') || `<tr><td class="txt" colspan="9">Nenhuma leitura. Use "+ Nova leitura"${(c.luz.length + c.agua.length + c.comb.length) ? '' : ' ou carregue o histórico da planilha'}.</td></tr>`}
      </tbody></table></div></section>`;
  }
  function cuTabEA() {
    return `<p class="nota">Unidade: ESC. Luz e água da planilha, uma linha por conta.</p>
      ${cuTabelaLin('luz', 'Luz (LZ): kWh', 'kWh', '<th>Bandeira</th>', (l, i) => `<td>${cuIn(`${l}.${i}.bandeira`, 't')}</td>`)}
      ${cuTabelaLin('agua', 'Água (AG): m³', 'm³', '', () => '')}`;
  }
  function cuTabComb() {
    const rows = custosCfg().comb.map((x, i) => [x, i]).reverse();
    return `<section class="card"><div class="cab"><h2>Combustível Jumper (JP)</h2><button class="btn" data-act="cu-add" data-l="comb">+ Abastecimento</button></div>
      <div class="rolagem"><table><thead><tr><th>Data</th><th>Litros</th><th>R$/litro</th><th>Total</th><th>Km do veículo</th><th>Km rodados</th><th>Km/l</th><th>R$/km</th><th></th></tr></thead><tbody>
      ${rows.map(([x, i]) => `<tr><td>${cuIn(`comb.${i}.data`, 'd')}</td><td>${cuIn(`comb.${i}.litros`, 'n')}</td><td>${cuIn(`comb.${i}.preco`, 'm')}</td><td><b data-calc="ctot|${i}"></b></td><td>${cuIn(`comb.${i}.km`, 'n')}</td><td><b data-calc="cdif|${i}"></b></td><td><b data-calc="ckml|${i}"></b></td><td><b data-calc="crskm|${i}"></b></td><td><button class="btn mini" data-act="cu-del" data-l="comb" data-i="${i}">Excluir</button></td></tr>`).join('') || '<tr><td class="txt" colspan="9">Nenhum abastecimento.</td></tr>'}
      </tbody></table></div><p class="nota">Km rodados = km atual − km do abastecimento anterior. Média de R$/km: <b data-calc="media"></b></p></section>`;
  }
  function cuTabMan() {
    const c = custosCfg(), rows = c.manut.map((x, i) => [x, i]).reverse();
    const sel = (p, ops) => `<select data-cu="${p}" data-k="t"><option value=""></option>${ops.map((o) => `<option ${cuGet(p) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    return `<section class="card"><h2>Parâmetros da manutenção</h2><div class="form">
      ${['BRG', 'ORION'].map((u) => `<label>${u}: distância ida e volta (km)${cuIn(`par.unid.${u}.dist`, 'n')}</label><label>${u}: pedágio (R$)${cuIn(`par.unid.${u}.pedagio`, 'm')}</label>`).join('')}</div>
      <h2 style="margin-top:14px">Mão de obra</h2><div class="rolagem"><table><thead><tr><th class="txt">Tipo</th><th>Salário</th><th>Dia (÷30)</th><th></th></tr></thead><tbody>
      ${c.par.mo.map((m, i) => `<tr><td>${cuIn(`par.mo.${i}.nome`, 't')}</td><td>${cuIn(`par.mo.${i}.salario`, 'm')}</td><td><b data-calc="dia|${i}"></b></td><td><button class="btn mini" data-act="cu-del" data-l="mo" data-i="${i}">Excluir</button></td></tr>`).join('')}
      </tbody></table></div><div class="acoes"><button class="btn" data-act="cu-add" data-l="mo">+ Tipo de mão de obra</button></div></section>
      <section class="card"><div class="cab"><h2>Serviços de manutenção (MT)</h2><button class="btn" data-act="cu-add" data-l="manut">+ Serviço</button></div>
      <div class="rolagem"><table><thead><tr><th>Data</th><th>Unidade</th><th>Motivo</th><th>Equipamento</th><th>Tipo MO</th><th>Dias</th><th>R$ manutenção</th><th>MO</th><th>Deslocamento</th><th>Total</th><th></th></tr></thead><tbody>
      ${rows.map(([x, i]) => `<tr><td>${cuIn(`manut.${i}.data`, 'd')}</td><td>${sel(`manut.${i}.unidade`, ['BRG', 'ORION'])}</td><td>${cuIn(`manut.${i}.motivo`, 't')}</td><td>${cuIn(`manut.${i}.equip`, 't')}</td><td>${sel(`manut.${i}.tipoMO`, c.par.mo.map((m) => m.nome))}</td><td>${cuIn(`manut.${i}.dias`, 'n')}</td><td>${cuIn(`manut.${i}.valor`, 'm')}</td><td><b data-calc="mmo|${i}"></b></td><td><b data-calc="mdes|${i}"></b></td><td><b data-calc="mtot|${i}"></b></td><td><button class="btn mini" data-act="cu-del" data-l="manut" data-i="${i}">Excluir</button></td></tr>`).join('') || '<tr><td class="txt" colspan="11">Nenhum serviço (pronto para quando precisar).</td></tr>'}
      </tbody></table></div><p class="nota">Deslocamento = distância × média de R$/km do combustível + pedágio. MO = salário ÷ 30 × dias.</p></section>`;
  }
  function cuTabForn() {
    const c = custosCfg();
    return CU_GRUPOS.map(([g, rot]) => `<section class="card"><h2>${rot}</h2>
      ${(c.forn[g] || []).map((f, i) => `<div class="cab"><span>${esc(f)}</span><button class="btn mini" data-act="cu-del-forn" data-g="${g}" data-i="${i}">Remover</button></div>`).join('') || '<p class="nota">Nenhum fornecedor.</p>'}
      <div class="form"><label>Adicionar fornecedor (parte do nome como está no Teknisa)<input id="cf-${g}"></label></div>
      <div class="acoes"><button class="btn" data-act="cu-add-forn" data-g="${g}">Adicionar</button></div></section>`).join('') +
      '<p class="nota">O sistema soma os títulos do contas a pagar cujo fornecedor contém o nome cadastrado. Se trocar de fornecedor, cadastre o novo aqui.</p>';
  }
  function cuCalc() {
    const c = custosCfg(), comb = F.combustivel(c.comb), media = F.mediaRsKm(comb);
    const ord = c.comb.filter((x) => x.data).slice().sort((a, b) => (a.data < b.data ? -1 : 1));
    const byData = (i) => comb[ord.indexOf(c.comb[i])] || {};
    document.querySelectorAll('[data-calc]').forEach((el) => {
      const [t, a, b] = el.dataset.calc.split('|'); let v = '';
      if (t === 'un') { const x = F.consumoLinha(c[a][Number(b)] || {}); v = x.unit ? F.brl(x.unit).replace('R$ ', 'R$ ') : '—'; }
      else if (t === 'ctot' || t === 'cdif' || t === 'ckml' || t === 'crskm') {
        const x = byData(Number(a)); const f = { ctot: x.total ? F.brl(x.total) : '—', cdif: x.dif || '—', ckml: x.kml || '—', crskm: x.rskm ? String(x.rskm).replace('.', ',') : '—' }; v = f[t];
      } else if (t === 'media') v = media ? String(Math.round(media * 10000) / 10000).replace('.', ',') : '—';
      else if (t === 'dia') v = F.brl(((Number((c.par.mo[Number(a)] || {}).salario) || 0) / 30));
      else if (t === 'mmo' || t === 'mdes' || t === 'mtot') {
        const m = F.manutencao(c.manut[Number(a)] || {}, c.par, media); v = F.brl({ mmo: m.mo, mdes: m.desl, mtot: m.total }[t]);
      }
      el.textContent = v;
    });
    const rs = $('#cu-res'); if (rs) rs.innerHTML = cuTabelaRes(cuResumo(cuAno));
  }
  function pCustos() {
    const c = custosCfg(), vazio = !c.luz.length && !c.agua.length && !c.comb.length;
    const corpo = { ref: cuTabRef, ea: cuTabEA, comb: cuTabComb, man: cuTabMan, forn: cuTabForn }[cuTab]();
    setTimeout(cuCalc, 0);
    return titulo('Custos mensais', 'Gás, lixo, coifa, Ceasa, luz, água, combustível e manutenção') + `
      <section class="card"><div class="form">
        <label>Ano<select id="cu-ano">${[0, 1, 2].map((k) => new Date().getFullYear() - k).map((a) => `<option ${a === cuAno ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <label>Mês dos custos<select id="cu-modo"><option value="venc" ${fatModo === 'venc' ? 'selected' : ''}>Mês do vencimento</option><option value="comp" ${fatModo === 'comp' ? 'selected' : ''}>Competência (mês anterior ao vencimento)</option></select></label></div>
        <div class="acoes">${CU_ABAS.map(([k, r]) => `<button class="btn ${k === cuTab ? 'pri' : ''}" data-act="cu-aba" data-k="${k}">${r}</button>`).join('')}</div>
        ${vazio ? '<div class="acoes"><button class="btn" data-act="cu-seed">Carregar histórico da planilha (luz, água, combustível)</button></div>' : ''}</section>
      ${corpo}
      <div class="acoes"><button class="btn pri" data-act="salvar-custos">Salvar custos</button></div>`;
  }
  async function salvarCustos() {
    const c = JSON.parse(JSON.stringify(custosCfg()));
    ['luz', 'agua', 'comb'].forEach((k) => { c[k] = c[k].filter((x) => x.data).sort((a, b) => (a.data < b.data ? -1 : 1)); });
    await db.collection('config').doc('custos').set({ valor: c });
    await carrega(); draftCustos = null; pg(); toast('Custos salvos.');
  }
  async function cuSeed() {
    const r = await fetch('seed_custos.json?v=' + VERSAO); if (!r.ok) throw new Error('Não achei o arquivo do histórico.');
    const s = await r.json(), c = custosCfg();
    c.luz = s.luz; c.agua = s.agua; c.comb = s.comb;
    pg(); toast('Histórico carregado. Confira e clique em Salvar custos.');
  }

  // ---------------------------------------------------------------- Empréstimos
  let draftEmp = null;
  const empItens = () => (draftEmp || (S.config.emprestimos || {}).itens || []);
  function empCfg() { if (!draftEmp) draftEmp = JSON.parse(JSON.stringify((S.config.emprestimos || {}).itens || [])); return draftEmp; }
  const EMP_PLANILHA = { nome: 'Empréstimo Sicoob (contrato 12/11/2026)', empresa: 'DBSB', valor: 70000, taxa: 3.5, parcelas: 2, data: '2026-11-12', iof: 534.58, tac: 350, seguro: 725.34 };
  function empTabela(e) {
    const r = F.emprestimo(e);
    if (!r.parcelas.length) return '<p class="nota">Preencha valor, taxa, parcelas e data do contrato.</p>';
    return `<div class="kpis">${kpi('Valor da parcela', F.brl(r.valorParcela))}${kpi('Total de juros', F.brl(r.totalJuros))}${kpi('Total pago', F.brl(r.totalPago))}${kpi('Valor líquido recebido', F.brl(r.liquido), 'valor − IOF − TAC − seguro')}</div>
      <div class="rolagem"><table><thead><tr><th class="txt">Parcela</th><th class="txt">Vencimento</th><th>Dias</th><th>Saldo inicial</th><th>Juros</th><th>Amortização</th><th>Valor da parcela</th><th>Saldo final</th></tr></thead><tbody>
      ${r.parcelas.map((p) => `<tr><td class="txt">${p.n}</td><td class="txt">${F.fmtData(p.venc)}</td><td>${p.dias}</td><td>${F.brl(p.saldoIni)}</td><td>${F.brl(p.juros)}</td><td>${F.brl(p.amort)}</td><td>${F.brl(p.parcela)}</td><td>${F.brl(p.saldoFin)}</td></tr>`).join('')}
      </tbody></table></div>`;
  }
  function pEmprestimos() {
    const l = empCfg();
    const inp = (i, c, k) => { const v = l[i][c]; return k === 'm' ? `<input class="moeda" inputmode="decimal" data-em="${i}|${c}" data-k="n" value="${v ? esc(F.brl(v)) : ''}">` : k === 'd' ? `<input type="date" data-em="${i}|${c}" value="${esc(v || '')}">` : k === 'n' ? `<input inputmode="decimal" data-em="${i}|${c}" data-k="n" value="${esc(cuNum(v))}">` : `<input data-em="${i}|${c}" value="${esc(v || '')}">`; };
    return titulo('Empréstimos', 'Tabela Price, igual à aba AR da planilha') + `
      <div class="acoes"><button class="btn" data-act="emp-add">+ Novo empréstimo</button>${l.length ? '' : '<button class="btn" data-act="emp-planilha">Cadastrar o da planilha</button>'}<button class="btn pri" data-act="salvar-emp">Salvar empréstimos</button></div>
      ${l.map((e, i) => `<section class="card"><div class="cab"><h2>${esc(e.nome || 'Empréstimo ' + (i + 1))}</h2><button class="btn mini" data-act="emp-del" data-i="${i}">Excluir</button></div>
        <div class="form"><label>Nome${inp(i, 'nome', 't')}</label>
        <label>Empresa<select data-em="${i}|empresa"><option ${e.empresa === 'DBSB' ? 'selected' : ''}>DBSB</option><option ${e.empresa === '3AB' ? 'selected' : ''}>3AB</option></select></label>
        <label>Valor contratado${inp(i, 'valor', 'm')}</label><label>Taxa ao mês (%)${inp(i, 'taxa', 'n')}</label><label>Nº de parcelas${inp(i, 'parcelas', 'n')}</label>
        <label>Data do contrato${inp(i, 'data', 'd')}</label><label>IOF (R$)${inp(i, 'iof', 'm')}</label><label>TAC (R$)${inp(i, 'tac', 'm')}</label><label>Seguro (R$)${inp(i, 'seguro', 'm')}</label></div>
        <div id="em-res-${i}">${empTabela(e)}</div></section>`).join('') || '<section class="card"><p class="nota">Nenhum empréstimo cadastrado.</p></section>'}
      <p class="nota">Vencimento = mesmo dia do mês seguinte (se cair em fim de semana, vai para segunda). Juros por dias corridos: (1 + taxa)^(dias÷30) − 1. A planilha antiga calculava o valor líquido subtraindo percentuais (dava R$ 69.999,98); aqui o líquido é valor − IOF − TAC − seguro. Os juros do mês podem entrar no custo financeiro da DRE.</p>`;
  }
  async function salvarEmp() { await db.collection('config').doc('emprestimos').set({ valor: { itens: empCfg() } }); await carrega(); draftEmp = null; pg(); toast('Empréstimos salvos.'); }

  // ---------------------------------------------------------------- Tarifas bancárias
  let tarAno = new Date().getFullYear(), draftTar = null;
  const tarCfg = () => draftTar || (draftTar = JSON.parse(JSON.stringify(S.config.tarifas || {})));
  const grupoDeConta = (c) => (/^dbsb/i.test(String(c).trim()) ? 'DBSB' : '3AB');
  const tarContas = () => [...new Set(S.saldos.map((s) => s.banco).concat(Object.keys(tarCfg()[tarAno] || {})))].filter(Boolean);
  const tarVal = (c, t, m) => (((tarCfg()[tarAno] || {})[c] || {})[t] || {})[m];
  function tarSet(c, t, m, v) { const d = tarCfg(); d[tarAno] = d[tarAno] || {}; d[tarAno][c] = d[tarAno][c] || {}; d[tarAno][c][t] = d[tarAno][c][t] || {}; d[tarAno][c][t][m] = v; }
  function tarSubtotal(c, m) { return F.round2(Object.values((tarCfg()[tarAno] || {})[c] || {}).reduce((s, ms) => s + (Number((ms || {})[m]) || 0), 0)); }
  function tarCalc() {
    document.querySelectorAll('[data-ts]').forEach((el) => { const [c, m] = el.dataset.ts.split('|'); const v = m === 'ac' ? MES3.reduce((s, _, i) => s + tarSubtotal(c, i + 1), 0) : tarSubtotal(c, Number(m)); el.textContent = v ? F.brl(F.round2(v)) : '—'; });
    const g = F.tarifasAno(tarCfg(), tarAno, grupoDeConta);
    const t = $('#tar-tot'); if (t) t.innerHTML = `<tr><td class="txt nw">DBSB</td>${g.DBSB.map((x) => `<td>${x ? F.brl(x) : '—'}</td>`).join('')}<td><b>${F.brl(soma12(g.DBSB))}</b></td></tr><tr><td class="txt nw">3AB (M e F)</td>${g['3AB'].map((x) => `<td>${x ? F.brl(x) : '—'}</td>`).join('')}<td><b>${F.brl(soma12(g['3AB']))}</b></td></tr><tr class="total"><td class="txt nw">TOTAL</td>${g.DBSB.map((x, i) => `<td>${F.brl(F.round2(x + g['3AB'][i]))}</td>`).join('')}<td><b>${F.brl(F.round2(soma12(g.DBSB) + soma12(g['3AB'])))}</b></td></tr>`;
  }
  function pTarifas() {
    const contas = tarContas();
    const nomes = (c) => [...new Set(F.TARIFAS.concat(Object.keys(((tarCfg()[tarAno] || {})[c]) || {})))];
    setTimeout(tarCalc, 0);
    return titulo('Tarifas bancárias', 'Por conta e por mês, igual à planilha de tarifas') + `
      <section class="card"><div class="form"><label>Ano<select id="tar-ano">${[0, 1, 2].map((k) => new Date().getFullYear() - k).map((a) => `<option ${a === tarAno ? 'selected' : ''}>${a}</option>`).join('')}</select></label></div>
        <p class="nota">Dica: ao importar o extrato do Sicoob (tela Saldos), as tarifas do mês entram aqui sozinhas. Você também pode digitar.</p></section>
      <section class="card"><h2>Total por empresa</h2><div class="rolagem"><table>${cabMes('')}<tbody id="tar-tot"></tbody></table></div></section>
      ${contas.map((c) => `<section class="card"><h2>${esc(c)}</h2><div class="rolagem"><table>${cabMes('Tarifa')}<tbody>
        ${nomes(c).map((t) => `<tr><td class="txt nw">${esc(t)}</td>${MES3.map((_, i) => `<td><input class="mini" inputmode="decimal" data-tc="${esc(c)}|${esc(t)}|${i + 1}" value="${tarVal(c, t, i + 1) ? esc(cuNum(tarVal(c, t, i + 1))) : ''}"></td>`).join('')}<td></td></tr>`).join('')}
        <tr class="total"><td class="txt nw">SUBTOTAL</td>${MES3.map((_, i) => `<td data-ts="${esc(c)}|${i + 1}"></td>`).join('')}<td data-ts="${esc(c)}|ac"></td></tr></tbody></table></div>
        <div class="form"><label>Nova tarifa nesta conta<input id="tn-${esc(c)}" placeholder="Nome da tarifa"></label></div><div class="acoes"><button class="btn" data-act="tar-add" data-c="${esc(c)}">Adicionar tarifa</button></div></section>`).join('')}
      <div class="acoes"><button class="btn pri" data-act="salvar-tar">Salvar tarifas</button></div>`;
  }
  async function salvarTar() { await db.collection('config').doc('tarifas').set({ valor: tarCfg() }); await carrega(); draftTar = null; pg(); toast('Tarifas salvas.'); }
  async function gravaTarifasExtrato(conta, tarifas) {   // sobrescreve as células dos meses lidos (não duplica se importar de novo)
    if (!tarifas || !tarifas.length) return 0;
    const todo = JSON.parse(JSON.stringify(S.config.tarifas || {})), soma = {};
    tarifas.forEach((t) => { const k = t.data.slice(0, 4) + '|' + t.nome + '|' + Number(t.data.slice(5, 7)); soma[k] = F.round2((soma[k] || 0) + t.valor); });
    Object.entries(soma).forEach(([k, v]) => { const [a, t, m] = k.split('|'); todo[a] = todo[a] || {}; todo[a][conta] = todo[a][conta] || {}; todo[a][conta][t] = todo[a][conta][t] || {}; todo[a][conta][t][m] = v; });
    await db.collection('config').doc('tarifas').set({ valor: todo });
    return Object.keys(soma).length;
  }

  // ---------------------------------------------------------------- Faturamento: lanchonete e histórico
  const lanNomes = () => ((S.config.lanchonete || {}).clientes || []);
  function fatExtras(fat, un, zero) {
    const lan = F.lanchoneteAno(S, fatAno, lanNomes(), unidadeDe), us = Object.keys(lan);
    const h = (S.config.hist || {})[fatAno];
    const tab = (rot, v) => linhaMes(rot, v || zero);
    return `<section class="card"><h2>Lanchonete (separar da receita da 3AB)</h2>
      ${lanNomes().map((n, i) => `<div class="cab"><span>${esc(n)}</span><button class="btn mini" data-act="lan-del" data-i="${i}">Remover</button></div>`).join('') || '<p class="nota">Nenhum cliente cadastrado. Cadastre o nome (ou parte do nome) como aparece no contas a receber do Teknisa.</p>'}
      <div class="form"><label>Cliente da lanchonete<input id="lan-nome" placeholder="Parte do nome do cliente"></label></div>
      <div class="acoes"><button class="btn" data-act="lan-add">Adicionar</button></div>
      ${us.length ? `<div class="rolagem"><table>${cabMes('Unidade')}<tbody>${us.map((u) => tab('Lanchonete ' + u, lan[u]) + tab(u + ' sem lanchonete', MES3.map((_, i) => F.round2(((fat[u] || zero)[i] || 0) - lan[u][i])))).join('')}</tbody></table></div>` : ''}</section>
      <section class="card"><h2>Histórico da planilha (${fatAno})</h2>
      ${h ? `<div class="rolagem"><table>${cabMes('Grupo')}<tbody>${['DBSB', '3AB'].map((g) => tab(g + ' faturamento', (h[g] || {}).fat) + tab(g + ' impostos', (h[g] || {}).imp) + tab(g + ' encargos', (h[g] || {}).enc)).join('')}</tbody></table></div>
      <p class="nota">Usado na DRE nos meses em que não há contas a receber importado do Teknisa.</p>` : '<p class="nota">Sem histórico carregado.</p>'}
      <div class="acoes"><button class="btn" data-act="hist-seed">Carregar histórico da planilha (jan a nov/2026)</button><button class="btn" data-act="excel-fat">Baixar Excel do faturamento</button></div></section>`;
  }
  async function histSeed() {
    const r = await fetch('seed_hist.json?v=' + VERSAO); if (!r.ok) throw new Error('Não achei o arquivo do histórico.');
    const s = await r.json(), todo = { ...(S.config.hist || {}) };
    todo[s.ano] = { DBSB: s.DBSB, '3AB': s['3AB'] };
    await db.collection('config').doc('hist').set({ valor: todo }); await carrega(); pg(); toast('Histórico carregado.');
  }
  async function salvaLista(doc, valor) { await db.collection('config').doc(doc).set({ valor }); await carrega(); pg(); }

  // ---------------------------------------------------------------- Exportar para Excel (faturamento, DRE) e e-mail do painel
  async function exportaAbas(arquivo, abas) {
    const wb = new ExcelJS.Workbook();
    abas.forEach(([nome, cab, linhas]) => { const ws = wb.addWorksheet(nome); ws.addRow(cab); linhas.forEach((l) => ws.addRow(l)); if (ws.columns && ws.getRow) { try { ws.getRow(1).font = { bold: true }; ws.columns.forEach((c) => { c.width = 18; }); } catch (e) { /* formatação opcional */ } } });
    baixa(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), arquivo);
  }
  async function excelFat() {
    const fat = F.faturamentoAno(S, fatAno, unidadeDe), imp = F.impostosAno(S, fatAno, fatModo), zero = Array(12).fill(0);
    const ab = [['Faturamento', ['Empresa', ...MES3, 'Acumulado'], Object.keys(fat).map((u) => [u, ...fat[u], soma12(fat[u])])]];
    S.empresas.forEach((e) => { const d = imp[e.codigo] || { cats: {} }; ab.push(['Impostos ' + e.nome, ['Imposto', ...MES3, 'Acumulado'], Object.keys(d.cats).map((c) => [c, ...d.cats[c], soma12(d.cats[c])])]); });
    await exportaAbas(`faturamento_${fatAno}.xlsx`, ab);
  }
  async function excelDre() {
    const cab = ['Linha', 'DBSB', '3AB (M e F)', 'Grupo 3AB'], mes = [], c = dreCalc(dreAno, dreM, draftDre || dreEntSalva(dreAno, dreM));
    const ano = Array.from({ length: 12 }, (_, i) => dreCalc(dreAno, i + 1, dreEntSalva(dreAno, i + 1)));
    await exportaAbas(`dre_${dreAno}.xlsx`, [[`DRE ${MES3[dreM - 1]}-${dreAno}`, cab, DRE_LIN.map(([k, r]) => [r, c.dbsb[k], c.tres[k], c.grupo[k]])],
      ['Resultado mês a mês', ['Empresa', ...MES3, 'Acumulado'], [['DBSB', 'dbsb'], ['3AB', 'tres'], ['Grupo 3AB', 'grupo']].map(([n, k]) => [n, ...ano.map((x) => x[k].resultado), F.round2(ano.reduce((s, x) => s + x[k].resultado, 0))])]]);
  }
  function resumoTexto() {
    const { ab, soma, menor, rec } = resumoKpis(), ra = F.resumoAplic(aplicSalva()), hoje = F.hojeISO();
    const pp = F.periodos(ab, hoje), pr = F.periodos(rec, hoje);
    return `Painel financeiro - ${F.fmtData(hoje)}\n\nSaldo em bancos: ${F.brl(F.totalSaldos(S))}\nA pagar em aberto: ${F.brl(soma(ab))}\nA receber em aberto: ${F.brl(soma(rec))}\nMenor saldo projetado: ${F.brl(menor)}\nAplicações: ${F.brl(ra.atual)} (acima do limite: ${F.brl(ra.disponivel)})\n\nA pagar hoje: ${F.brl(pp.hoje.total)} | na semana: ${F.brl(pp.semana.total)} | no mês: ${F.brl(pp.mes.total)}\nA receber hoje: ${F.brl(pr.hoje.total)} | na semana: ${F.brl(pr.semana.total)} | no mês: ${F.brl(pr.mes.total)}`;
  }
  async function copiaResumo() {
    const t = resumoTexto();
    try { await navigator.clipboard.writeText(t); toast('Resumo copiado.'); } catch (e) { window.prompt('Copie o resumo:', t); }
  }
  function emailResumo() {
    const dest = ($('#em-dest') && $('#em-dest').value.trim()) || '';
    location.href = `mailto:${encodeURIComponent(dest)}?subject=${encodeURIComponent('Painel financeiro ' + F.fmtData(F.hojeISO()))}&body=${encodeURIComponent(resumoTexto())}`;
  }

  // ---------------------------------------------------------------- Crédito de CBS (NF-e de entrada)
  let cbsDocs = null, cbsErro = '', cbsMes = '', cbsPend = null, cbsPar = null, cbsAj = {}, cbsFil = { emp: '', regra: '', q: '' }, cbsLim = 150;
  const cbsParam = () => cbsPar || (cbsPar = JSON.parse(JSON.stringify(S.config.cbs || F.CBS_PADRAO)));
  const cbsChave = (it) => it.chave + '|' + it.n;
  async function inflateRaw(b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador é antigo para abrir ZIP. Atualize o navegador ou envie os XMLs soltos.');
    const ds = new DecompressionStream('deflate-raw'), w = ds.writable.getWriter(); w.write(b); w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }
  async function cbsCarrega() {
    try { cbsDocs = await lista('cbs'); cbsErro = ''; } catch (e) { cbsDocs = []; cbsErro = /permission|insufficient/i.test(String(e.message || e)) ? 'O Firebase ainda não liberou a coleção "cbs". Cole o arquivo firestore.rules (que vai no zip) em Firebase > Firestore > Regras e clique em Publicar.' : 'Erro ao ler os dados: ' + (e.message || e); }
    if (!cbsMes) { const ms = [...new Set(cbsDocs.map((d) => d.mes))].sort(); cbsMes = ms[ms.length - 1] || ''; }
  }
  const cbsItensMes = (mes) => (cbsDocs || []).filter((d) => d.mes === mes).flatMap((d) => d.itens.map((it) => ({ ...it, cnpj: d.cnpj, aj: cbsAj[cbsChave(it)] !== undefined ? cbsAj[cbsChave(it)] : it.aj })));
  const mesRot = (m) => (m ? m.slice(5) + '/' + m.slice(0, 4) : '');
  async function lerNFes(files) {
    const r = { notas: 0, dup: 0, ign: 0, erro: 0, itens: [], vistos: new Set() };
    const trata = (txt) => {
      let n; try { n = F.parseNFe(txt); } catch (e) { r.erro++; return; }
      if (!n) { r.ign++; return; }
      if (n.status && n.status !== '100') { r.ign++; return; }
      if (r.vistos.has(n.chave)) { r.dup++; return; }
      r.vistos.add(n.chave); r.notas++;
      n.itens.forEach((i) => r.itens.push({ ...i, chave: n.chave, cnpj: n.dest, crt: n.crt, nf: n.nf, data: n.data, en: n.en, ec: n.ec, aj: '' }));
    };
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer());
      if (/\.zip$/i.test(f.name)) { for (const x of await F.lerZip(buf, inflateRaw)) if (/\.xml$/i.test(x.nome)) trata(new TextDecoder('utf-8').decode(x.dados)); }
      else if (/\.xml$/i.test(f.name)) trata(new TextDecoder('utf-8').decode(buf));
    }
    return r;
  }
  async function cbsLer(files) {
    try {
      if (cbsDocs === null) await cbsCarrega();
      const r = await lerNFes(files), par = cbsParam(), g = {};
      r.itens.forEach((i) => { const k = i.data.slice(0, 7) + '|' + i.cnpj; (g[k] = g[k] || { mes: i.data.slice(0, 7), cnpj: i.cnpj, notas: new Set(), itens: 0 }); g[k].notas.add(i.chave); g[k].itens++; });
      cbsPend = { ...r, vistos: null, grupos: Object.values(g).map((x) => ({ mes: x.mes, cnpj: x.cnpj, notas: x.notas.size, itens: x.itens, nome: ((par.empresas || []).find((e) => e.cnpj === x.cnpj) || {}).nome || 'CNPJ não cadastrado' })) };
    } catch (e) { cbsPend = { erro: e.message || String(e) }; }
    pg();
  }
  async function cbsGravar() {
    const p = cbsPend; if (!p || p.erro || !p.itens.length) return;
    const g = {};
    p.itens.forEach((i) => { const k = i.data.slice(0, 7) + '|' + i.cnpj; (g[k] = g[k] || []).push(i); });
    const ops = [];
    Object.entries(g).forEach(([k, novos]) => {
      const [mes, cnpj] = k.split('|'), velhos = (cbsDocs || []).filter((d) => d.mes === mes && d.cnpj === cnpj), mapa = new Map();
      velhos.forEach((d) => d.itens.forEach((it) => mapa.set(cbsChave(it), it)));
      novos.forEach((it) => { const ant = mapa.get(cbsChave(it)); const { cnpj: _c, ...x } = it; mapa.set(cbsChave(it), { ...x, aj: ant ? ant.aj || '' : '' }); });
      velhos.forEach((d) => ops.push({ tipo: 'del', ref: db.collection('cbs').doc(d.id) }));
      const todos = [...mapa.values()];
      for (let i = 0, parte = 1; i < todos.length; i += 600, parte++) ops.push({ tipo: 'set', ref: db.collection('cbs').doc(`${mes}_${cnpj}_${parte}`), data: { mes, cnpj, itens: todos.slice(i, i + 600) } });
    });
    await lotes(ops);
    const ms = Object.keys(g).map((k) => k.split('|')[0]).sort(); cbsMes = ms[ms.length - 1];
    cbsPend = null; await cbsCarrega(); pg(); toast('Notas gravadas.');
  }
  async function cbsSalvaAj() {
    const ops = [];
    (cbsDocs || []).forEach((d) => {
      let mudou = false;
      d.itens.forEach((it) => { const k = cbsChave(it); if (cbsAj[k] !== undefined && cbsAj[k] !== (it.aj || '')) { it.aj = cbsAj[k]; mudou = true; } });
      if (mudou) { const { id, ...resto } = d; ops.push({ tipo: 'set', ref: db.collection('cbs').doc(id), data: resto }); }
    });
    await lotes(ops); cbsAj = {}; pg(); toast(ops.length ? 'Ajustes salvos.' : 'Nada para salvar.');
  }
  async function cbsSalvaPar() { await db.collection('config').doc('cbs').set({ valor: cbsParam() }); await carrega(); cbsPar = null; pg(); toast('Parâmetros salvos.'); }
  async function cbsApagaMes() {
    if (!cbsMes || !confirm(`Apagar todas as notas de ${mesRot(cbsMes)}?`)) return;
    await lotes((cbsDocs || []).filter((d) => d.mes === cbsMes).map((d) => ({ tipo: 'del', ref: db.collection('cbs').doc(d.id) })));
    cbsMes = ''; await cbsCarrega(); pg(); toast('Mês apagado.');
  }
  function cbsTabelas(res, par) {
    const emps = par.empresas || [], cab = emps.map((e) => `<th>${esc(e.nome.replace(/^3 AB Alimentação e Nutrição Ltda - /, '3AB '))}</th>`).join('');
    return `<section class="card"><h2>Crédito por empresa (${mesRot(cbsMes)})</h2><div class="rolagem"><table><thead><tr><th class="txt">Empresa</th><th class="txt">Regime</th><th>Notas</th><th>Itens</th><th>Valor líquido</th><th>CBS destacado (teste 2026)</th><th>Crédito estimado</th><th>Em revisão</th></tr></thead><tbody>
      ${res.empresas.map((e) => `<tr><td class="txt larga">${esc(e.nome)}</td><td class="txt nw">${esc(e.regime)}</td><td>${e.notas}</td><td>${e.itens}</td><td>${F.brl(e.liquido)}</td><td>${F.brl(e.destacado)}</td><td><b>${F.brl(e.credito)}</b></td><td>${F.brl(e.revisao)}</td></tr>`).join('')}
      <tr class="total"><td class="txt" colspan="2">Total</td><td>${res.total.notas}</td><td>${res.total.itens}</td><td>${F.brl(res.total.liquido)}</td><td>${F.brl(res.total.destacado)}</td><td>${F.brl(res.total.credito)}</td><td>${F.brl(res.total.revisao)}</td></tr></tbody></table></div></section>
      <section class="card"><h2>Crédito por tratamento tributário</h2><div class="rolagem"><table><thead><tr><th class="txt">Tratamento</th><th>Itens</th><th>Valor líquido</th>${cab}<th>Crédito total</th><th>Em revisão</th></tr></thead><tbody>
      ${res.tratamentos.map((t) => `<tr><td class="txt larga">${esc(t.trat)}</td><td>${t.itens}</td><td>${F.brl(t.liquido)}</td>${t.porEmpresa.map((v) => `<td>${F.brl(v)}</td>`).join('')}<td><b>${F.brl(t.credito)}</b></td><td>${F.brl(t.revisao)}</td></tr>`).join('')}</tbody></table></div>
      <p class="nota">Se "Classe não cadastrada" tiver itens, há um cClassTrib novo: cadastre em Parâmetros.</p></section>`;
  }
  function cbsParamHtml() {
    const p = cbsParam(), inp = (path, v, extra) => `<input data-cb="${path}" ${extra || ''} value="${esc(v == null ? '' : v)}">`;
    return `<details class="card"><summary><b>Parâmetros do cálculo</b> (alíquota, empresas, tratamentos)</summary>
      <div class="form"><label>Alíquota de referência da CBS (%)${inp('aliq', cuNum(p.aliq), 'data-k="n" inputmode="decimal"')}</label><label>Redutor de 2027 (p.p.)${inp('redutor', cuNum(p.redutor), 'data-k="n" inputmode="decimal"')}</label>
      <label>Base de cálculo<select data-cb="base" data-k="n"><option value="1" ${Number(p.base) === 1 ? 'selected' : ''}>Base informada na NF (vBC)</option><option value="2" ${Number(p.base) === 2 ? 'selected' : ''}>Valor líquido do item</option></select></label></div>
      <p class="nota">Alíquota efetiva usada: <b>${String(F.round2(F.cbsAliqEf(p) * 100)).replace('.', ',')}%</b></p>
      <h2>Empresas (CNPJ de destino)</h2><div class="rolagem"><table><thead><tr><th class="txt">CNPJ (só números)</th><th class="txt">Empresa</th><th class="txt">Regime</th><th class="txt">Toma crédito?</th></tr></thead><tbody>
      ${(p.empresas || []).map((e, i) => `<tr><td>${inp(`empresas.${i}.cnpj`, e.cnpj)}</td><td>${inp(`empresas.${i}.nome`, e.nome)}</td><td>${inp(`empresas.${i}.regime`, e.regime)}</td><td><select data-cb="empresas.${i}.toma">${['Sim', 'Não'].map((o) => `<option ${e.toma === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
      <div class="acoes"><button class="btn" data-act="cbs-add-emp">+ Empresa</button></div>
      <h2>Tratamento por cClassTrib</h2><div class="rolagem"><table><thead><tr><th class="txt">cClassTrib</th><th class="txt">CST</th><th class="txt">Tratamento</th><th>Redução (%)</th><th class="txt">Regra de crédito</th></tr></thead><tbody>
      ${(p.classes || []).map((c, i) => `<tr><td>${inp(`classes.${i}.c`, c.c)}</td><td>${inp(`classes.${i}.cst`, c.cst)}</td><td>${inp(`classes.${i}.trat`, c.trat)}</td><td>${inp(`classes.${i}.red`, cuNum(Math.round(cbsNumPct(c.red) * 100) / 100), 'data-k="p" inputmode="decimal"')}</td><td><select data-cb="classes.${i}.regra">${['Sim', 'Não', 'Revisar'].map((o) => `<option ${c.regra === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
      <div class="acoes"><button class="btn" data-act="cbs-add-classe">+ Tratamento</button><button class="btn pri" data-act="cbs-salvar-par">Salvar parâmetros</button><button class="btn" data-act="cbs-padrao">Voltar ao padrão</button></div></details>`;
  }
  const cbsNumPct = (x) => (Number(x) || 0) * 100;
  function cbsItensHtml(res, par) {
    const f = cbsFil, q = F.norm(f.q);
    let l = res.calc.filter((x) => (!f.emp || x.it.cnpj === f.emp) && (!f.regra || x.c.fim === f.regra) && (!q || F.norm(x.it.p + ' ' + x.it.en + ' ' + x.it.ncm).includes(q)));
    const total = l.length; l = l.slice(0, cbsLim);
    const emps = par.empresas || [];
    return `<section class="card"><h2>Itens das notas</h2><div class="form">
      <label>Empresa<select id="cbs-femp"><option value="">Todas</option>${emps.map((e) => `<option value="${e.cnpj}" ${f.emp === e.cnpj ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}</select></label>
      <label>Regra final<select id="cbs-freg"><option value="">Todas</option>${['Sim', 'Não', 'Revisar'].map((o) => `<option ${f.regra === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
      <label>Buscar (produto, fornecedor, NCM)<input id="cbs-fq" value="${esc(f.q)}" placeholder="Digite e tecle Enter"></label></div>
      <p class="nota">${total} itens encontrados${total > cbsLim ? `, mostrando os ${cbsLim} primeiros` : ''}. A coluna "Ajuste" sobrepõe a regra (e é mantida se você importar de novo).</p>
      <div class="rolagem"><table><thead><tr><th class="txt">Empresa</th><th class="txt">Data</th><th>NF</th><th class="txt">Fornecedor</th><th class="txt">Produto</th><th class="txt">NCM</th><th>Valor líquido</th><th class="txt">Tratamento</th><th>Base</th><th>CBS 2027</th><th class="txt">Regra</th><th class="txt">Ajuste</th><th>Crédito</th><th>Revisão</th><th class="txt">Alertas</th></tr></thead><tbody>
      ${l.map((x) => { const k = cbsChave(x.it); return `<tr><td class="txt nw">${esc(x.c.empresa.replace(/^3 AB Alimentação e Nutrição Ltda - /, '3AB '))}</td><td class="txt nw">${F.fmtData(x.it.data)}</td><td>${x.it.nf}</td><td class="txt larga">${esc(x.it.en)}</td><td class="txt larga">${esc(x.it.p)}</td><td class="txt nw">${esc(x.it.ncm)}</td><td>${F.brl(x.c.liq)}</td><td class="txt">${esc(x.c.trat)}</td><td>${F.brl(x.c.base)}</td><td>${F.brl(x.c.cbs)}</td><td class="txt">${x.c.regra}</td><td class="txt"><select data-cbaj="${esc(k)}">${['', 'Sim', 'Não', 'Revisar'].map((o) => `<option ${(x.it.aj || '') === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td><td>${F.brl(x.c.credito)}</td><td>${F.brl(x.c.revisao)}</td><td class="txt larga">${esc(x.c.alertas)}</td></tr>`; }).join('')}</tbody></table></div>
      <div class="acoes">${total > cbsLim ? '<button class="btn" data-act="cbs-mais">Mostrar mais 150</button>' : ''}<button class="btn pri" data-act="cbs-salvar-aj">Salvar ajustes</button></div></section>`;
  }
  function pCbs() {
    if (cbsDocs === null) { cbsCarrega().then(pg); return titulo('Crédito de CBS') + '<p class="nota">Carregando...</p>'; }
    const par = cbsParam(), meses = [...new Set(cbsDocs.map((d) => d.mes))].sort();
    const itens = cbsMes ? cbsItensMes(cbsMes) : [], res = F.cbsResumo(itens, par);
    const novaClasse = res.tratamentos.find((t) => t.trat === 'Classe não cadastrada');
    const semEmp = itens.some((i) => !(par.empresas || []).some((e) => e.cnpj === i.cnpj));
    const pend = cbsPend ? (cbsPend.erro ? `<div class="alerta erro"><b>ERRO</b><span>${esc(cbsPend.erro)}</span></div>` : `<div class="alerta ok"><b>LIDO</b><span>${cbsPend.notas} notas, ${cbsPend.itens.length} itens. ${cbsPend.dup ? cbsPend.dup + ' repetidas ignoradas. ' : ''}${cbsPend.ign ? cbsPend.ign + ' ignoradas (não autorizadas ou sem NF-e). ' : ''}</span></div>
      ${cbsPend.grupos.map((g) => `<div class="alerta info"><b>INFO</b><span>${mesRot(g.mes)} · ${esc(g.nome)}: ${g.notas} notas, ${g.itens} itens.</span></div>`).join('')}
      ${cbsPend.itens.length ? '<div class="acoes"><button class="btn pri" data-act="cbs-gravar">Gravar no sistema</button></div>' : ''}`) : '';
    return titulo('Crédito de CBS', 'Estimativa de crédito de CBS (2027) sobre as notas de entrada') + `
      ${cbsErro ? `<div class="alerta erro"><b>ERRO</b><span>${esc(cbsErro)}</span></div>` : ''}
      ${novaClasse && novaClasse.itens ? `<div class="alerta aviso"><b>AVISO</b><span>${novaClasse.itens} itens com cClassTrib novo. Cadastre em Parâmetros.</span></div>` : ''}
      ${semEmp ? '<div class="alerta aviso"><b>AVISO</b><span>Há notas para um CNPJ que não está cadastrado em Parâmetros.</span></div>' : ''}
      <section class="card"><h2>1. Importar notas de entrada (XML ou ZIP)</h2>
        <label class="soltar" style="cursor:pointer"><b>Escolha os ZIPs ou XMLs das NF-e</b><span class="nota">Pode marcar vários de uma vez (um ZIP por CNPJ). Notas repetidas e não autorizadas são ignoradas. Importar de novo só acrescenta o que falta e mantém seus ajustes.</span>
          <span class="btn pri" style="display:inline-flex;align-items:center;margin-top:8px">Escolher arquivos</span><input type="file" id="arq-cbs" accept=".zip,.xml" multiple></label>${pend}</section>
      ${meses.length ? `<section class="card"><div class="form"><label>Mês das notas<select id="cbs-mes">${meses.map((m) => `<option value="${m}" ${m === cbsMes ? 'selected' : ''}>${mesRot(m)}</option>`).join('')}</select></label></div>
        <div class="kpis">${kpi('Crédito de CBS estimado', F.brl(res.total.credito), `${res.total.notas} notas · ${res.total.itens} itens`)}${kpi('Em revisão (potencial máximo)', F.brl(res.total.revisao), 'depende do contador')}${kpi('Compras (valor líquido)', F.brl(res.total.liquido))}${kpi('CBS destacado nas NFs (teste 2026)', F.brl(res.total.destacado))}</div>
        <div class="acoes"><button class="btn" data-act="cbs-excel">Baixar Excel</button><button class="btn" data-act="cbs-apaga-mes">Apagar este mês</button></div></section>
        ${cbsTabelas(res, par)}` : '<section class="card"><p class="nota">Nenhuma nota importada ainda.</p></section>'}
      ${cbsParamHtml()}
      ${meses.length ? `<details class="card"><summary><b>Por NCM</b> (${res.ncm.length} NCMs)</summary><div class="rolagem"><table><thead><tr><th class="txt">NCM</th><th class="txt">Produto (exemplo)</th><th class="txt">Grupo</th><th>Itens</th><th>Valor líquido</th><th>Crédito</th><th>Em revisão</th></tr></thead><tbody>
        ${res.ncm.map((n) => `<tr><td class="txt nw">${esc(n.ncm)}</td><td class="txt larga">${esc(n.desc)}</td><td class="txt">${esc(n.grupo)}</td><td>${n.itens}</td><td>${F.brl(n.liquido)}</td><td>${F.brl(n.credito)}</td><td>${F.brl(n.revisao)}</td></tr>`).join('')}</tbody></table></div></details>${cbsItensHtml(res, par)}` : ''}
      <p class="nota">Crédito = base × alíquota efetiva × (1 − redução), só quando a regra final é "Sim". Fornecedor do Simples fica em "Revisar". Estimativa: confirme as regras com o contador.</p>`;
  }
  async function cbsExcel() {
    const par = cbsParam(), res = F.cbsResumo(cbsItensMes(cbsMes), par);
    await exportaAbas(`credito_cbs_${cbsMes}.xlsx`, [
      ['Resumo', ['Empresa', 'CNPJ', 'Regime', 'Notas', 'Itens', 'Valor líquido', 'CBS destacado', 'Crédito estimado', 'Em revisão'], res.empresas.map((e) => [e.nome, e.cnpj, e.regime, e.notas, e.itens, e.liquido, e.destacado, e.credito, e.revisao]).concat([['Total', '', '', res.total.notas, res.total.itens, res.total.liquido, res.total.destacado, res.total.credito, res.total.revisao]])],
      ['Por tratamento', ['Tratamento', 'Itens', 'Valor líquido', ...par.empresas.map((e) => e.nome), 'Crédito total', 'Em revisão'], res.tratamentos.map((t) => [t.trat, t.itens, t.liquido, ...t.porEmpresa, t.credito, t.revisao])],
      ['Por NCM', ['NCM', 'Produto', 'Grupo', 'Itens', 'Valor líquido', 'Crédito', 'Em revisão'], res.ncm.map((n) => [n.ncm, n.desc, n.grupo, n.itens, n.liquido, n.credito, n.revisao])],
      ['Itens', ['Empresa', 'Data', 'NF', 'Fornecedor', 'CNPJ fornecedor', 'Regime fornecedor', 'Produto', 'NCM', 'CFOP', 'Valor líquido', 'Tratamento', 'Base', 'CBS 2027', 'Regra', 'Ajuste', 'Final', 'Crédito', 'Em revisão', 'Alertas'],
        res.calc.map((x) => [x.c.empresa, x.it.data, x.it.nf, x.it.en, x.it.ec, x.it.crt === '1' || x.it.crt === '2' ? 'Simples Nacional' : x.it.crt === '3' ? 'Regime normal' : 'Não informado', x.it.p, x.it.ncm, x.it.cf, x.c.liq, x.c.trat, x.c.base, F.round2(x.c.cbs), x.c.regra, x.it.aj || '', x.c.fim, F.round2(x.c.credito), F.round2(x.c.revisao), x.c.alertas])],
    ]);
  }

  // ---------------------------------------------------------------- Apagar lançamentos (por aba e geral)
  const delTodos = async (col, filtroFn) => { const l = (await lista(col)).filter(filtroFn || (() => true)); await lotes(l.map((x) => ({ tipo: 'del', ref: db.collection(col).doc(x.id) }))); };
  const delCfg = (n) => db.collection('config').doc(n).delete();
  const APAGAR = {
    contas: { rot: 'contas a pagar', desc: 'Apaga todos os títulos a pagar, o histórico de importações do contas a pagar e as estimativas por dia.', fn: async () => { await delTodos('titulos', ehPagar); await delTodos('imports', (i) => (i.tipo || 'pagar') === 'pagar'); await delTodos('ajustes'); } },
    receber: { rot: 'contas a receber', desc: 'Apaga todos os títulos a receber e o histórico de importações do contas a receber.', fn: async () => { await delTodos('titulos', (t) => t.tipo === 'receber'); await delTodos('imports', (i) => i.tipo === 'receber'); } },
    saldos: { rot: 'saldos e entradas', desc: 'Apaga os saldos dos bancos e as entradas previstas do fluxo de caixa.', fn: async () => { await substitui('saldos', []); await substitui('entradas', []); await delCfg('data_saldo'); } },
    aplic: { rot: 'aplicações', desc: 'Apaga as aplicações e os resgates. O limite é mantido.', fn: async () => { const ap = aplicSalva(); await db.collection('config').doc('aplicacoes').set({ valor: { itens: [], resgates: [], limite: ap.limite, atualizado: '' } }); } },
    fat: { rot: 'histórico e lanchonete', desc: 'Apaga o histórico da planilha e a lista de clientes da lanchonete. O faturamento dos títulos a receber não é apagado aqui (apague em Contas a receber).', fn: async () => { await delCfg('hist'); await delCfg('lanchonete'); } },
    dre: { rot: 'valores da DRE', desc: 'Apaga os valores digitados da DRE (custos, folha, despesas etc.).', fn: async () => { await delCfg('dre'); } },
    custos: { rot: 'custos mensais', desc: 'Apaga refeições, coifa, luz, água, combustível, manutenção e a lista de fornecedores (volta ao padrão).', fn: async () => { await delCfg('custos'); } },
    emp: { rot: 'empréstimos', desc: 'Apaga todos os empréstimos cadastrados.', fn: async () => { await delCfg('emprestimos'); } },
    cbs: { rot: 'notas do crédito de CBS', desc: 'Apaga todas as notas importadas (todos os meses), os ajustes e os parâmetros do crédito de CBS.', fn: async () => { await delTodos('cbs'); await delCfg('cbs'); cbsDocs = null; cbsMes = ''; cbsPar = null; cbsAj = {}; cbsPend = null; } },
    tar: { rot: 'tarifas bancárias', desc: 'Apaga todas as tarifas lançadas.', fn: async () => { await delCfg('tarifas'); } },
  };
  function apagarBloco(p) {
    if (!ehAdmin()) return '';
    if (p === 'cadastros') return `<section class="card"><h2>Apagar TUDO (todas as abas)</h2><p class="nota">Apaga contas a pagar e a receber, saldos, aplicações, histórico, DRE, custos, empréstimos e tarifas. Mantém as empresas, os usuários e o seu login. Não dá para desfazer.</p>
      <div class="form"><label>Para confirmar, digite APAGAR<input id="apagar-confirma" autocomplete="off"></label></div>
      <div class="acoes"><button class="btn" data-act="apagar-tudo" style="color:#b3261e;border-color:#b3261e">Apagar tudo</button></div></section>`;
    const a = APAGAR[p]; if (!a) return '';
    return `<section class="card"><h2>Apagar lançamentos desta aba</h2><p class="nota">${a.desc}</p><div class="acoes"><button class="btn" data-act="apagar" data-k="${p}" style="color:#b3261e;border-color:#b3261e">Apagar ${a.rot}</button></div></section>`;
  }
  function zeraRascunhos() { draftDre = null; draftCustos = null; draftEmp = null; draftTar = null; foco = null; bxSel = new Set(); diaSel = diaSelRec = null; pendentes = []; recPend = []; }
  async function apagarAba(k) {
    const a = APAGAR[k]; if (!a) return;
    if (!confirm(`Apagar ${a.rot}?\n\n${a.desc}\n\nNão dá para desfazer.`)) return;
    if (!confirm('Tem certeza? Esta é a segunda confirmação.')) return;
    await a.fn(); await carrega(); zeraRascunhos(); pg(); toast(`Apagado: ${a.rot}.`);
  }
  async function apagarTudo() {
    if (($('#apagar-confirma').value || '').trim().toUpperCase() !== 'APAGAR') { toast('Digite APAGAR para confirmar.', true); return; }
    if (!confirm('Apagar TUDO, em todas as abas? Não dá para desfazer.')) return;
    for (const k of Object.keys(APAGAR)) await APAGAR[k].fn();
    await carrega(); zeraRascunhos(); pg(); toast('Todos os lançamentos foram apagados.');
  }

  // ---------------------------------------------------------------- Aplicações
  // leitura de PDF no navegador (pdf.js, carregado só quando preciso)
  async function pdfJs() {
    if (window.pdfjsLib) return window.pdfjsLib;
    await new Promise((ok, no) => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'; sc.onload = ok; sc.onerror = () => no(new Error('Não consegui carregar o leitor de PDF (sem internet?).')); document.head.appendChild(sc); });
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    return window.pdfjsLib;
  }
  async function textoPdf(file) {
    const lib = await pdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    let out = '';
    for (let p = 1; p <= doc.numPages; p++) {
      const items = (await (await doc.getPage(p)).getTextContent()).items.filter((x) => x.str && x.str.trim());
      const linhas = [];
      items.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4]);
      items.forEach((it) => {
        const y = it.transform[5], l = linhas.find((z) => Math.abs(z.y - y) < 3);
        if (l) l.it.push(it); else linhas.push({ y, it: [it] });
      });
      linhas.sort((a, b) => b.y - a.y).forEach((l) => { out += l.it.sort((a, b) => a.transform[4] - b.transform[4]).map((x) => x.str).join(' ') + '\n'; });
    }
    return out;
  }
  const empDoPdf = (d) => { const num = F.norm(d.conta); const sd = S.saldos.find((x) => num && F.norm(x.conta).includes(num)); return (sd && unidadeDoBanco(sd.banco)) || unidades().find((u) => prim(u) === prim(d.titular)) || unidades()[0]; };
  async function lerAplicPdfs(files) {
    aplicPdfPend = [];
    for (const f of files) {
      try { const d = F.parseAplicPdf(await textoPdf(f)); aplicPdfPend.push({ nome: f.name, d, empresa: empDoPdf(d) }); }
      catch (e) { aplicPdfPend.push({ nome: f.name, erro: e.message || String(e) }); }
    }
    pg();
  }
  function blocoAplicPdf() {
    const prev = aplicPdfPend.map((p, i) => p.erro ? `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: ${esc(p.erro)}</span></div>` : `<div class="alerta ok"><b>LIDO</b><span>Aplicação nº ${esc(p.d.num)} (${esc(p.d.titular)}): posição em ${F.fmtData(p.d.posicao)}, bruto ${F.brl(p.d.bruto)}, disponível (líquido) ${p.d.liquido == null ? '—' : F.brl(p.d.liquido)}. Rendimento do período: ${F.brl(p.d.rendimento)} em ${p.d.dias} dias.</span></div>
      <div class="form"><label>Empresa (CNPJ)<select data-apsel="${i}">${unidades().map((x) => `<option ${x === p.empresa ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div>`).join('');
    const ok = aplicPdfPend.some((p) => !p.erro);
    return `<section class="card"><h2>Atualizar pelos extratos de aplicação (PDF)</h2>
      <label class="soltar" style="cursor:pointer"><b>Escolha os PDFs "Extrato de apropriação diária" do Sicoob</b>
        <span class="nota">Pode marcar vários, um por aplicação. Atualiza o valor atual de cada aplicação.</span>
        <span class="btn pri" style="display:inline-flex;align-items:center;margin-top:8px">Escolher PDFs</span>
        <input type="file" id="arq-aplic" accept=".pdf,application/pdf" multiple></label>
      ${prev}${ok ? '<div class="acoes"><button class="btn pri" data-act="gravar-aplic-pdf">Gravar valores atuais</button></div>' : ''}</section>`;
  }
  async function gravarAplicPdf() {
    const ap = aplicSalva(), itens = ap.itens.map((a) => ({ ...a }));
    let nov = 0, atu = 0;
    aplicPdfPend.filter((p) => !p.erro).forEach((p) => {
      const d = p.d, it = itens.find((a) => String(a.num) === d.num && a.empresa === p.empresa);
      if (it) { it.atual = d.bruto; it.liquido = d.liquido; it.posicao = d.posicao; if (!it.data) it.data = d.data; atu++; }
      else { itens.push({ empresa: p.empresa, num: d.num, data: d.data, investido: d.anterior == null ? d.bruto : d.anterior, atual: d.bruto, liquido: d.liquido, posicao: d.posicao, cdi: '' }); nov++; }
    });
    await db.collection('config').doc('aplicacoes').set({ valor: { ...ap, itens, atualizado: F.agoraLocal() } });
    aplicPdfPend = []; draftAplic = null;
    await carrega(); pg();
    toast(`${atu} aplicação(ões) atualizada(s), ${nov} nova(s). Confira o valor "Investido" das novas.`);
  }

  const APLIC_PADRAO = { itens: [], resgates: [], limite: 550000 };
  const aplicSalva = () => ({ ...APLIC_PADRAO, ...(S.config.aplicacoes || {}) });
  const num = (v) => Number(F.parseNum(v)) || 0;
  const mv = (v) => (v === '' || v == null || !Number.isFinite(Number(F.parseNum(v))) ? '' : F.brl(Number(F.parseNum(v))));
  const campo = (d, i, c, v, extra) => `<input ${extra || ''} data-d="${d}" data-i="${i}" data-c="${c}" value="${esc(v == null ? '' : v)}">`;

  function pAplic() {
    const ap = aplicSalva();
    if (!draftAplic) draftAplic = ap.itens.map((a) => ({ ...a }));
    if (!draftResg) draftResg = ap.resgates.map((r) => ({ ...r }));
    if (draftLimite == null) draftLimite = F.brl(ap.limite);
    const nomes = unidades();
    const r = F.resumoAplic({ itens: ap.itens, limite: ap.limite });
    const sm = F.simulaAplic(num(sim.valor), num(sim.taxa) / 100, Number(sim.dias) || 0);
    const comp = (c) => `<td>${F.brl(c)}</td>`;
    return titulo('Aplicações') + `
      ${blocoAplicPdf()}
      <section class="kpis">
        ${kpi('Total investido', F.brl(r.investido))}
        ${kpi('Total atual', F.brl(r.atual), 'rendimento ' + F.brl(r.rend))}
        ${kpi('Limite para retirada', F.brl(r.limite), 'barra: não usar esse valor')}
        ${kpi('Disponível acima do limite', F.brl(r.disponivel), '', r.disponivel < 0)}
      </section>
      <section class="card"><h2>Total por empresa</h2>
        ${r.lista.length ? `<div class="rolagem"><table><thead><tr><th>Empresa</th><th>Aplicações</th><th>Investido</th><th>Atual</th><th>Rendimento</th></tr></thead><tbody>
        ${r.lista.map((x) => `<tr><td>${esc(x.empresa)}</td><td>${x.n}</td>${comp(x.investido)}${comp(x.atual)}${comp(x.rend)}</tr>`).join('')}
        <tr class="total"><td>Total</td><td>${r.lista.reduce((s, x) => s + x.n, 0)}</td>${comp(r.investido)}${comp(r.atual)}${comp(r.rend)}</tr></tbody></table></div>` : '<p class="nota">Nenhuma aplicação cadastrada ainda.</p>'}
      </section>
      <section class="card"><h2>Aplicações</h2>
        <p class="nota">Digite o valor atual de cada aplicação quando atualizar o extrato do Sicoob.</p>
        <div class="rolagem"><table><thead><tr><th class="txt">Empresa</th><th>Nº</th><th class="txt">Data</th><th>Investido</th><th>Valor atual (bruto)</th><th>Líquido</th><th class="txt">Posição em</th><th>% CDI</th><th></th></tr></thead><tbody>
        ${draftAplic.map((a, i) => `<tr><td class="txt"><select data-d="aplic" data-i="${i}" data-c="empresa">${(nomes.includes(a.empresa) || !a.empresa ? nomes : [...nomes, a.empresa]).map((n) => `<option ${n === a.empresa ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></td>
          <td>${campo('aplic', i, 'num', a.num, 'inputmode="numeric" style="min-width:70px"')}</td>
          <td class="txt"><input type="date" data-d="aplic" data-i="${i}" data-c="data" value="${esc(a.data || '')}"></td>
          <td>${campo('aplic', i, 'investido', mv(a.investido), 'class="moeda" inputmode="decimal"')}</td>
          <td>${campo('aplic', i, 'atual', mv(a.atual), 'class="moeda" inputmode="decimal"')}</td>
          <td>${a.liquido == null ? '—' : F.brl(a.liquido)}</td><td class="txt nw">${a.posicao ? F.fmtData(a.posicao) : '—'}</td>
          <td>${campo('aplic', i, 'cdi', a.cdi, 'inputmode="decimal" style="min-width:70px"')}</td>
          <td><button class="btn mini" data-act="del-aplic" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}
        </tbody></table></div>
        <div class="form"><label>Limite para retirada (R$)<input id="ap-limite" class="moeda" inputmode="decimal" value="${esc(draftLimite)}"></label></div>
        <div class="acoes"><button class="btn" data-act="add-aplic">Adicionar aplicação</button><button class="btn pri" data-act="salvar-aplic">Salvar aplicações</button></div>
      </section>
      <section class="card"><h2>Histórico de resgates</h2>
        <div class="rolagem"><table><thead><tr><th class="txt">Data</th><th class="txt">Aplicação</th><th>Valor</th><th class="txt">Motivo</th><th class="txt">Voltou para</th><th></th></tr></thead><tbody>
        ${draftResg.map((x, i) => `<tr><td class="txt"><input type="date" data-d="resg" data-i="${i}" data-c="data" value="${esc(x.data || '')}"></td>
          <td class="txt">${campo('resg', i, 'aplicacao', x.aplicacao, 'class="esq"')}</td>
          <td>${campo('resg', i, 'valor', mv(x.valor), 'class="moeda" inputmode="decimal"')}</td>
          <td class="txt">${campo('resg', i, 'motivo', x.motivo, 'class="esq"')}</td>
          <td class="txt">${campo('resg', i, 'retorno', x.retorno, 'class="esq"')}</td>
          <td><button class="btn mini" data-act="del-resg" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}
        </tbody></table></div>
        <div class="acoes"><button class="btn" data-act="add-resg">Registrar resgate</button><button class="btn pri" data-act="salvar-aplic">Salvar</button></div>
      </section>
      <section class="card"><h2>Simulador de aplicação</h2>
        <div class="form"><label>Valor (R$)<input id="sim-valor" class="moeda" inputmode="decimal" value="${esc(mv(sim.valor))}"></label>
          <label>Taxa ao ano (%)<input id="sim-taxa" inputmode="decimal" value="${esc(sim.taxa)}"></label>
          <label>Dias<input id="sim-dias" inputmode="numeric" value="${esc(sim.dias)}"></label></div>
        <div id="sim-res">${simHtml(sm)}</div>
      </section>`;
  }
  function simHtml(sm) {
    return `<div class="rolagem"><table><thead><tr><th></th><th>Bruto</th><th>Líquido</th></tr></thead><tbody>
      <tr><td>Por ano</td><td>${F.brl(sm.ano)}</td><td>${F.brl(sm.liqAno)}</td></tr>
      <tr><td>Por mês</td><td>${F.brl(sm.mes)}</td><td>${F.brl(sm.liqMes)}</td></tr>
      <tr><td>Por dia útil</td><td>${F.brl(sm.dia)}</td><td>${F.brl(sm.liqDia)}</td></tr></tbody></table></div>
      <p class="nota">IR de ${(sm.ir * 100).toLocaleString('pt-BR')}% (tabela: até 180 dias 22,5% · 181 a 360 dias 20% · 361 a 720 dias 17,5% · acima 15%).</p>`;
  }
  async function salvarAplic() {
    const itens = draftAplic.filter((a) => a.empresa).map((a) => ({ empresa: a.empresa, num: a.num || '', data: a.data || '', investido: num(a.investido), atual: num(a.atual), cdi: a.cdi || '', liquido: a.liquido == null ? null : a.liquido, posicao: a.posicao || '' }));
    const resgates = draftResg.filter((x) => x.data || x.valor).map((x) => ({ data: x.data || '', aplicacao: x.aplicacao || '', valor: num(x.valor), motivo: x.motivo || '', retorno: x.retorno || '' }));
    const limite = num($('#ap-limite') ? $('#ap-limite').value : draftLimite);
    await db.collection('config').doc('aplicacoes').set({ valor: { itens, resgates, limite, atualizado: F.agoraLocal() } });
    await carrega();
    pg();
    toast('Aplicações salvas.');
  }

  // ---------------------------------------------------------------- Saldos e fluxo
  function pSaldos() {
    if (!draftSaldos) draftSaldos = S.saldos.map((s) => ({ banco: s.banco, conta: s.conta, valor: s.valor }));
    if (!draftEntradas) draftEntradas = S.entradas.filter((e) => e.origem !== 'teknisa').map((e) => ({ dia: e.dia, descricao: e.descricao, valor: e.valor, origem: e.origem || 'manual' }));
    const tot = F.round2(draftSaldos.reduce((s, x) => s + (Number(x.valor) || 0), 0));
    const f = F.fluxo(S);
    const totRec = F.round2(F.abertosRec(S).reduce((s, t) => s + t.valor, 0));
    return titulo('Saldos e fluxo de caixa') + `
      ${blocoExtrato()}
      <div class="linhas">
        <section class="card"><h2>Saldos bancários</h2>
          <div class="form"><label>Conferido em<input type="date" id="d-saldo" value="${F.dataSaldo(S)}"></label></div>
          <div class="rolagem"><table><thead><tr><th class="txt">Banco</th><th class="txt">Conta</th><th>Saldo</th><th></th></tr></thead><tbody>
          ${draftSaldos.map((s, i) => `<tr><td class="txt"><input class="esq" data-d="saldos" data-i="${i}" data-c="banco" value="${esc(s.banco)}"></td>
            <td class="txt"><input class="esq" data-d="saldos" data-i="${i}" data-c="conta" value="${esc(s.conta)}"></td>
            <td><input data-d="saldos" data-i="${i}" data-c="valor" class="moeda" inputmode="decimal" value="${esc(mv(s.valor))}"></td>
            <td><button class="btn mini" data-act="del-saldo" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}
          </tbody></table></div>
          <div class="kpis">${kpi('Total bruto', `<span id="tot-saldos">${F.brl(tot)}</span>`)}</div>
          <div class="acoes"><button class="btn" data-act="add-saldo">Adicionar conta</button><button class="btn pri" data-act="salvar-saldos">Salvar saldos</button></div>
        </section>
        <section class="card"><h2>Entradas previstas (digitadas)</h2>
          <p class="nota">As contas a receber do Teknisa (${F.brl(totRec)} em aberto) entram <b>sozinhas</b> no fluxo. Digite aqui só o que <b>não</b> está no Teknisa.</p>
          <div class="rolagem"><table><thead><tr><th class="txt">Dia</th><th class="txt">Descrição</th><th>Valor</th><th></th></tr></thead><tbody>
          ${draftEntradas.map((e, i) => `<tr><td class="txt"><input type="date" data-d="entradas" data-i="${i}" data-c="dia" value="${esc(e.dia)}"></td>
            <td class="txt"><input class="esq" data-d="entradas" data-i="${i}" data-c="descricao" value="${esc(e.descricao)}"></td>
            <td><input data-d="entradas" data-i="${i}" data-c="valor" class="moeda" inputmode="decimal" value="${esc(mv(e.valor))}"></td>
            <td><button class="btn mini" data-act="del-entrada" data-i="${i}" aria-label="Remover">X</button></td></tr>`).join('')}
          </tbody></table></div>
          <div class="acoes"><button class="btn" data-act="add-entrada">Adicionar entrada</button><button class="btn pri" data-act="salvar-entradas">Salvar entradas</button></div>
        </section>
      </div>
      <section class="card"><h2>Fluxo de caixa projetado</h2>
        ${f.length ? `<div class="rolagem"><table><thead><tr><th>Dia</th><th>Entradas</th><th>Saídas</th><th>Saldo projetado</th><th class="txt">Situação</th></tr></thead><tbody>
        ${f.map((x) => `<tr><td>${F.fmtData(x.dia)} <small>${F.diaSemana(x.dia)}</small></td>
          <td>${x.entradas ? F.brl(x.entradas) : '—'}${x.manual && x.receber ? `<small>digitado ${F.brl(x.manual)} + Teknisa ${F.brl(x.receber)}</small>` : x.receber ? '<small>Teknisa</small>' : ''}</td>
          <td>${x.saidas ? F.brl(x.saidas) : '—'}</td>
          <td class="${x.saldo < 0 ? 'neg' : ''}"><b>${F.brl(x.saldo)}</b></td><td class="txt"><span class="tag ${x.saldo < 0 ? 'neg' : 'ok'}">${x.saldo < 0 ? 'NEGATIVO' : 'OK'}</span></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="nota">Importe os títulos para ver a projeção.</p>'}
        <p class="nota">Saldo de partida: total dos bancos na data conferida. Saídas = contas a pagar do Teknisa + estimativas + pag./adiant.</p>
      </section>`;
  }

  // ---- extrato do Sicoob (Excel): atualiza saldo da conta e registra aplicações/resgates RDC
  const acha = (nome) => { const n = F.norm(nome).replace(/[^a-z0-9]+/g, ' '); return S.saldos.findIndex((s) => { const b = F.norm(s.banco).replace(/[^a-z0-9]+/g, ' '); return n.includes(b) && b.length > 3; }); };
  async function lerExtrato(f) {
    if (!f) return;
    try {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
      const ext = F.parseExtrato(rows);
      const i = acha(f.name);
      const gu = S.saldos[i >= 0 ? i : 0];
      const emp = (gu && unidadeDoBanco(gu.banco)) || unidades()[0];
      extratoPend = { nome: f.name, ext, conta: String(i >= 0 ? i : 0), empresa: emp };
    } catch (e) { extratoPend = { nome: f.name, erro: e.message || String(e) }; }
    pg();
  }
  function blocoExtrato() {
    const p = extratoPend;
    let prev = '';
    if (p && p.erro) prev = `<div class="alerta erro"><b>ERRO</b><span>${esc(p.nome)}: ${esc(p.erro)}</span></div>`;
    else if (p) {
      const e = p.ext;
      prev = `<div class="alerta ok"><b>LIDO</b><span>${esc(p.nome)}: saldo final de ${F.fmtData(e.dataSaldo)} = ${F.brl(e.saldo)}. ${e.movs.length} movimentos de aplicação/resgate RDC e ${(e.tarifas || []).length} lançamentos de tarifa.</span></div>
        <div class="form"><label>Conta que recebe esse saldo<select data-extsel="conta">${S.saldos.map((s, i) => `<option value="${i}" ${String(i) === p.conta ? 'selected' : ''}>${esc(s.banco)} (${esc(s.conta)})</option>`).join('')}</select></label>
        <label>Empresa das aplicações (CNPJ)<select data-extsel="empresa">${unidades().map((x) => `<option ${x === p.empresa ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div>
        ${e.movs.length ? `<div class="rolagem"><table><thead><tr><th class="txt">Data</th><th class="txt">Aplicação</th><th class="txt">Tipo</th><th>Valor</th></tr></thead><tbody>${e.movs.map((m) => `<tr><td class="txt">${F.fmtData(m.data)}</td><td class="txt">Nº ${esc(m.num)}</td><td class="txt">${m.tipo === 'resgate' ? 'Resgate' : 'Aplicação'}</td><td>${F.brl(m.valor)}</td></tr>`).join('')}</tbody></table></div>` : ''}
        <div class="acoes"><button class="btn pri" data-act="gravar-extrato">Gravar saldo e movimentos</button></div>`;
    }
    return `<section class="card"><h2>Importar extrato do Sicoob (Excel)</h2>
      <label class="soltar" style="cursor:pointer"><b>Escolha o extrato de conta corrente do Sicoob (Excel)</b>
        <span class="nota">Atualiza o saldo da conta e anota as aplicações e resgates RDC. O valor atual de cada aplicação ainda é digitado na tela Aplicações.</span>
        <span class="btn pri" style="display:inline-flex;align-items:center;margin-top:8px">Escolher arquivo</span>
        <input type="file" id="arq-extrato" accept=".xlsx,.xlsm"></label>${prev}</section>`;
  }
  async function gravarExtrato() {
    const p = extratoPend; if (!p || p.erro) return;
    const idx = Number(p.conta), e = p.ext;
    const nTar = await gravaTarifasExtrato(S.saldos[idx].banco, e.tarifas);
    draftSaldos = S.saldos.map((s) => ({ banco: s.banco, conta: s.conta, valor: s.valor }));
    draftSaldos[idx].valor = e.saldo;
    const linhas = draftSaldos.map((s, i) => ({ banco: s.banco, conta: s.conta || '', valor: Number(F.parseNum(s.valor)) || 0, ordem: i }));
    await substitui('saldos', linhas);
    const ap = aplicSalva(), itens = ap.itens.map((a) => ({ ...a })), resg = ap.resgates.map((r) => ({ ...r }));
    let novas = 0, novosR = 0;
    e.movs.forEach((m) => {
      if (m.tipo === 'aplicacao') {
        if (!itens.some((a) => String(a.num) === m.num && a.empresa === p.empresa)) { itens.push({ empresa: p.empresa, num: m.num, data: m.data, investido: m.valor, atual: m.valor, cdi: '' }); novas++; }
      } else {
        const nome = `${p.empresa} - Nº ${m.num}`;
        if (!resg.some((r) => r.data === m.data && Number(r.valor) === m.valor && (String(r.aplicacao).includes(m.num)))) { resg.push({ data: m.data, aplicacao: nome, valor: m.valor, motivo: '', retorno: '' }); novosR++; }
      }
    });
    resg.sort((a, b) => (a.data < b.data ? 1 : -1));
    await db.collection('config').doc('aplicacoes').set({ valor: { ...ap, itens, resgates: resg, atualizado: F.agoraLocal() } });
    extratoPend = null;
    await carrega();
    pg();
    toast(`Saldo atualizado (${F.brl(e.saldo)}). ${novas} aplicação(ões) nova(s), ${novosR} resgate(s) anotado(s), ${nTar} tarifa(s) anotada(s).`);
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
    const linhas = draftEntradas.filter((e) => e.dia).map((e) => ({ dia: e.dia, descricao: e.descricao || '', valor: Number(F.parseNum(e.valor)) || 0, origem: 'manual' }));
    await substitui('entradas', linhas);
    await carrega();
    pg();
    toast('Entradas salvas.');
  }

  // ---------------------------------------------------------------- Painel do diretor
  function pDiretor() {
    const { ab, soma, menor, f, hoje, rec } = resumoKpis();
    return titulo('Painel do diretor', 'Somente leitura · posição de ' + F.fmtData(hoje)) + `
      <div class="acoes" style="justify-content:flex-end"><input id="em-dest" type="email" placeholder="e-mail do destinatário" style="max-width:260px"><button class="btn" data-act="email-painel">Enviar por e-mail</button><button class="btn" data-act="copia-resumo">Copiar resumo</button><button class="btn pri" data-act="excel">Baixar Excel enxuto</button></div>
      <section class="kpis">
        ${kpi(`Saldo em bancos (${F.fmtData(F.dataSaldo(S))})`, F.brl(F.totalSaldos(S)))}
        ${kpi('A pagar (em aberto)', F.brl(soma(ab)), plural(ab.length, 'título', 'títulos'))}
        ${kpi('A receber (em aberto)', F.brl(soma(rec)), plural(rec.length, 'título', 'títulos'))}
        ${kpi('Menor saldo projetado', F.brl(menor), '', menor < 0)}
        ${(() => { const ra = F.resumoAplic(aplicSalva()); return kpi('Aplicações (valor atual)', F.brl(ra.atual), 'acima do limite: ' + F.brl(ra.disponivel), ra.disponivel < 0); })()}
      </section>
      ${blocoPeriodos('Contas a pagar', ab, 'pagar')}
      ${blocoPeriodos('Contas a receber', rec, 'receber')}
      <section class="card"><h2>Saldo projetado por dia</h2>${f.length ? graficoSaldo(f.slice(0, 31)) : '<p class="nota">Sem projeção ainda.</p>'}</section>
      <section class="card"><h2>Pontos de atenção</h2>${alertasHtml(F.alertas(S), 'diretor')}</section>`;
  }

  async function exportaExcel() {
    const wb = new ExcelJS.Workbook();
    const f = F.fluxo(S), nomes = S.empresas.map((e) => e.nome);
    const cp = F.cpPorDia(S), rcd = F.cpPorDia(S, null, null, F.abertosRec(S));
    const { ab, soma, rec } = resumoKpis();
    const hoje = F.hojeISO(), pp = F.periodos(ab, hoje), pr = F.periodos(rec, hoje);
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
      ['Saldo em bancos', F.totalSaldos(S)], ['Em aberto a pagar', soma(ab)], ['Em aberto a receber', soma(rec)],
      ['A pagar hoje', pp.hoje.total], ['A pagar na semana', pp.semana.total], ['A pagar no mês', pp.mes.total],
      ['A receber hoje', pr.hoje.total], ['A receber na semana', pr.semana.total], ['A receber no mês', pr.mes.total],
      ['Menor saldo projetado', f.length ? Math.min(...f.map((x) => x.saldo)) : 0],
      ['Última atualização (a pagar)', F.ultimaAtualizacao(S, 'pagar') || '-'],
      ['Última atualização (a receber)', F.ultimaAtualizacao(S, 'receber') || '-']], [34, 22]);
    aba('Fluxo por dia', ['Dia', 'Entradas', 'Contas a pagar', 'Estimativa', 'Pag./Adiant.', 'Saídas', 'Saldo projetado'],
      f.map((x) => [F.fmtData(x.dia), x.entradas, x.contas, x.estimativa, x.pag_adiant, x.saidas, x.saldo]), [14]);
    aba('A pagar por dia', ['Dia', ...nomes, 'Títulos'], cp.map((d) => [F.fmtData(d.dia), ...nomes.map((n) => d.valores[n] || 0), d.n]), [14]);
    aba('A receber por dia', ['Dia', ...nomes, 'Títulos'], rcd.map((d) => [F.fmtData(d.dia), ...nomes.map((n) => d.valores[n] || 0), d.n]), [14]);
    aba('Alertas', ['Tipo', 'Alerta'], F.alertas(S).map(([t, x]) => [t.toUpperCase(), x]), [10, 110]);
    baixa(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      `resumo_financeiro_${hoje.replace(/-/g, '')}.xlsx`);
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
        <form id="f-novo" class="form"><label>Novo usuário<input name="u" autocapitalize="none" autocorrect="off" required></label><label>Senha (mínimo 6)<input name="s" type="password" autocomplete="new-password" required></label>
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
    const dados = { versao: VERSAO, quando: F.agoraLocal() };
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
      'ir': () => { pagina = el.dataset.p; foco = null; desenha(); window.scrollTo(0, 0); },
      'ir-foco': () => {
        const d = el.dataset; pagina = d.p; foco = d.ini ? { p: d.p, ini: d.ini, fim: d.fim, rot: d.rot } : null; desenha();
        if (foco) setTimeout(() => { const f = $('#foco'); if (f) f.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60); else window.scrollTo(0, 0);
      },
      'limpa-foco': () => { foco = null; pg(); },
      'apagar': () => apagarAba(el.dataset.k), 'apagar-tudo': apagarTudo,
      'sair': () => auth.signOut(),
      'ir-login': () => telaLogin(false),
      'ir-primeiro': () => telaLogin(true),
      'gravar-import': gravarImport,
      'gravar-receber': gravarReceber,
      'salvar-ajustes': salvarAjustes,
      'add-saldo': () => { draftSaldos.push({ banco: '', conta: '', valor: 0 }); pg(); },
      'del-saldo': () => { draftSaldos.splice(i, 1); pg(); },
      'salvar-saldos': salvarSaldos,
      'av-fechar': () => { const o = avLer(), d = new Date(); d.setHours(24, 0, 0, 0); o[el.dataset.k] = d.getTime(); avGravar(o); pg(); },
      'av-depois': () => { const o = avLer(); o[el.dataset.k] = Date.now() + 2 * 3600 * 1000; avGravar(o); pg(); },
      'av-min': () => { const o = avLer(); o['min_' + el.dataset.id] = !o['min_' + el.dataset.id]; avGravar(o); pg(); },
      'av-mostrar': () => { const o = avLer(); Object.keys(o).forEach((k) => { if (k[0] === 'a' && typeof o[k] === 'number') delete o[k]; }); avMem = {}; try { localStorage.setItem(AV, JSON.stringify(o)); } catch (e) { /* ok */ } pg(); },
      'gravar-extrato': gravarExtrato,
      'ler-texto': () => { const v = $('#txt-pagar').value; if (!v.trim()) { toast('Cole o texto primeiro.', true); return; } lerTexto(v, 'texto colado'); },
      'baixar-sel': () => baixar([...bxSel]),
      'baixar-dia': () => baixar(S.titulos.filter((t) => ehPagar(t) && !t.baixa && t.vencimento === diaSel).map((t) => t.id)),
      'del-sel': async () => { if (!bxSel.size) { toast('Marque pelo menos um boleto.', true); return; } if (!confirm(`Excluir ${bxSel.size} título(s) do sistema? Isso não baixa, apaga.`)) return; await lotes([...bxSel].map((id) => ({ tipo: 'del', ref: db.collection('titulos').doc(id) }))); bxSel = new Set(); await carrega(); pg(); toast('Excluído.'); },
      'desfazer-baixa': async () => { await db.collection('titulos').doc(el.dataset.id).update({ baixa: null }); await carrega(); pg(); toast('Baixa desfeita.'); },
      'add-manual': incluirManual,
      'salvar-dre': salvarDre,
      'cbs-gravar': cbsGravar, 'cbs-salvar-aj': cbsSalvaAj, 'cbs-salvar-par': cbsSalvaPar, 'cbs-apaga-mes': cbsApagaMes, 'cbs-excel': cbsExcel,
      'cbs-mais': () => { cbsLim += 150; pg(); },
      'cbs-padrao': () => { if (confirm('Voltar os parâmetros ao padrão da planilha?')) { cbsPar = JSON.parse(JSON.stringify(F.CBS_PADRAO)); pg(); } },
      'cbs-add-emp': () => { cbsParam().empresas.push({ cnpj: '', nome: 'Nova empresa', estab: '', regime: '', toma: 'Sim' }); pg(); },
      'cbs-add-classe': () => { cbsParam().classes.push({ c: '', cst: '', trat: 'Novo tratamento', red: 0, regra: 'Revisar' }); pg(); },
      'salvar-emp': salvarEmp, 'salvar-tar': salvarTar, 'hist-seed': histSeed, 'excel-fat': excelFat, 'excel-dre': excelDre, 'email-painel': emailResumo, 'copia-resumo': copiaResumo,
      'emp-add': () => { empCfg().push({ nome: '', empresa: 'DBSB', valor: 0, taxa: 0, parcelas: 1, data: F.hojeISO(), iof: 0, tac: 0, seguro: 0 }); pg(); },
      'emp-planilha': () => { empCfg().push({ ...EMP_PLANILHA }); pg(); },
      'emp-del': () => { if (confirm('Excluir este empréstimo?')) { empCfg().splice(Number(el.dataset.i), 1); pg(); } },
      'tar-add': () => { const c = el.dataset.c, n = ($('#tn-' + c).value || '').trim().toUpperCase(); if (!n) { toast('Digite o nome da tarifa.', true); return; } tarSet(c, n, 1, 0); pg(); },
      'lan-add': () => { const v = ($('#lan-nome').value || '').trim(); if (!v) { toast('Digite o nome do cliente.', true); return; } salvaLista('lanchonete', { clientes: [...lanNomes(), v] }); },
      'lan-del': () => salvaLista('lanchonete', { clientes: lanNomes().filter((_, i) => i !== Number(el.dataset.i)) }),
      'salvar-custos': salvarCustos,
      'cu-seed': cuSeed,
      'cu-aba': () => { cuTab = el.dataset.k; pg(); },
      'cu-add': () => {
        const c = custosCfg(), l = el.dataset.l, hoje = F.hojeISO();
        if (l === 'mo') c.par.mo.push({ nome: 'NOVO', salario: 0 });
        else c[l].push(l === 'manut' ? { data: hoje, unidade: 'BRG', dias: 1 } : { data: hoje });
        pg();
      },
      'cu-del': () => { const c = custosCfg(), l = el.dataset.l, i = Number(el.dataset.i); if (!confirm('Excluir esta linha?')) return; (l === 'mo' ? c.par.mo : c[l]).splice(i, 1); pg(); },
      'cu-add-forn': () => { const g = el.dataset.g, v = ($('#cf-' + g).value || '').trim(); if (!v) { toast('Digite o nome do fornecedor.', true); return; } custosCfg().forn[g].push(v); pg(); },
      'cu-del-forn': () => { custosCfg().forn[el.dataset.g].splice(Number(el.dataset.i), 1); pg(); },
      'gravar-aplic-pdf': gravarAplicPdf,
      'add-aplic': () => { draftLimite = $('#ap-limite').value; draftAplic.push({ empresa: unidades()[0], num: '', data: '', investido: 0, atual: 0, cdi: '' }); pg(); },
      'del-aplic': () => { draftLimite = $('#ap-limite').value; draftAplic.splice(i, 1); pg(); },
      'add-resg': () => { draftLimite = $('#ap-limite').value; draftResg.unshift({ data: F.hojeISO(), aplicacao: '', valor: 0, motivo: '', retorno: '' }); pg(); },
      'del-resg': () => { draftLimite = $('#ap-limite').value; draftResg.splice(i, 1); pg(); },
      'salvar-aplic': salvarAplic,
      'add-entrada': () => { draftEntradas.push({ dia: '', descricao: '', valor: 0, origem: 'manual' }); pg(); },
      'del-entrada': () => { draftEntradas.splice(i, 1); pg(); },
      'salvar-entradas': salvarEntradas,
      'excel': exportaExcel,
      'add-empresa': () => { draftEmpresas.push({ codigo: '', nome: '' }); pg(); },
      'del-empresa': () => { draftEmpresas.splice(i, 1); pg(); },
      'salvar-empresas': async () => {
        const ok = draftEmpresas.filter((e) => e.codigo.trim() && e.nome.trim()).map((e) => ({ codigo: /^\d+$/.test(e.codigo.trim()) ? e.codigo.trim().padStart(2, '0') : e.codigo.trim(), nome: e.nome.trim() }));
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

  document.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.getAttribute && ev.target.getAttribute('role') === 'link') { ev.preventDefault(); ev.target.click(); } });

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset.aj) {                                   // estimativa / pag. na tela de contas
      const dia = t.dataset.aj;
      const a = (draftAjustes[dia] = draftAjustes[dia] || { ...(S.ajustes[dia] || { estimativa: 0, pag_adiant: 0 }) });
      const v = F.parseNum(t.value);
      a[t.dataset.c] = Number.isFinite(v) && v > 0 ? v : 0;
      recalcContas();
    } else if (t.dataset.cb) {
      const ks = t.dataset.cb.split('.'); let o = cbsParam(); ks.slice(0, -1).forEach((k) => { o = o[k]; });
      const k = ks[ks.length - 1]; let v = t.value;
      if (t.dataset.k === 'n') { v = F.parseNum(v); v = Number.isFinite(v) && v != null ? v : 0; } else if (t.dataset.k === 'p') { v = (F.parseNum(v) || 0) / 100; }
      o[k] = v;
    } else if (t.dataset.cbaj) {
      cbsAj[t.dataset.cbaj] = t.value;
    } else if (t.dataset.tc) {
      const [c, tf, m] = t.dataset.tc.split('|'); const v = F.parseNum(t.value); tarSet(c, tf, m, Number.isFinite(v) && v != null ? v : 0); tarCalc();
    } else if (t.dataset.em) {
      const [i, c] = t.dataset.em.split('|'), e = empCfg()[Number(i)];
      if (t.dataset.k === 'n') { const v = F.parseNum(t.value); e[c] = Number.isFinite(v) && v != null ? v : 0; } else e[c] = t.value;
      const r = $('#em-res-' + i); if (r) r.innerHTML = empTabela(e);
    } else if (t.dataset.cu) {
      if (t.dataset.k === 'n') { const v = F.parseNum(t.value); cuSet(t.dataset.cu, Number.isFinite(v) && v != null ? v : 0); } else cuSet(t.dataset.cu, t.value);
      cuCalc();
    } else if (t.dataset.dre) {
      const [e, k] = t.dataset.dre.split('|');
      draftDre[e][k] = F.parseNum(t.value) || 0;
      $('#dre-res').innerHTML = dreTabela();
    } else if (t.id === 'sim-valor' || t.id === 'sim-taxa' || t.id === 'sim-dias') {
      sim = { valor: $('#sim-valor').value, taxa: $('#sim-taxa').value, dias: $('#sim-dias').value };
      $('#sim-res').innerHTML = simHtml(F.simulaAplic(num(sim.valor), num(sim.taxa) / 100, Number(sim.dias) || 0));
    } else if (t.dataset.d) {                              // tabelas editáveis
      const lista_ = { saldos: draftSaldos, entradas: draftEntradas, empresas: draftEmpresas, aplic: draftAplic, resg: draftResg }[t.dataset.d];
      lista_[Number(t.dataset.i)][t.dataset.c] = t.value;
      if (t.dataset.d === 'saldos' && t.dataset.c === 'valor') {
        const tot = draftSaldos.reduce((s, x) => s + (Number(F.parseNum(x.valor)) || 0), 0);
        $('#tot-saldos').textContent = F.brl(tot);
      }
    }
  });

  document.addEventListener('change', roda(async (ev) => {
    const t = ev.target;
    if (t.classList && t.classList.contains('moeda')) { const n = F.parseNum(t.value); t.value = n == null || !Number.isFinite(n) ? '' : F.brl(n); }
    if (t.id === 'arq-txt') { const f = t.files[0]; if (f) { try { lerTexto(await f.text(), f.name); } catch (e) { toast(String(e.message || e), true); } } }
    else if (t.dataset.bx) { if (t.checked) bxSel.add(t.dataset.bx); else bxSel.delete(t.dataset.bx); }
    else if (t.id === 'bx-todos') { document.querySelectorAll('input[data-bx]').forEach((c) => { c.checked = t.checked; if (t.checked) bxSel.add(c.dataset.bx); else bxSel.delete(c.dataset.bx); }); }
    else if (t.id === 'modo-import') { modoImport = t.value; pg(); }
    else if (t.id === 'bx-data') { bxData = t.value; }
    else if (t.id === 'arq-pagar') { pendentes = await lerArquivos(Array.from(t.files)); pg(); }
    else if (t.id === 'arq-receber') {
      recPend = (await lerArquivos(Array.from(t.files))).map((p) => ({ ...p, emp: unidades()[0] }));
      pg();
    } else if (t.dataset.recemp != null && t.dataset.recemp !== '') { recPend[Number(t.dataset.recemp)].emp = t.value; }
    else if (t.id === 'arq-aplic') { await lerAplicPdfs(Array.from(t.files)); }
    else if (t.dataset.apsel != null && t.dataset.apsel !== '') { aplicPdfPend[Number(t.dataset.apsel)].empresa = t.value; }
    else if (t.id === 'arq-extrato') { await lerExtrato(t.files[0]); }
    else if (t.dataset.extsel) { extratoPend[t.dataset.extsel] = t.value; }
    else if (t.id === 'f-ini' || t.id === 'f-fim') {
      filtro = { ini: $('#f-ini').value || filtro.ini, fim: $('#f-fim').value || filtro.fim };
      pg();
    } else if (t.id === 'fr-ini' || t.id === 'fr-fim') {
      filtroRec = { ini: $('#fr-ini').value || filtroRec.ini, fim: $('#fr-fim').value || filtroRec.fim };
      pg();
    } else if (t.id === 'f-dia') { diaSel = t.value; pg(); }
    else if (t.id === 'cbs-mes') { cbsMes = t.value; cbsLim = 150; pg(); }
    else if (t.id === 'cbs-femp') { cbsFil.emp = t.value; cbsLim = 150; pg(); }
    else if (t.id === 'cbs-freg') { cbsFil.regra = t.value; cbsLim = 150; pg(); }
    else if (t.id === 'cbs-fq') { cbsFil.q = t.value; cbsLim = 150; pg(); }
    else if (t.id === 'arq-cbs') { await cbsLer([...t.files]); t.value = ''; }
    else if (t.id === 'tar-ano') { tarAno = Number(t.value); pg(); }
    else if (t.dataset.em && t.tagName === 'SELECT') { empCfg()[Number(t.dataset.em.split('|')[0])].empresa = t.value; }
    else if (t.id === 'dre-auto-custos' || t.id === 'dre-auto-fin') { await salvaLista('dreauto', { custos: $('#dre-auto-custos').value, financ: $('#dre-auto-fin').checked }); }
    else if (t.id === 'cu-ano') { cuAno = Number(t.value); pg(); }
    else if (t.id === 'cu-modo') { fatModo = t.value; pg(); }
    else if (t.id === 'dre-ano') { dreAno = Number(t.value); draftDre = null; pg(); }
    else if (t.id === 'dre-mes') { dreM = Number(t.value); draftDre = null; pg(); }
    else if (t.id === 'fat-modo2') { fatModo = t.value; pg(); }
    else if (t.id === 'fat-ano') { fatAno = Number(t.value); pg(); }
    else if (t.id === 'fat-modo') { fatModo = t.value; pg(); }
    else if (t.id === 'fr-dia') { diaSelRec = t.value; pg(); }
  }));

  document.addEventListener('focusin', (ev) => { const t = ev.target; if (t.classList && t.classList.contains('moeda')) { try { t.select(); } catch (e) { /* ok */ } } });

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
