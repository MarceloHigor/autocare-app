# AutoCare independente (PWA)

Aplicativo instalável no telefone, em português brasileiro, para registrar veículos, manutenções realizadas, próximas manutenções e gastos.

## Como os dados são salvos

**Padrão: só neste telefone.** Na primeira abertura o AutoCare já funciona completo, sem conta, sem token e sem internet. Os registros ficam no armazenamento local do aparelho e o botão no topo mostra **“Só neste telefone”**.

**Nuvem opcional:** em **Mais → Nuvem (opcional)** existe a opção **“Salvar também na nuvem (GitHub)”**, desligada por padrão. Ao ativar e preencher usuário, repositório, branch, arquivo e token fino, os dados também são salvos em um repositório privado do GitHub e o topo passa a mostrar o estado da sincronização. Ao desativar, volta a salvar só no telefone, **sem apagar nenhum dado**.

> Atenção ao modo só local: se desinstalar o aplicativo ou limpar os dados do navegador, os registros locais somem. Use **Mais → Exportar registros** de tempos em tempos, ou ative a nuvem.

## Instalar e usar (sem nuvem)

Para instalar, os arquivos do aplicativo precisam estar em um endereço web na primeira vez (por exemplo, GitHub Pages, como abaixo). Isso publica só o programa, sem nenhum dado seu. Depois de instalado, ele abre pelo ícone e funciona offline.

### Android / Chrome

1. Abra o endereço do AutoCare.
2. Toque no menu do navegador.
3. Escolha **Instalar aplicativo** ou **Adicionar à tela inicial**.
4. Abra pelo ícone e cadastre o veículo. Pronto — nenhum cadastro ou token é pedido.

### iPhone / Safari

1. Abra o endereço no Safari.
2. Toque em **Compartilhar → Adicionar à Tela de Início**.
3. Abra pelo ícone e use normalmente.

Instale **antes** de qualquer configuração, para não configurar no navegador e ter de repetir no aplicativo instalado. Não limpe os dados do navegador/site depois de instalar, pois é lá que ficam os registros locais (e o token, se a nuvem for ativada).

## Migrar os dados atuais do AutoCare do Muse

O arquivo `dados-iniciais.json` deste pacote contém os dados atuais (veículo e manutenção agendada) **apenas para migração**. Ele não faz parte do aplicativo público e não deve ser enviado ao repositório do app.

Duas formas de migrar:

1. **Pelo backup (mais simples):** no telefone, abra **Mais → Importar backup** e escolha o `dados-iniciais.json`. Confira veículo e agendamento.
2. **Pela nuvem:** crie o repositório privado de dados (abaixo), coloque o conteúdo de `dados-iniciais.json` como `dados.json` nele e só então ative a nuvem no aplicativo ainda vazio — ele baixa os dados do GitHub.

## Ativar a nuvem no GitHub (opcional)

São necessários **dois repositórios separados**. Nenhum deles é necessário para usar o aplicativo só no telefone.

### 1. Repositório público do aplicativo — `autocare-app`

1. Crie um repositório chamado **`autocare-app`**, visibilidade **Public**.
2. Envie para a raiz somente os arquivos do aplicativo:
   - `index.html`, `app.css`, `app.js`, `manifest.webmanifest`, `sw.js`
   - `icon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`
   - `README.md`
3. **Não envie `dados-iniciais.json`** para esse repositório: ele tem dados pessoais de migração.
4. Em **Settings → Pages → Build and deployment**, escolha **Deploy from a branch**, branch **`main`**, pasta **`/ (root)`**, e salve.
5. O endereço fica no formato `https://SEU-USUARIO.github.io/autocare-app/` — é esse link que instala o aplicativo no telefone.

> O site do GitHub Pages deve ser tratado como público. Por isso ele contém só o programa, sem dados e sem token.

### 2. Repositório privado de dados — `autocare-dados`

1. Crie outro repositório chamado **`autocare-dados`**, visibilidade **Private**.
2. Não ative GitHub Pages nele.
3. Não é obrigatório criar `dados.json` manualmente: na primeira sincronização, se o arquivo não existir, o aplicativo cria a partir dos dados do telefone. Para migrar os dados atuais, use o `dados-iniciais.json` como descrito acima.
4. Se a Muse for ajudar na publicação, selecione os dois repositórios no acesso dela quando solicitado.

### 3. Gerar o token fino

1. No GitHub: foto do perfil → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Nome: `AutoCare - celular` (um token por aparelho, se usar em mais de um).
3. Validade: por exemplo **1 ano**. Anote para renovar antes de expirar.
4. **Repository access:** **Only select repositories** → somente **`autocare-dados`**.
5. **Repository permissions:** somente **Contents: Read and write** (metadados obrigatórios podem vir automaticamente).
6. Gere e configure imediatamente no telefone. Nunca envie o token por WhatsApp, e-mail ou conversa; nunca coloque o token no código ou em arquivo de repositório; não compartilhe a senha da conta.

### 4. Ativar no telefone

1. Abra o AutoCare pelo ícone instalado.
2. Vá em **Mais → Nuvem (opcional)** e marque **“Salvar também na nuvem (GitHub)”**.
3. Preencha: usuário do GitHub (owner), repositório `autocare-dados`, branch `main`, arquivo `dados.json`, seu nome e o token fino.
4. Toque em **Salvar configuração** e confira o topo mostrar **“Nuvem sincronizada”**.
5. Teste: registre uma manutenção fictícia ou atualize a quilometragem e confira se o arquivo `dados.json` mudou no repositório privado. Depois apague o teste, se tiver criado um.

Se já existirem dados dos dois lados (telefone e GitHub) na primeira ativação, o aplicativo **não sobrescreve nada sozinho**: ele mostra o conflito e pede para escolher qual versão fica.

## Como a sincronização funciona

- Cada alteração salva uma nova versão de `dados.json` usando o SHA atual; cada salvamento vira um commit no histórico do repositório privado.
- Sem internet, a alteração fica como rascunho pendente no aparelho e o aplicativo oferece **Tentar novamente**.
- Se outra versão for salva antes (outro aparelho), o conflito é detectado e nada é sobrescrito silenciosamente.
- A última versão conhecida fica em cache local para uso offline.
- Desativar a nuvem não apaga dados locais nem o arquivo no GitHub; só para de sincronizar.
- **Remover token deste aparelho** apaga o token local e desativa a nuvem, mas não revoga o token no GitHub. Para revogar de verdade: **Settings → Developer settings → Fine-grained tokens** e exclua o token daquele aparelho.

## Backup

1. **Exportação manual:** **Mais → Exportar registros** baixa um JSON sem token. Guarde fora do telefone.
2. **Importação:** **Mais → Importar backup** substitui os dados atuais pelos do arquivo, com confirmação.
3. **Histórico do GitHub** (se a nuvem estiver ativa): cada alteração em `dados.json` fica registrada como commit no repositório privado.

## Avisos de manutenção

O aplicativo mostra aviso visual na tela inicial e em **Próximas** quando uma manutenção agendada estiver vencida ou faltando **7 dias ou 500 km**. O aviso por quilometragem depende de manter a quilometragem atual atualizada (botão **Atualizar km**; registrar uma manutenção com km maior atualiza sozinho).

Em **Mais → Notificações** dá para ativar avisos neste aparelho (o navegador pede permissão), desativar ou enviar uma notificação de teste: manutenção perto avisa uma vez e vencida repete no máximo uma vez por dia. Sem um servidor de avisos, não há garantia com o aplicativo totalmente fechado por muito tempo: os avisos são verificados ao abrir, ao voltar ao aplicativo e enquanto ele está ativo ou recente.

Em **Mais → Aparência**, o tema pode ser **Automático** (acompanha o telefone), **Claro** ou **Escuro**, salvo neste aparelho.

## Segurança e limites

- Sem fontes, scripts ou imagens externas; a política de segurança permite conexão externa somente com `https://api.github.com`.
- O token, quando configurado, fica somente no armazenamento local daquele aparelho e nunca entra na exportação de backup.
- Quem tiver o telefone desbloqueado pode ver os registros. Use bloqueio de tela.
- Não torne `autocare-dados` público e não ative Pages nele.
- Cada salvamento na nuvem regrava o `dados.json` inteiro; adequado para uso pessoal, não é banco transacional.

## Arquivos deste pacote

- `index.html` — estrutura e política de segurança.
- `app.css` — visual mobile-first, com tema claro/escuro.
- `app.js` — telas, CRUD, tags, relatórios, backup e sincronização opcional com a API do GitHub.
- `prefs.js` — tema automático/claro/escuro e notificações locais deste aparelho.
- `manifest.webmanifest` — instalação como PWA.
- `sw.js` — cache da interface para abertura offline e clique na notificação.
- `icon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` — ícones do aplicativo.
- `dados-iniciais.json` — dados atuais para migração; **não publicar** junto do aplicativo.
- `README.md` — este passo a passo.
