# Avisos por e-mail com Google Apps Script (grátis, sem cartão)

Faça num computador, se puder. Use de preferência um Gmail só para os avisos:
é dele que os e-mails vão sair.

## 1. Pegar a chave do Firebase
1. Entre em https://console.firebase.google.com e abra o projeto do Agendia.
2. Engrenagem > **Configurações do projeto** > aba **Contas de serviço**.
3. Clique em **Gerar nova chave privada**. Um arquivo `.json` será baixado.

**Essa chave dá acesso total ao seu banco.** Não envie no chat, por e-mail
ou para o GitHub.

## 2. Criar o script
1. Entre em https://script.google.com com o Gmail dos avisos.
2. **Novo projeto**. Dê o nome "Agendia avisos".
3. Apague o que estiver no editor, cole todo o conteúdo de `Codigo.gs` e salve.

## 3. Guardar a chave
1. Engrenagem **Configurações do projeto** > **Propriedades do script** >
   **Adicionar propriedade do script**.
2. Propriedade: `FIREBASE_CHAVE`
3. Valor: abra o `.json` no Bloco de Notas, copie tudo e cole.
4. Salve. Depois apague o arquivo baixado.

## 4. Testar
1. Volte ao editor, escolha a função **testar** no topo e clique em **Executar**.
2. Autorize. Se aparecer "O Google não verificou este app", é o seu próprio
   script: **Avançado** > **Acessar Agendia avisos**.
3. Deve chegar um e-mail de teste nesse Gmail.

## 5. Ligar
Escolha a função **instalar** e clique em **Executar**.

## 6. Envio na hora
1. No alto, **Implantar** > **Nova implantação**.
2. Na engrenagem, escolha **App da Web**.
3. Executar como: **Eu**. Quem pode acessar: **Qualquer pessoa**.
4. **Implantar** e copie o endereço que termina em `/exec`.
5. Esse endereço vai em `js/config/avisos.js` no site.

Ao trocar o código depois, use **Implantar** > **Gerenciar implantações** >
lápis > Versão: **Nova versão**. Assim o endereço não muda.

## Bom saber
- Limite do Gmail comum: 100 destinatários por dia, somando todas as barbearias.
- O sino do painel mostra se cada e-mail saiu ou falhou. São 5 tentativas; depois há o botão **Tentar de novo**.
- O profissional só recebe se tiver e-mail no cadastro dele.
- Para desligar tudo, execute a função **desligar**.
