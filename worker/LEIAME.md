# Worker do sistema de estoque

Este é o servidor do sistema (oxsygen-estoque na Cloudflare).

- Qualquer alteração em `worker/` publicada no branch `main` é enviada para a Cloudflare
  automaticamente pelo GitHub Actions (aba Actions do repositório).
- Segredos (`SEGREDO`, `META_CAPI_TOKEN`) ficam só no painel da Cloudflare.
- Backup: sem cópia diária automática (R2 não ativado na conta, decisão de 2026-12-23).
  No sistema, em Resumo > Backup, o dono baixa uma cópia na hora quando quiser.
- Testes locais (D1 falso em memória, sem tocar produção): `node testes/worker.test.mjs`.
- Prévia visual do front com dados de exemplo: `node testes/gerar-previa.mjs` gera
  `previa-sistema-estoque.html` ao lado do repositório; abra o arquivo no navegador.
