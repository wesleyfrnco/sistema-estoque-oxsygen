// Gera uma prévia local do front com API falsa e dados de exemplo.
// Uso: node testes/gerar-previa.mjs [arquivo-de-saida.html]
// Nada aqui usa dados reais nem chama o servidor de produção.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const saida = process.argv[2] || join(raiz, '..', 'previa-sistema-estoque.html');
let html = readFileSync(join(raiz, 'index.html'), 'utf8');

const mock = `
<script>
/* PRÉVIA LOCAL: API falsa com dados de exemplo (sem servidor real). */
localStorage.setItem('oxsygen.sessao', JSON.stringify({ token:'previa', nome:'Wesley (prévia)', papel:'dono' }));
const agoraPrev = new Date().toISOString();
const estadoPrev = {
  recursos: { rascunhoPedido:true, descontoPedido:true, entradaSemNota:true },
  eu: { nome:'Wesley (prévia)', papel:'dono' },
  produtos: [
    { id:'p1', nome:'Legging cintura alta', cor:'Preto', corHex:'#2E2724', ref:'F1003', corCod:'003',
      custo:50, custoUltimo:50, custoMedio:50, pecasCompradas:10, preco:110, minimo:1,
      grade:[{tam:'P',qtd:2},{tam:'M',qtd:5},{tam:'G',qtd:1}] },
    { id:'p2', nome:'Top sustentação', cor:'Branco', corHex:'#F7F4F0', ref:'F2007', corCod:'BR',
      custo:30, custoUltimo:30, custoMedio:30, pecasCompradas:8, preco:66.67, minimo:1,
      grade:[{tam:'P',qtd:3},{tam:'M',qtd:0},{tam:'G',qtd:2}] },
    { id:'p3', nome:'Macacão curto', cor:'Vinho', corHex:'#7B3242', ref:'F4001', corCod:'',
      custo:60, custoUltimo:60, custoMedio:60, pecasCompradas:5, preco:132, minimo:1,
      grade:[{tam:'P',qtd:2},{tam:'M',qtd:3}] }
  ],
  movimentos: [],
  cupons: [{ codigo:'GABI10', pessoa:'Gabi', comissao:10, desconto:10, ativo:true }],
  pedidos: [
    { id:'rasc1', numero:12, ts:agoraPrev, cliente:'Maria Exemplo', telefone:'(85) 99999-0000',
      cupom:'', origem:'organico', pagamento:'Pix', status:'rascunho', obs:'',
      descontoTipo:'pct', descontoPct:10, descontoValor:11, total:99, usuario:'Wesley (prévia)',
      codigoSite:'', capi:'', pagamentos:[],
      itens:[{ produtoId:'p1', nome:'Legging cintura alta', cor:'Preto', ref:'F1003', tam:'M',
               qtd:1, unit:99, unitBase:110, unitCheio:110, subtotal:110, desconto:11, total:99 }] },
    { id:'ped1', numero:11, ts:agoraPrev, cliente:'Ana Exemplo', telefone:'(85) 98888-0000',
      cupom:'GABI10', origem:'influencer', pagamento:'Pix', status:'aguardando', obs:'',
      descontoTipo:'', descontoPct:0, descontoValor:0, total:99, usuario:'Wesley (prévia)',
      codigoSite:'', capi:'', pagamentos:[],
      itens:[{ produtoId:'p1', nome:'Legging cintura alta', cor:'Preto', ref:'F1003', tam:'G',
               qtd:1, unit:99, unitBase:99, unitCheio:110, subtotal:99, desconto:0, total:99 }] }
  ]
};
let proxNumero = 13;
const respPrev = dados => new Response(JSON.stringify(dados),
  { status:200, headers:{ 'Content-Type':'application/json' } });
window.fetch = async (url, cfg) => {
  const rota = String(url).replace(/^https?:\\/\\/[^/]+/, '');
  const metodo = (cfg && cfg.method) || 'GET';
  const corpo = cfg && cfg.body ? JSON.parse(cfg.body) : {};
  if (rota.startsWith('/api/estado')) return respPrev(JSON.parse(JSON.stringify(estadoPrev)));
  if (/\\/entradas$/.test(rota)) return respPrev({ entradas:[
    { ts:'2026-12-08T14:00:00Z', origem:'nf', numero:'162088', fornecedor:'Fornecedor Exemplo Ltda', obs:'', custo:53.13, pecas:4, total:212.52, grade:[{tam:'P',qtd:1},{tam:'M',qtd:2},{tam:'G',qtd:1}] },
    { ts:'2026-11-20T14:00:00Z', origem:'sem_nota', numero:'', fornecedor:'', obs:'reposição', custo:50, pecas:1, total:50, grade:[{tam:'M',qtd:1}] },
    { ts:'2026-10-10T14:00:00Z', origem:'avulsa', numero:'', fornecedor:'', obs:'', custo:50, pecas:2, total:100, grade:[{tam:'G',qtd:2}] }] });
  if (rota === '/api/equipe') return respPrev({ equipe:[{ id:'dono1', nome:'Wesley (prévia)', papel:'dono', ativo:1 }] });
  if (rota === '/api/saude') return respPrev({ ok:true, instalado:true });
  if (rota === '/api/pedidos' && metodo === 'POST' || rota.startsWith('/api/pedidos/') && metodo === 'PUT') {
    const subtotal = corpo.itens.reduce((s,i) => s + i.valorBase*i.qtd, 0);
    const desconto = corpo.descontoTipo === 'pct' ? Math.round(subtotal*corpo.descontoPct)/100
      : (corpo.descontoValor || 0);
    const total = Math.round((subtotal-desconto)*100)/100;
    const id = metodo === 'PUT' ? rota.split('/')[3] : 'prev'+proxNumero;
    const numero = metodo === 'PUT'
      ? (estadoPrev.pedidos.find(p => p.id===id) || {}).numero : proxNumero++;
    const pedido = { id, numero, ts:corpo.ts || agoraPrev, cliente:corpo.cliente, telefone:corpo.telefone,
      cupom:corpo.cupom, origem:corpo.origem, pagamento:corpo.pagamento, status:corpo.status,
      obs:corpo.obs, descontoTipo:corpo.descontoTipo, descontoPct:corpo.descontoPct,
      descontoValor:Math.round(desconto*100)/100, total, usuario:'Wesley (prévia)',
      codigoSite:corpo.codigoSite, capi:'', pagamentos: corpo.status==='pago'
        ? [{ id:'pg1', ts:agoraPrev, valor:total, forma:corpo.pagamento, parcelas:corpo.parcelas||1, usuario:'Wesley (prévia)' }] : [],
      itens: corpo.itens.map(i => {
        const p = estadoPrev.produtos.find(x => x.id===i.produtoId) || {};
        const descLinha = subtotal ? desconto * (i.valorBase*i.qtd) / subtotal : 0;
        return { produtoId:i.produtoId, nome:p.nome||'', cor:p.cor||'', ref:p.ref||'', tam:i.tam, qtd:i.qtd,
          unit:(i.valorBase*i.qtd-descLinha)/i.qtd, unitBase:i.valorBase, unitCheio:p.preco||i.valorBase,
          subtotal:i.valorBase*i.qtd, desconto:descLinha, total:i.valorBase*i.qtd-descLinha };
      }) };
    const idx = estadoPrev.pedidos.findIndex(p => p.id===id);
    if (idx >= 0) estadoPrev.pedidos[idx] = pedido; else estadoPrev.pedidos.unshift(pedido);
    return respPrev({ ok:true, id, numero, total, status:corpo.status });
  }
  if (rota.startsWith('/api/pedidos/') && metodo === 'POST') {
    const id = rota.split('/')[3];
    const p = estadoPrev.pedidos.find(x => x.id===id);
    if (p && corpo.status === 'excluido') estadoPrev.pedidos = estadoPrev.pedidos.filter(x => x.id!==id);
    else if (p) p.status = corpo.status;
    return respPrev({ ok:true });
  }
  if (rota === '/api/entrada-sem-nota') {
    let criados = 0;
    corpo.itens.forEach(it => {
      let p = estadoPrev.produtos.find(x => x.nome.toLowerCase()===it.nome.toLowerCase() &&
        (x.cor||'').toLowerCase()===(it.cor||'').toLowerCase());
      if (!p) { p = { id:'prev'+Math.random().toString(36).slice(2,8), nome:it.nome, cor:it.cor,
        corHex:it.corHex, ref:it.ref, corCod:'', custo:it.custo, preco:it.preco, minimo:1, grade:[] };
        estadoPrev.produtos.push(p); criados++; }
      p.custo = it.custo || p.custo; p.preco = it.preco || p.preco;
      const g = p.grade.find(x => x.tam===it.tam);
      if (g) g.qtd += it.qtd; else p.grade.push({ tam:it.tam, qtd:it.qtd });
    });
    return respPrev({ ok:true, criados, atualizados:0,
      pecas:corpo.itens.reduce((s,i)=>s+i.qtd,0), valor:0, semNota:true });
  }
  return respPrev({ ok:true });
};
</script>
`;

html = html.replace('<script>\n\'use strict\';', mock + '<script>\n\'use strict\';');
html = html.replace('<title>oxsygen · controle de estoque</title>',
  '<title>PRÉVIA LOCAL · oxsygen · controle de estoque</title>');
writeFileSync(saida, html);
console.log('Prévia gerada em ' + saida);
