# Bot Paneleiro · Vitrine de produtos

Vitrine estática hospedável na Vercel, com integração preparada para um banco PostgreSQL hospedado pelo Supabase. Após criar e configurar o projeto, os dados ficam na nuvem e o computador do usuário não precisa ficar ligado.

## Segurança implementada

- A página usa somente a chave pública do Supabase. Não usa nem distribui chave `secret` ou `service_role`.
- Row Level Security (RLS) fica ativado nas tabelas. Visitantes só leem produtos publicados.
- A tabela de administradores não tem acesso pelo navegador. O cadastro de administradores só é feito pelo SQL Editor do projeto.
- Criar, editar e excluir produtos requer uma conta incluída na lista administrativa e sessão AAL2 com TOTP.
- A sessão de autenticação fica apenas em memória. Fechar o modal de administração mantém a sessão na aba atual. Fechar ou recarregar a página encerra a sessão, que também bloqueia após 15 minutos sem atividade.
- As métricas usam um identificador aleatório temporário por aba. O painel não coleta IP nem e-mail e mostra visitas, visualizações de produtos e cliques nos links.
- A Vercel envia CSP, HSTS, proteção contra enquadramento, `nosniff`, política de referência e política de permissões.
- O frontend não usa fontes, bibliotecas ou scripts de terceiros.
- Os links de download dos produtos publicados são públicos, pois fazem parte da vitrine. Não use links privados nem arquivos que só devam ser liberados depois do pagamento sem um checkout e uma entrega protegidos.

Nenhuma proteção elimina todos os riscos. Mantenha a conta Supabase protegida com MFA, use uma senha longa e exclusiva e revise os alertas do Security Advisor.

## Preparar o banco Supabase

1. Crie um projeto Supabase e guarde a senha do banco em um gerenciador de senhas. Essa senha não é usada pelo site.
2. No SQL Editor do projeto, execute `supabase/schema.sql`.
3. Para ativar as métricas, execute também `supabase/analytics.sql`.
4. Em Authentication > Users, crie um usuário administrador com e-mail confirmado e uma senha longa e exclusiva. Não habilite cadastro público. Depois de criar o administrador, mantenha os novos cadastros desativados.
5. Copie o UUID desse usuário e substitua `PASTE_ADMIN_USER_UUID_HERE` em `supabase/bootstrap-admin.sql`. Execute a instrução pelo SQL Editor.
6. No painel do Supabase, ative MFA TOTP para Auth e confirme que a verificação está habilitada. O primeiro acesso ao painel da vitrine solicita a configuração do autenticador. O SQL exige `aal2` para qualquer alteração de produto.
7. Em Settings > API Keys, copie a Project URL e a chave Publishable (`sb_publishable_...`). Coloque esses dois valores em `config.js`. Essa chave é pública e as políticas RLS limitam o que ela pode fazer. Nunca coloque a chave Secret (`sb_secret_...`) ou a antiga `service_role` em `config.js`, HTML, JavaScript ou Git.

## Publicar na Vercel

Envie a pasta do site para a Vercel. A `index.html` fica na raiz e a configuração `vercel.json` aplica cabeçalhos de segurança. O diretório `supabase/` e o README são excluídos do envio pelo `.vercelignore`.

O login por senha e TOTP desta página não usa redirecionamento. Configure o domínio em Authentication > URL Configuration > Redirect URLs apenas se adicionar links de confirmação ou recuperação por e-mail.

## Limites desta primeira versão

- O catálogo suporta até 100 produtos carregados por vez.
- As métricas são aproximadas. Uma visita representa uma aba do navegador, cada produto é contado uma vez por sessão e as visualizações são registradas quando o cartão do produto aparece na tela. Como não há checkout integrado, o painel não mede vendas nem faturamento.
- O botão do produto abre o link de download ou acesso fornecido. Não há checkout, cobrança, entrega de arquivos nem proteção dos arquivos hospedados fora do Supabase.
- A URL e a chave Publishable em `config.js` são públicas por definição. A segurança dos dados depende de RLS, da configuração MFA e da proteção da conta administrativa.
- RLS evita acessos não autorizados, mas não substitui backups. Configure e teste backups conforme as opções do plano Supabase escolhido.
- A integração não consegue criar um projeto remoto sem uma conta Supabase e os passos de configuração acima. Nenhuma senha ou chave privada deve ser enviada pelo chat.
