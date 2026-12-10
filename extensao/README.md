# CELK Importar Receitas — extensão de testes

Versão em extensão do Chrome dos dois userscripts do Tampermonkey:

- `importar_receitas.js` — baseado em "CELK — Importar Receitas" (1.9.0)
- `preencher_dispensacao.js` — baseado em "CELK — Preencher Dispensação" (0.11.0)

## Como funciona (0.2)

1. **Importar Receitas** lista as receitas do paciente em poucos segundos,
   sem abrir nenhum PDF: as do Receituário (último ano) e os anexos
   "Receita médica" do Histórico Clínico (Tele Saúde), de qualquer origem e
   com ou sem código — tudo dos **últimos 10 meses**, inclusive vencidas.
2. Cada receita mostra só a data e o tipo (o resto aparece ao passar o
   mouse). Receitas emitidas no mesmo minuto aparecem cada uma com seu link.
   Conforme as receitas são lidas em segundo plano, vão para grupos
   recolhidos abaixo da lista:
   - **sem medicamento fornecido pelo SUS** (nenhum princípio ativo do
     catálogo);
   - **vencidas**: só antibiótico (11 dias) ou só controlado (35 dias),
     contando pela classe do medicamento, não pelo tipo da receita;
   - **fora de Prescrito** (canceladas, dispensadas…).
   Receitas com algum medicamento comum ficam na lista principal mesmo
   depois da validade do tipo, como na prática da farmácia.
3. Clicar numa receita abre um painel na mesma tela: o PDF à esquerda e os
   dados lidos e os medicamentos à direita. Se o PDF não tiver texto, os
   medicamentos vêm do próprio Receituário.
4. **Gerar dispensação** leva a receita para o editor do Preencher
   Dispensação, como antes.

No preenchimento, unidade de origem, profissional e medicamento são
escolhidos direto pela fonte de dados do campo (a mesma busca que o Celk
faz ao digitar). O item é adicionado pelo tokenInput, que avisa o Celk como
num clique, então as validações do servidor continuam valendo. Se a busca
direta falhar, o Preencher volta sozinho a digitar no campo e escolher na
lista, como antes. No console aparece "Selecionado (injetado)" quando o
caminho novo foi usado.

Na revisão ("Revisar dados da dispensação"), o nome do medicamento tem
busca ao digitar 3 letras: mostra os produtos do cadastro do Celk com
unidade e estoque (↑/↓ e Enter, ou clique). Item marcado como "Já
dispensado" tem o botão "Liberar mesmo assim", para adiantar a dispensação;
se o Celk mostrar o aviso de já dispensado, só o aviso é fechado e o item
segue.

O prontuário fica aberto num quadro oculto enquanto a lista estiver na
tela. As receitas do Receituário aparecem primeiro; as da Tele Saúde entram
logo depois. Com a lista na tela, as receitas válidas vão sendo abertas em
segundo plano, uma por vez; quando você clica, normalmente já estão prontas.

A lista fica guardada na aba: ao atualizar a página (F5) ela volta na hora,
com os grupos e os medicamentos já lidos. O prontuário oculto só é reaberto
quando você clica numa receita (o primeiro clique leva alguns segundos). A
lista é apagada quando o paciente é removido do campo ou trocado.
Um clique passa na frente da fila.

Rodam no contexto da página (`world: MAIN`), como o `@inject-into page` dos
userscripts. O PDF.js 3.11.174 vem junto em `lib/` (pdfjs-dist, licença
Apache 2.0) e roda na própria página, sem baixar nada do cdnjs.

## Instalar

1. **Desative os dois userscripts no Tampermonkey.** Com os dois ligados ao
   mesmo tempo, as requisições são interceptadas em dobro.
2. Em `chrome://extensions`, ligue o **Modo do desenvolvedor**.
3. **Carregar sem compactação** → escolha a pasta `extensao/`.

## Medir o tempo de cada etapa

O importador registra o tempo de cada fase. Depois de importar, abra o
console (F12 → Console) e procure as linhas do diagnóstico.
