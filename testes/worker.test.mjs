// Testes locais do worker com D1 falso (SQLite em memória via node:sqlite).
// Rode com: node testes/worker.test.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/worker.js';

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args); }
  executar() {
    const sql = this.sql.trim();
    const stmt = this.db.prepare(sql);
    if (/^(SELECT|PRAGMA|WITH)/i.test(sql)) {
      const results = stmt.all(...this.args).map(r => ({ ...r }));
      return { results, meta: { changes: 0 } };
    }
    const r = stmt.run(...this.args);
    return { results: [], meta: { changes: Number(r.changes) } };
  }
  async run() { return this.executar(); }
  async all() { return this.executar(); }
  async first() { return this.executar().results[0] || null; }
}
class D1Falso {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      const out = stmts.map(s => s.executar());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }
}

const DB = new D1Falso();
const env = { DB, SEGREDO: 'teste', AGENTE_TOKEN: 'token-agente-teste' };
const sql = (s, ...a) => DB.db.prepare(s).run(...a);
const um = (s, ...a) => DB.db.prepare(s).get(...a);
const todos = (s, ...a) => DB.db.prepare(s).all(...a);

// Schema "antigo": pedidos sem colunas de desconto, sem notas/cupons
// (o garantirEsquema do worker precisa completar sozinho).
DB.db.exec(`
CREATE TABLE usuarios (id TEXT PRIMARY KEY, nome TEXT, pin_hash TEXT, papel TEXT, ativo INTEGER DEFAULT 1, criado_em TEXT DEFAULT '');
CREATE TABLE sessoes (token TEXT PRIMARY KEY, usuario_id TEXT, expira_em TEXT);
CREATE TABLE tentativas (ip TEXT PRIMARY KEY, falhas INTEGER, ate TEXT);
CREATE TABLE produtos (id TEXT PRIMARY KEY, nome TEXT, cor TEXT DEFAULT '', cor_hex TEXT DEFAULT '#DDD2CA',
  custo REAL DEFAULT 0, preco REAL DEFAULT 0, minimo INTEGER DEFAULT 1, arquivado INTEGER DEFAULT 0);
CREATE TABLE variacoes (produto_id TEXT, tam TEXT, qtd INTEGER DEFAULT 0, ordem INTEGER DEFAULT 0,
  PRIMARY KEY (produto_id, tam));
CREATE TABLE movimentos (id TEXT PRIMARY KEY, ts TEXT, tipo TEXT, produto_id TEXT, nome TEXT, tam TEXT,
  qtd INTEGER, unit REAL DEFAULT 0, custo_unit REAL DEFAULT 0, usuario TEXT DEFAULT '');
CREATE TABLE pedidos (id TEXT PRIMARY KEY, numero INTEGER NOT NULL, ts TEXT NOT NULL, cliente TEXT NOT NULL,
  telefone TEXT DEFAULT '', cupom TEXT DEFAULT '', origem TEXT DEFAULT '', pagamento TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'aguardando', obs TEXT DEFAULT '', itens TEXT NOT NULL DEFAULT '[]',
  total REAL NOT NULL DEFAULT 0, usuario TEXT DEFAULT '', criado_em TEXT NOT NULL);
`);
const expira = new Date(Date.now() + 864e5).toISOString();
sql("INSERT INTO usuarios VALUES ('dono1','Wesley','x','dono',1,'')");
sql("INSERT INTO usuarios VALUES ('vend1','Vendedora','y','vendedor',1,'')");
sql("INSERT INTO sessoes VALUES ('tok-dono','dono1',?)", expira);
sql("INSERT INTO sessoes VALUES ('tok-vend','vend1',?)", expira);
sql("INSERT INTO produtos (id,nome,cor,custo,preco) VALUES ('p1','Legging','Preto',50,110)");
sql("INSERT INTO produtos (id,nome,cor,custo,preco) VALUES ('p2','Top','Branco',30,66.67)");
sql("INSERT INTO variacoes VALUES ('p1','M',5,0),('p1','G',2,1),('p2','M',3,0)");
// pedido antigo, sem desconto e sem pagamentos (colunas ainda não existem)
sql(`INSERT INTO pedidos (id,numero,ts,cliente,status,itens,total,usuario,criado_em)
     VALUES ('antigo1',1,'2026-12-01T12:00:00.000Z','Cliente Antiga','aguardando',?,110,'Wesley','2026-12-01')`,
  JSON.stringify([{ produtoId:'p1', nome:'Legging', cor:'Preto', ref:'', tam:'M', qtd:1, unit:110, unitCheio:110 }]));

let passaram = 0;
function ok(nome, cond) {
  assert.ok(cond, nome);
  passaram++;
  console.log('ok -', nome);
}
async function req(rota, { metodo = 'GET', corpo, token = 'tok-dono', headers = {} } = {}) {
  const esperas = [];
  const r = await worker.fetch(new Request('https://teste' + rota, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: corpo ? JSON.stringify(corpo) : undefined
  }), env, { waitUntil: p => esperas.push(Promise.resolve(p).catch(() => {})) });
  const dados = await r.json().catch(() => ({}));
  await Promise.all(esperas);
  return { status: r.status, dados };
}
const estoque = (pid, tam) => um('SELECT qtd FROM variacoes WHERE produto_id=? AND tam=?', pid, tam)?.qtd;
const pedidoDb = id => um('SELECT * FROM pedidos WHERE id=?', id);
const movsPedido = id => todos("SELECT * FROM movimentos WHERE pedido_id=? AND tipo='venda'", id);

// estado inicial + migração aditiva + pedido antigo legível
let r = await req('/api/estado');
ok('estado carrega, migra colunas e anuncia recursos novos',
  r.status === 200 && r.dados.pedidos.length === 1 && r.dados.recursos.rascunhoPedido === true);
ok('pedido antigo sem desconto abre com desconto zero',
  r.dados.pedidos[0].descontoValor === 0 && r.dados.pedidos[0].total === 110);

// cupom para os testes de desconto + cupom
r = await req('/api/cupons', { metodo:'POST', corpo:{ codigo:'GABI10', pessoa:'Gabi', comissao:10, desconto:10 } });
ok('cupom cadastrado', r.status === 200);

// 1) rascunho sem cliente, acima do estoque, não baixa nada
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'', status:'rascunho', pagamento:'Pix',
  itens:[{ produtoId:'p1', tam:'M', qtd:9, valor:110 }] } });
ok('rascunho criado sem nome e acima do estoque', r.status === 200 && r.dados.status === 'rascunho');
const rascId = r.dados.id, rascNumero = r.dados.numero;
ok('rascunho não baixou estoque', estoque('p1','M') === 5);
ok('rascunho não gerou movimento', movsPedido(rascId).length === 0);

// pagamento e mudança de status em rascunho são recusados
r = await req('/api/pedidos/' + rascId + '/pagamentos', { metodo:'POST', corpo:{ valor:10, forma:'Pix' } });
ok('pagamento em rascunho recusado', r.status === 409);
r = await req('/api/pedidos/' + rascId, { metodo:'POST', corpo:{ status:'pago' } });
ok('status pago em rascunho recusado (sem baixa)', r.status === 409 && estoque('p1','M') === 5);

// editar rascunho continua sem baixar
r = await req('/api/pedidos/' + rascId, { metodo:'PUT', corpo:{
  cliente:'Maria', status:'rascunho', pagamento:'Pix',
  itens:[{ produtoId:'p1', tam:'M', qtd:9, valor:110 }] } });
ok('editar rascunho salva sem baixar', r.status === 200 && estoque('p1','M') === 5);

// confirmar com estoque insuficiente: bloqueia sem baixar nada
r = await req('/api/pedidos/' + rascId, { metodo:'PUT', corpo:{
  cliente:'Maria', status:'aguardando', pagamento:'Pix',
  itens:[{ produtoId:'p1', tam:'M', qtd:9, valor:110 }] } });
ok('confirmar sem estoque é bloqueado', r.status === 409 && /insuficiente/i.test(r.dados.erro));
ok('bloqueio não baixou nem mudou o rascunho',
  estoque('p1','M') === 5 && pedidoDb(rascId).status === 'rascunho' && movsPedido(rascId).length === 0);

// confirmar válido baixa uma vez só
r = await req('/api/pedidos/' + rascId, { metodo:'PUT', corpo:{
  cliente:'Maria', status:'aguardando', pagamento:'Pix',
  itens:[{ produtoId:'p1', tam:'M', qtd:2, valor:110 }] } });
ok('confirmar rascunho baixa o estoque', r.status === 200 && estoque('p1','M') === 3);
ok('confirmação gerou movimentos', movsPedido(rascId).length === 1 && pedidoDb(rascId).status === 'aguardando');

// confirmado não volta para rascunho
r = await req('/api/pedidos/' + rascId, { metodo:'PUT', corpo:{
  cliente:'Maria', status:'rascunho', itens:[{ produtoId:'p1', tam:'M', qtd:2, valor:110 }] } });
ok('confirmado não volta para rascunho', r.status === 409 && estoque('p1','M') === 3);
r = await req('/api/pedidos/' + rascId, { metodo:'POST', corpo:{ status:'rascunho' } });
ok('status rascunho via mudança de status recusado', r.status === 409);

// excluir rascunho não reutiliza o número
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'', status:'rascunho', itens:[{ produtoId:'p2', tam:'M', qtd:1, valor:66.67 }] } });
const excluirId = r.dados.id, excluirNumero = r.dados.numero;
r = await req('/api/pedidos/' + excluirId, { metodo:'POST', corpo:{ status:'excluido' } });
ok('excluir rascunho funciona', r.status === 200 && pedidoDb(excluirId).status === 'excluido');
r = await req('/api/estado');
ok('rascunho excluído some da lista', !r.dados.pedidos.some(p => p.id === excluirId));
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'', status:'rascunho', itens:[{ produtoId:'p2', tam:'M', qtd:1, valor:66.67 }] } });
ok('número do rascunho excluído não é reutilizado', r.dados.numero > excluirNumero);
const rasc2Id = r.dados.id;

// 2) desconto percentual fechando centavos (várias peças/quantidades)
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'Ana', status:'aguardando', pagamento:'Pix',
  descontoTipo:'pct', descontoPct:10,
  itens:[{ produtoId:'p1', tam:'G', qtd:1, valor:110 },
         { produtoId:'p2', tam:'M', qtd:2, valor:66.67 }] } });
ok('pedido com desconto % criado', r.status === 200);
ok('desconto % fecha centavos: subtotal 243,34 - 24,33 = 219,01',
  r.dados.subtotal === 243.34 && r.dados.descontoValor === 24.33 && r.dados.total === 219.01);
const pedDescId = r.dados.id;
const itensDesc = JSON.parse(pedidoDb(pedDescId).itens);
ok('itens guardam valor base e desconto por linha',
  itensDesc[0].unitBase === 110 && Math.abs(itensDesc.reduce((s,i) => s+i.total, 0) - 219.01) < 0.001);
ok('movimento grava unit final e unit_cheio de tabela',
  movsPedido(pedDescId).every(m => m.unit < m.unit_cheio));

// desconto em R$ distribuído proporcionalmente
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'Bia', status:'rascunho', descontoTipo:'valor', descontoValor:20,
  itens:[{ produtoId:'p1', tam:'M', qtd:1, valor:110 },
         { produtoId:'p2', tam:'M', qtd:1, valor:66.67 }] } });
ok('desconto em R$ fecha: 176,67 - 20 = 156,67',
  r.status === 200 && r.dados.total === 156.67 && r.dados.descontoValor === 20);
const pedDescValorId = r.dados.id;
const itensDescValor = JSON.parse(pedidoDb(pedDescValorId).itens);
ok('desconto em R$ distribuído soma exatamente 20',
  Math.abs(itensDescValor.reduce((s,i) => s+i.desconto, 0) - 20) < 0.001);

// desconto inválido é recusado
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'Cris', status:'rascunho', descontoTipo:'valor', descontoValor:999,
  itens:[{ produtoId:'p2', tam:'M', qtd:1, valor:66.67 }] } });
ok('desconto maior que o subtotal recusado', r.status === 400);
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'Cris', status:'rascunho', descontoTipo:'pct', descontoPct:150,
  itens:[{ produtoId:'p2', tam:'M', qtd:1, valor:66.67 }] } });
ok('desconto acima de 100% recusado', r.status === 400);

// desconto + cupom: base já com cupom (99 = 110 - 10%), extra de 10% em cima
const estoqueAntesCupom = estoque('p1','M');
r = await req('/api/pedidos', { metodo:'POST', corpo:{
  cliente:'Duda', status:'aguardando', pagamento:'Pix', cupom:'GABI10', origem:'influencer',
  descontoTipo:'pct', descontoPct:10,
  itens:[{ produtoId:'p1', tam:'M', qtd:1, valor:99 }] } });
ok('desconto extra além do cupom: 99 - 9,90 = 89,10', r.status === 200 && r.dados.total === 89.10);
const movCupom = movsPedido(r.dados.id)[0];
ok('comissão do cupom sobre o valor final', movCupom.comissao_pct === 10 && Math.abs(movCupom.unit - 89.10) < 0.001);
ok('pedido com cupom baixou estoque', estoque('p1','M') === estoqueAntesCupom - 1);

// editar pedido confirmado com desconto mantém base e acerta estoque
const estoqueG = estoque('p1','G'), estoqueTop = estoque('p2','M');
r = await req('/api/pedidos/' + pedDescId, { metodo:'PUT', corpo:{
  cliente:'Ana', status:'aguardando', pagamento:'Pix',
  descontoTipo:'pct', descontoPct:10,
  itens:[{ produtoId:'p1', tam:'G', qtd:1, valor:110 }] } });
ok('editar confirmado com desconto recalcula total', r.status === 200 && r.dados.total === 99);
ok('edição devolveu o que saiu do pedido', estoque('p2','M') === estoqueTop + 2 && estoque('p1','G') === estoqueG);

// cancelar confirmado devolve ao estoque
r = await req('/api/pedidos/' + pedDescId, { metodo:'POST', corpo:{ status:'cancelado' } });
ok('cancelar devolve ao estoque', r.status === 200 && estoque('p1','G') === estoqueG + 1);
ok('cancelar remove movimentos do pedido', movsPedido(pedDescId).length === 0);

// confirmar rascunho como pago registra pagamento inicial
r = await req('/api/pedidos/' + pedDescValorId, { metodo:'PUT', corpo:{
  cliente:'Bia', status:'pago', pagamento:'Pix',
  descontoTipo:'valor', descontoValor:20,
  itens:[{ produtoId:'p1', tam:'M', qtd:1, valor:110 },
         { produtoId:'p2', tam:'M', qtd:1, valor:66.67 }] } });
ok('confirmar rascunho como pago funciona', r.status === 200 && pedidoDb(pedDescValorId).status === 'pago');
ok('pagamento inicial registrado no total com desconto',
  JSON.parse(pedidoDb(pedDescValorId).pagamentos)[0].valor === 156.67);

// pedido antigo continua editável (sem desconto)
r = await req('/api/pedidos/antigo1', { metodo:'PUT', corpo:{
  cliente:'Cliente Antiga', status:'aguardando', pagamento:'Pix',
  itens:[{ produtoId:'p1', tam:'M', qtd:1, valor:110 }] } });
ok('pedido antigo editável após migração', r.status === 200 && r.dados.total === 110);

// Bruna continua criando pedido confirmado com baixa
sql("INSERT INTO produtos (id,nome,cor,custo,preco,ref,cor_cod) VALUES ('p3','Short','Preto',40,88,'F3001','003')");
sql("INSERT INTO variacoes (produto_id,tam,qtd,ordem) VALUES ('p3','M',4,0)");
r = await req('/api/agente/pedidos', { metodo:'POST', token:null,
  headers:{ 'X-Agente-Token':'token-agente-teste' },
  corpo:{ cliente:'Cliente Bruna', telefone:'85999998888', pagamento:'Pix',
          itens:[{ ref:'F3001', cor:'003', tam:'M', qtd:1 }] } });
ok('Bruna cria pedido confirmado e baixa', r.status === 200 && estoque('p3','M') === 3 &&
  pedidoDb(r.dados.id).status === 'aguardando');

// Bruna no Telegram: busca de produtos + pedido em rascunho
const reqAgente = (rota, opcoes = {}) => req(rota, { token:null,
  headers:{ 'X-Agente-Token':'token-agente-teste' }, ...opcoes });
sql("INSERT INTO produtos (id,nome,cor,custo,preco,ref,cor_cod) VALUES ('p4','Short','Azul',40,88,'F3001','170')");
sql("INSERT INTO produtos (id,nome,cor,custo,preco,ref,cor_cod) VALUES ('p5','Calça Flare','Vinho',68,150,'F6001','050')");
sql("INSERT INTO produtos (id,nome,cor,custo,preco,ref,cor_cod,arquivado) VALUES ('p6','Short','Verde',40,88,'F3001','999',1)");
sql("INSERT INTO variacoes (produto_id,tam,qtd,ordem) VALUES ('p4','P',2,0),('p4','M',6,1),('p5','M',1,0),('p6','M',10,0)");

// busca por ref (minúscula) devolve as cores com tamanhos, estoque e preço; arquivada fica fora
r = await reqAgente('/api/agente/produtos?ref=f3001');
ok('busca por ref devolve cores, tamanhos, estoque e preço',
  r.status === 200 && r.dados.produtos.length === 2 &&
  r.dados.produtos[0].corCod === '003' && r.dados.produtos[0].cor === 'Preto' &&
  r.dados.produtos[0].preco === 88 && r.dados.produtos[0].tamanhos.M === 3 &&
  r.dados.produtos[1].corCod === '170' && r.dados.produtos[1].tamanhos.P === 2 &&
  r.dados.produtos[1].tamanhos.M === 6);
// busca por nome sem acento e por cor (também via ?q=)
r = await reqAgente('/api/agente/produtos?busca=calca');
ok('busca por nome sem acento encontra a peça',
  r.status === 200 && r.dados.produtos.length === 1 && r.dados.produtos[0].nome === 'Calça Flare');
r = await reqAgente('/api/agente/produtos?q=vinho');
ok('busca por cor via ?q= encontra a peça',
  r.status === 200 && r.dados.produtos.length === 1 && r.dados.produtos[0].ref === 'F6001');
// ref inexistente: lista vazia, não erro; sem parâmetro: erro; sem token: 401
r = await reqAgente('/api/agente/produtos?ref=ZZ999');
ok('ref inexistente devolve lista vazia', r.status === 200 && r.dados.produtos.length === 0);
r = await reqAgente('/api/agente/produtos');
ok('busca sem ref nem texto é recusada', r.status === 400);
r = await req('/api/agente/produtos?ref=F3001', { token:null });
ok('busca sem token do agente é recusada', r.status === 401);

// rascunho do agente: sem cliente, com desconto manual, sem baixar e sem pagamento
r = await reqAgente('/api/agente/pedidos/rascunho', { metodo:'POST', corpo:{
  cliente:'', pagamento:'Pix', obs:'foto manuscrita', origem:'recorrente',
  descontoTipo:'pct', descontoPct:10,
  itens:[{ ref:'F3001', cor:'170', tam:'M', qtd:2 }] } });
ok('rascunho do agente criado com desconto de 10%: 176 - 17,60 = 158,40',
  r.status === 200 && r.dados.status === 'rascunho' && r.dados.numero > 0 &&
  r.dados.total === 158.40 && r.dados.alertas.length === 0);
ok('rascunho do agente devolve itens resolvidos',
  r.dados.itens.length === 1 && r.dados.itens[0].nome === 'Short' &&
  r.dados.itens[0].cor === 'Azul' && r.dados.itens[0].tam === 'M' && r.dados.itens[0].qtd === 2);
const rascAgenteId = r.dados.id;
ok('rascunho do agente não baixou estoque nem gerou movimento/pagamento',
  estoque('p4','M') === 6 && movsPedido(rascAgenteId).length === 0 &&
  pedidoDb(rascAgenteId).status === 'rascunho' &&
  JSON.parse(pedidoDb(rascAgenteId).pagamentos).length === 0);

// rascunho com cupom e cor pelo nome
r = await reqAgente('/api/agente/pedidos/rascunho', { metodo:'POST', corpo:{
  cliente:'Cliente Telegram', cupom:'GABI10',
  itens:[{ ref:'F3001', cor:'Azul', tam:'P', qtd:1 }] } });
ok('rascunho com cupom aplica o desconto do cupom: 88 - 10% = 79,20',
  r.status === 200 && r.dados.total === 79.20 && estoque('p4','P') === 2);
const rascCupomId = r.dados.id;

// rascunho acima do estoque e com tamanho inexistente: cria, mas alerta
r = await reqAgente('/api/agente/pedidos/rascunho', { metodo:'POST', corpo:{
  itens:[{ ref:'F6001', cor:'050', tam:'M', qtd:5 },
         { ref:'F3001', cor:'003', tam:'GG', qtd:1 }] } });
ok('rascunho acima do estoque é criado sem baixar',
  r.status === 200 && r.dados.status === 'rascunho' && estoque('p5','M') === 1 &&
  movsPedido(r.dados.id).length === 0);
const rascSemEstoqueId = r.dados.id;
ok('alertas apontam estoque insuficiente e tamanho inexistente',
  r.dados.alertas.length === 2 &&
  r.dados.alertas[0].ref === 'F6001' && r.dados.alertas[0].estoque === 1 &&
  r.dados.alertas[0].qtd === 5 && /insuficiente/i.test(r.dados.alertas[0].mensagem) &&
  r.dados.alertas[1].tam === 'GG' && r.dados.alertas[1].estoque === null &&
  /não existe/i.test(r.dados.alertas[1].mensagem));

// rascunho com cor inexistente (F3001 cor 185) é recusado nomeando a peça, sem gravar
const pedidosAntes = um('SELECT COUNT(*) AS n FROM pedidos').n;
r = await reqAgente('/api/agente/pedidos/rascunho', { metodo:'POST', corpo:{
  itens:[{ ref:'F3001', cor:'185', tam:'M', qtd:1 }] } });
ok('rascunho com cor inexistente recusado nomeando a peça',
  r.status === 404 && /F3001/.test(r.dados.erro) && /185/.test(r.dados.erro));
ok('rascunho recusado não gravou nada',
  um('SELECT COUNT(*) AS n FROM pedidos').n === pedidosAntes && estoque('p4','M') === 6);

// confirmar rascunho do agente: baixa uma vez, mantém desconto e total
r = await reqAgente('/api/agente/pedidos/' + rascAgenteId + '/confirmar', { metodo:'POST', corpo:{ cliente:'Elizangela' } });
ok('confirmar rascunho baixa o estoque e vira aguardando',
  r.status === 200 && r.dados.status === 'aguardando' && r.dados.jaConfirmado === false &&
  r.dados.total === 158.40 && estoque('p4','M') === 4 &&
  pedidoDb(rascAgenteId).status === 'aguardando' && movsPedido(rascAgenteId).length === 1);
// confirmar de novo é idempotente: não baixa outra vez
r = await reqAgente('/api/agente/pedidos/' + rascAgenteId + '/confirmar', { metodo:'POST', corpo:{} });
ok('confirmar repetido não baixa de novo',
  r.status === 200 && r.dados.jaConfirmado === true && estoque('p4','M') === 4 &&
  movsPedido(rascAgenteId).length === 1);
// confirmar como pago registra o pagamento e baixa
r = await reqAgente('/api/agente/pedidos/' + rascCupomId + '/confirmar', { metodo:'POST', corpo:{ pago:true, pagamento:'Pix' } });
ok('confirmar como pago baixa e registra pagamento',
  r.status === 200 && r.dados.status === 'pago' && estoque('p4','P') === 1 &&
  JSON.parse(pedidoDb(rascCupomId).pagamentos).length === 1);
// confirmar sem estoque: recusa sem baixar nada e o rascunho fica
r = await reqAgente('/api/agente/pedidos/' + rascSemEstoqueId + '/confirmar', { metodo:'POST', corpo:{ cliente:'Elizangela' } });
ok('confirmar sem estoque recusa sem baixar nada',
  (r.status === 409 || r.status === 404) && /insuficiente|não encontrado/i.test(r.dados.erro) &&
  estoque('p5','M') === 1 && pedidoDb(rascSemEstoqueId).status === 'rascunho' &&
  movsPedido(rascSemEstoqueId).length === 0);
// confirmar pedido inexistente: 404
r = await reqAgente('/api/agente/pedidos/naoexiste/confirmar', { metodo:'POST', corpo:{} });
ok('confirmar pedido inexistente é 404', r.status === 404);

// 3) entrada sem nota em lote: peça nova com vários tamanhos + soma em existente
r = await req('/api/entrada-sem-nota', { metodo:'POST', corpo:{
  fornecedor:'Fornecedor X', obs:'compra sem nota',
  itens:[
    { nome:'Macacão Novo', cor:'Vinho', ref:'F4001', tam:'P', qtd:2, custo:60, preco:132 },
    { nome:'Macacão Novo', cor:'Vinho', ref:'F4001', tam:'M', qtd:3, custo:60, preco:132 },
    { nome:'Legging', cor:'Preto', ref:'', tam:'M', qtd:4, custo:52, preco:114.40 }
  ] } });
ok('entrada sem nota em lote lançada', r.status === 200 && r.dados.pecas === 9 && r.dados.criados === 1);
const macacao = um("SELECT * FROM produtos WHERE nome='Macacão Novo'");
ok('peça nova criada com grade', !!macacao && estoque(macacao.id,'P') === 2 && estoque(macacao.id,'M') === 3);
ok('entrada somou na peça existente', estoque('p1','M') >= 4);
const movsEntrada = todos("SELECT * FROM movimentos WHERE tipo='entrada' AND origem='sem_nota'");
ok('movimentos de entrada com custo gravados', movsEntrada.length === 3 &&
  movsEntrada.every(m => m.custo_unit > 0));
const registroSemNota = um("SELECT * FROM notas WHERE origem='sem_nota'");
ok('registro rastreável da entrada sem nota', !!registroSemNota &&
  registroSemNota.emitente === 'Fornecedor X' && registroSemNota.pecas === 9);

// entrada inválida não grava nada
const produtosAntes = um('SELECT COUNT(*) AS n FROM produtos').n;
const movsAntes = um('SELECT COUNT(*) AS n FROM movimentos').n;
r = await req('/api/entrada-sem-nota', { metodo:'POST', corpo:{
  itens:[
    { nome:'Peça Boa', cor:'Azul', tam:'M', qtd:1, custo:10, preco:22 },
    { nome:'', cor:'Azul', tam:'M', qtd:1, custo:10, preco:22 }
  ] } });
ok('entrada em lote inválida recusada com apontamento', r.status === 400 && /linha 2/i.test(r.dados.erro));
ok('entrada inválida não gravou nada',
  um('SELECT COUNT(*) AS n FROM produtos').n === produtosAntes &&
  um('SELECT COUNT(*) AS n FROM movimentos').n === movsAntes);

// vendedor não lança entrada em lote
r = await req('/api/entrada-sem-nota', { metodo:'POST', token:'tok-vend', corpo:{
  itens:[{ nome:'X', cor:'Azul', tam:'M', qtd:1, custo:10, preco:22 }] } });
ok('vendedor não lança entrada sem nota', r.status === 403);

// nome quebrado vindo de XML (mojibake) é consertado na entrada
r = await req('/api/entrada-sem-nota', { metodo:'POST', corpo:{
  itens:[{ nome:'Calã‡a Teste', cor:'Preto', tam:'M', qtd:1, custo:10, preco:22 }] } });
ok('nome quebrado consertado na entrada', r.status === 200 &&
  !!um("SELECT id FROM produtos WHERE nome='Calça Teste'") &&
  !um("SELECT id FROM produtos WHERE nome LIKE '%ã‡%'"));

// importação de NF continua funcionando e recusa nota repetida
const nota = { chave:'12345678901234567890123456789012345678901234', numero:'77', emitente:'Fornecedor NF',
  itens:[{ cprod:'F5001.M.003', ref:'F5001', corCod:'003', sku:'F5001.M.003', ean:'',
           nome:'Regata NF', cor:'Preto', tam:'M', qtd:2, custo:25, preco:55 }] };
r = await req('/api/importar', { metodo:'POST', corpo: nota });
ok('importação de NF funciona', r.status === 200 && r.dados.pecas === 2);
r = await req('/api/importar', { metodo:'POST', corpo: nota });
ok('nota repetida recusada', r.status === 409);
ok('mapa_itens gravado só pela NF', !!um("SELECT * FROM mapa_itens WHERE cprod='F5001.M.003'"));

// entrada manual de um tamanho continua funcionando
const antesManual = estoque('p2','M');
r = await req('/api/movimentos', { metodo:'POST', corpo:{
  tipo:'entrada', produtoId:'p2', tam:'M', qtd:1, valor:31 } });
ok('entrada manual "Chegou mercadoria" intacta', r.status === 200 && estoque('p2','M') === antesManual + 1);

// histórico de notas de entrada por peça
const f5001 = um("SELECT id FROM produtos WHERE ref='F5001'").id;
r = await req('/api/importar', { metodo:'POST', corpo: Object.assign({}, nota, { chave:'9'.repeat(44), numero:'777',
  itens:[Object.assign({}, nota.itens[0], { qtd:3, custo:28 }), Object.assign({}, nota.itens[0], { cprod:'F5001.G.003', tam:'G', qtd:1, custo:28 })] }) });
r = await req('/api/produtos/' + f5001 + '/entradas');
const h777 = r.dados.entradas.find(e => e.numero === '777');
ok('histórico: uma linha por nota', r.status === 200 && r.dados.entradas.length === 2);
ok('histórico: custo, grade e total da nota', h777.custo === 28 && h777.pecas === 4 && h777.total === 112 &&
  h777.grade.map(g => g.qtd + g.tam).join() === '3M,1G');
sql("UPDATE movimentos SET nota_chave = '' WHERE produto_id = ?", f5001);
r = await req('/api/produtos/' + f5001 + '/entradas');
ok('histórico: entradas antigas nunca recebem nota errada', r.dados.entradas.every(e => !e.numero || (e.numero === '777') === (e.custo === 28)));
sql("UPDATE notas SET importada_em = '2026-10-01T10:00:00.500Z' WHERE numero = '777'");
sql("UPDATE movimentos SET ts = '2026-10-01T10:00:00.000Z' WHERE produto_id = ? AND custo_unit = 28", f5001);
r = await req('/api/produtos/' + f5001 + '/entradas');
ok('histórico: nota antiga deduzida pelo instante', r.dados.entradas.find(e => e.custo === 28).numero === '777');
r = await req('/api/produtos/p2/entradas');
ok('histórico: entrada avulsa sem nota', r.dados.entradas.some(e => e.origem === 'avulsa' && e.custo === 31 && !e.numero));
r = await req('/api/produtos/p2/entradas', { token:'tok-vend' });
ok('histórico: vendedora não vê', r.status === 403);

console.log('\n' + passaram + ' testes passaram.');
