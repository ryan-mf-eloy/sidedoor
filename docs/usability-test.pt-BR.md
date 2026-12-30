# Roteiro de teste com usuários

Para observar 3 a 5 pessoas que nunca usaram o Sidegate. Cada sessão leva cerca
de 40 minutos. O objetivo é achar o que confunde, não avaliar a pessoa.

## Antes

Comece com uma instalação vazia, em outra pasta e outras portas:

```bash
SIDEGATE_HOME=/tmp/teste-sidegate sidegate start --port 4910 --ingest-port 4911 --open
```

Convide quem integra APIs no dia a dia: pelo menos uma pessoa de back-end e uma de
front-end. Peça permissão para gravar a tela.

## Como conduzir

- Diga: "Estou testando o produto, não você. Pense em voz alta."
- Leia a tarefa e não explique mais nada. Se pedirem ajuda, pergunte: "O que você
  faria se eu não estivesse aqui?"
- Ajude só depois de três minutos parado, e anote que ajudou.

## Tarefas

1. Olhando só esta tela, para que serve este produto?
2. Crie um endereço que receba eventos da Stripe, com verificação de assinatura.
3. Envie um evento de teste e diga o valor do pagamento.
4. Crie uma API falsa que responda `GET /pedidos/123` com o número pedido.
5. Faça ela responder erro 422 quando `valor` passar de 1000.
6. Descubra por que um aviso enviado ao seu app não chegou.
7. Conecte um agente de IA que possa olhar, mas não mudar nada.
8. Guarde uma cópia da configuração no seu projeto.

## O que anotar

| Tarefa | Concluiu? | Precisou de ajuda? | Tempo | Onde travou (texto exato da tela) |
| --- | --- | --- | --- | --- |
| 1 | | | | |

No fim, pergunte: "O que foi mais difícil?" e "O que você esperava encontrar e não
achou?"

## Como decidir

- Duas ou mais pessoas travaram no mesmo ponto: corrija antes de divulgar.
- Alguém entendeu errado o que ficaria público ou o que um agente pode fazer:
  corrija sempre, mesmo que tenha sido só uma pessoa.
- Uma pessoa hesitou e seguiu sozinha: anote e observe na próxima rodada.
