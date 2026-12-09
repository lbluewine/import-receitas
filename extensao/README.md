# CELK Importar Receitas — extensão de testes

Versão em extensão do Chrome dos dois userscripts do Tampermonkey:

- `importar_receitas.js` — cópia de "CELK — Importar Receitas" (1.9.0)
- `preencher_dispensacao.js` — cópia de "CELK — Preencher Dispensação" (0.11.0)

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
