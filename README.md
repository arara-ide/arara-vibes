# Arara Vibes

Um chat flutuante do Arara Code que fica por cima dos outros aplicativos. Ele abre direto na conversa e usa o mesmo login da IDE. Se você não estiver logado, aparece o botão Entrar.

O Vibes abre o Arara Code RS em segundo plano na pasta `~/.arara/workspace`. Você não precisa escolher pasta nem ver o editor. A IA, as ferramentas, as permissões, os navegadores e o Obsidian são os mesmos do Arara AI instalado. Este pacote tem só a janela do chat e a conexão com a IDE.

## Atalhos

- **Mostrar/esconder:** `Option+Space` no macOS, `Ctrl+Shift+Space` no Windows e Linux.
- **Fechar a janela:** só esconde o Vibes.
- **Sair (na bandeja):** fecha o Vibes e a IDE escondida.

Fixar e recolher a janela não apagam a conversa.

## Atualizações

Clique no botão de atualizar no topo, ou em **Verificar atualizações** na bandeja. A tela mostra a versão instalada e a disponível do Arara Code RS e do Arara Vibes. O Vibes verifica as atualizações a cada 20 minutos no macOS e no Linux e a cada hora no Windows.

O Vibes precisa do Arara Code RS com suporte ao modo oculto, presente a partir da versão 0.1.3. O Arara Code convencional pode permanecer instalado.

- Se o RS estiver ausente ou for incompatível, abra **Atualizações** e instale o RS. No macOS, confirme o pedido. No Linux, execute o comando de instalação do pacote e verifique as atualizações novamente.
- Se o RS já for compatível, o Vibes usa a instalação existente e oferece atualização quando houver uma versão mais nova.
- Se uma atualização do Vibes exigir a instalação do RS, o aplicativo verifica primeiro o RS. Se o download falhar ou você cancelar a instalação, tente novamente em **Atualizações**.

No macOS, salve seu trabalho e feche o editor RS quando solicitado. O Vibes reinicia o host em segundo plano após a troca. No Windows, o serviço de atualizações ainda não oferece o RS. Use o build local ou uma instalação manual do RS em `Arara Code RS` ou `arara-code-rs` dentro de `Program Files` ou `%LOCALAPPDATA%/Programs`.

## Desenvolvimento

Branches: `development` para o dia a dia, `main` para a versão estável.

Prepare `arara-ai`, `arara-code-rs` e `arara-code` ao lado do Vibes. O último fornece os scripts compartilhados de ambiente e atualização. Compile o RS com o patch `0153-background-window` antes de iniciar o Vibes.

```bash
npm ci
npm --prefix ../arara-ai run build
npm run build
npm start
```

O `npm start` já usa `--no-sandbox --production`.

O Vibes procura `rscode` em `../arara-code-rs/.work/rscode/native/target/debug` e depois em `release`. Para escolher outro binário, defina `ARARA_RS_BINARY`. O host carrega o Arara AI compilado e usa `~/.arara/vibes/profile`. A versão instalada precisa declarar `companionHostVersion: 1`.

## Testes

```bash
npm run typecheck
npm run lint
npm test
npm run check:i18n
npm run build
npm run test:smoke
npm run test:host:rust
npm run test:updates
node ../arara-ai/scripts/test-vibes-ide.cjs --app
```

O teste `test:host:rust` conecta o toolkit ao RS e verifica o catálogo. No macOS, também verifica a ausência de janela e ícone no Dock. O último comando usa um executável explícito para testar a IDE Electron e o Vibes de verdade, com perfis temporários e uma IA simulada. Nenhuma conta real é usada.

No macOS, rode `npm run test:updates:rust -- "<novo.dmg>" "<RS anterior.app>" <versão> ["<RS compatível anterior.app>"]` com arquivos locais. O teste instala apenas em uma pasta temporária, simula as respostas do catálogo e do diálogo e verifica o cancelamento, a reconexão e a reabertura. O último argumento acrescenta o caso de atualização com o host em execução.

Para ver no navegador do Arara Code:

```bash
node ../arara-ai/scripts/test-vibes-ide.cjs --keep
ARARA_VIBES_HOSTS=<pasta mostrada pelo teste> npm run preview
```

Abra a URL que aparecer. Ações nativas da janela só funcionam no app Electron.

## Pacotes Linux e Windows

`npm run package:linux` gera o `.deb` e o AppImage. O `.deb` instala em `/opt/AraraVibes`, sem espaços no caminho do executável, e configura o helper `chrome-sandbox` como `root:root` com modo `4755`. A configuração não depende de um teste de namespaces executado como root: esse teste não representa as restrições de AppArmor da sessão do usuário. Os dados continuam em `~/.config/arara-vibes` e `~/.arara/vibes`.

O lançador Linux remove `ELECTRON_RUN_AS_NODE` herdado. No AppImage, aplica também `--no-sandbox` ao abrir diretamente o arquivo, assim como a entrada desktop do formato já solicitava. O AppImage montado não permite usar seu helper SUID; para executar com o sandbox do Chromium ativo, use o `.deb`. Nenhuma configuração global de AppArmor ou do kernel é alterada.

Os ícones Linux são distribuídos em 16, 24, 32, 48, 64, 128, 256, 512 e 1024 px; a instalação atualiza os caches de aplicações e ícones. `npm run build:icons` regenera esses arquivos a partir da marca original.

`npm run package:win` conserva o nome Arara Vibes e gera instalador NSIS e ZIP com a marca dourada no executável. A esteira valida o ícone extraído pelo Windows e executa o smoke test do aplicativo empacotado no runner Windows. No Linux, instala o `.deb`, confere permissões e ícones e executa o smoke test do pacote instalado e do AppImage extraído. Os testes usam perfis temporários e não enviam mensagens em contas reais.

## Créditos

Ícones: Codicons, da Microsoft, licença MIT (veja `assets/codicons-LICENSE`). Logo: marca pública do Arara Code.
