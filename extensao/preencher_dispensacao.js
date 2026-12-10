// ==UserScript==
// @name         CELK — Preencher Dispensação
// @namespace    celk.preencher.dispensacao
// @version      0.11.0
// @description  Mantém o preenchimento automático e reformula a janela de revisão em cabeçalho fixo, corpo rolável e rodapé de ações.
// @match        https://criciuma.celk.com.br/materiais/dispensacao/*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

(function () {
    "use strict";

    const CHAVE_RECEITA_EDICAO = "tm_celk_receita_edicao_v1";
    const CHAVE_RECEITA_FINAL = "tm_celk_receita_final_v1";
    const EVENTO_EDITAR_RECEITA = "celk:editar-receita";
    const EVENTO_RECEITA_FINAL = "celk:receita-editada";

    const ID_MODAL = "tm-celk-editor-dispensacao";
    const ID_AVISO = "tm-celk-aviso-preenchimento";
    const ID_ESTILOS = "tm-celk-estilos-preenchimento";

    const SELETOR_PACIENTE_ID =
        'input[wicketpath="form_identificacao_usuarioCadsusDestino_descricao_textField"]';
    const SELETOR_PACIENTE_TOKEN =
        '[wicketpath="form_identificacao_usuarioCadsusDestino_descricao"] li[class*="token-input-token"] p';

    const SELETOR_TIPO_RECEITA =
        'select[wicketpath="form_dadosReceita_tipoReceita"]';
    const SELETOR_DATA_RECEITA =
        'input[wicketpath="form_dadosReceita_dataReceita_data"]';

    const SELETOR_UNIDADE_WRAPPER =
        '[wicketpath="form_dadosReceita_empresaOrigem_descricao"]';
    const SELETOR_PROFISSIONAL_WRAPPER =
        '[wicketpath="form_dadosReceita_profissional_descricao"]';
    const SELETOR_PRODUTO_WRAPPER =
        '[wicketpath="form_containerItem_produto_descricao"]';

    const SELETOR_ADICIONAR_ITEM =
        'input[wicketpath="form_containerItem_btnAdicionarItem"]';
    const SELETOR_CORPO_ITENS =
        '[wicketpath="form_containerItem_tableItems_table_body"]';

    const SELETOR_MODAL_QUANTIDADE_PRESCRITA =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_quantidadePrescrita"]';
    const SELETOR_MODAL_POSOLOGIA =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_posologia"]';
    const SELETOR_MODAL_TIPO_USO =
        'select[wicketpath^="formModal_modals_"][wicketpath$="_content_form_tipoUso"]';
    const SELETOR_MODAL_QUANTIDADE_DISPENSADA =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_quantidadeDispensada"]';

    const SELETOR_MODAL_LOTE =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_pnlSaidaLote_lote"]';
    const SELETOR_MODAL_QUANTIDADE_LOTE =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_quantidadeLote"]';
    const SELETOR_MODAL_ADICIONAR_LOTE =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_btnAdicionarLote"]';
    const SELETOR_MODAL_CORPO_LOTES =
        'tbody[wicketpath^="formModal_modals_"][wicketpath$="_content_form_tblLotes_table_body"]';

    const SELETOR_MODAL_ADICIONAR =
        'input[wicketpath^="formModal_modals_"][wicketpath$="_content_form_btnAdicionar"]';

    /* ------------------------------------------------------------------ */
    /* QUANTIDADE A DISPENSAR                                             */
    /*                                                                    */
    /* Sai a QUANTIDADE PRESCRITA, sem cálculo de período nem             */
    /* arredondamento por cartela.                                        */
    /*                                                                    */
    /* A única conversão é a da embalagem, porque "1 caixa" não é uma     */
    /* quantidade que o CELK aceita — ele espera unidades:                */
    /*                                                                    */
    /*   1 caixa / 1 cx / 1 cartela   ->  10 unidades                     */
    /*   1 frasco / 1 fr / 1 ampola   ->   1 unidade                      */
    /*   60 comprimidos               ->  60 unidades (inalterado)        */
    /*                                                                    */
    /* Para mais de uma embalagem o fator se multiplica: 2 caixas = 20.   */
    /*                                                                    */
    /* Só a janela de revisão é afetada. A receita importada e o          */
    /* histórico continuam mostrando a quantidade original.               */
    /* ------------------------------------------------------------------ */

    /*
     * Unidades de embalagem e quantas unidades dispensáveis cada uma vale.
     * Edite aqui se a embalagem padrão da farmácia mudar.
     */
    const UNIDADES_DE_EMBALAGEM = [
        {
            fator: 10,
            expressao: /\b(?:CAIXAS?|CXS?|CARTELAS?|CART)\b/
        },
        {
            fator: 1,
            expressao:
                /\b(?:FRASCOS?|FRS?|AMPOLAS?|AMPS?|TUBOS?|BISNAGAS?|POTES?|SERINGAS?|ENVELOPES?|SACH[EÊ]S?)\b/
        }
    ];

    const TIPOS_RECEITA = [
        { valor: "306925094", texto: "Branca ATB" },
        { valor: "167252", texto: "Prescrição Interna" },
        { valor: "2", texto: "Branca ( C )" },
        { valor: "3", texto: "Azul (B)" },
        { valor: "4", texto: "Amarela" },
        { valor: "264054300", texto: "Branca (C2)" },
        { valor: "1", texto: "Receita Basica" }
    ];

    /*
     * Elemento que estava focado quando a janela foi aberta. O foco volta
     * para ele assim que a revisão é fechada.
     */
    let focoAnteriorEditor = null;

    /* ------------------------------------------------------------------ */
    /* CATÁLOGO DE MEDICAMENTOS FORNECIDOS                                */
    /* ------------------------------------------------------------------ */

    /*
     * Origem: "Relatório de Giro de Estoque" — FARMACIA DISTRITAL BOA VISTA,
     * período de 01/07/2026 a 31/07/2026. 180 itens, copiados literalmente do
     * relatório para que uma reexportação futura seja fácil de comparar.
     *
     * PARA ATUALIZAR: exporte o relatório novamente e substitua a lista
     * inteira. Este bloco é IDÊNTICO nos dois userscripts (Importar Receitas
     * e Preencher Dispensação) — ao mexer em um, replique no outro.
     *
     * LIMITE CONHECIDO: o relatório traz o que teve movimento no período. Um
     * medicamento fornecido, porém parado no mês, não aparece aqui. É por
     * isso que o painel apenas OCULTA (com contador para revelar) as receitas
     * sem item do catálogo, em vez de descartá-las.
     */
    const CATALOGO_MEDICAMENTOS_FORNECIDOS = [
        "ACETILCISTEINA 600MG/ENV 5GR (FARM. DISTRITAIS)",
        "ACICLOVIR 200MG (FARM. DISTRITAIS)",
        "ACICLOVIR 50MG/G",
        "ACIDO FOLICO 0,2 MG/ML FRASCO DE 30 ML",
        "ALBENDAZOL 400MG",
        "ALBENDAZOL 40MG/ML FRASCO DE 10ML",
        "ALOPURINOL 100 MG",
        "AMIODARONA 200MG",
        "AMITRIPTILINA 25 MG",
        "AMOXICILINA 250MG/5ML - SUSP. ORAL 60 ML",
        "AMOXICILINA 500 MG",
        "AMOXICILINA+CLAVULANATO DE POTÁSSIO 250+62,5MG/5ML - SUSP. ORAL 75ML",
        "AMOXICILINA+CLAVULANATO DE POTÁSSIO 500+125MG",
        "ANLODIPINO 5MG",
        "ATENOLOL 50MG",
        "AZITROMICINA 200MG/5ML",
        "AZITROMICINA 500MG",
        "BENZILPENICILINA BENZATINA 1.200.000UI - PÓ P/ SUSP. INJETÁVEL",
        "BENZILPENICILINA BENZATINA 600.000UI - PÓ P/ SUSP. INJETÁVEL",
        "BENZILPENICILINA PROCAINA + BENZILPENICILINA POTASSICA 400.000 UI - PÓ P/ SUSP. INJETÁVEL",
        "BETAMETASONA (DIPROPIONATO 5MG + FOSFATO DISSÓDICO 2MG) SOL INJ 1ML",
        "BIPERIDENO 2 MG",
        "BUPROPIONA 150MG",
        "CALCIO + COLECALCIFEROL (VITAMINA D) 500MG+400UI (FARM. DISTRITAIS)",
        "CAPTOPRIL 25MG",
        "CARBAMAZEPINA 2% - SUSP. ORAL 100 ML",
        "CARBAMAZEPINA 200 MG",
        "CARBONATO DE CALCIO 1250MG (EQUIVALENTE 500MG CALCIO ELEMENTAR)",
        "CARBONATO DE LITIO DE 300MG",
        "CARVEDILOL 12,5MG (FARM. DISTRITAIS)",
        "CARVEDILOL 25MG (FARM. DISTRITAIS)",
        "CARVEDILOL 3,125MG (FARM. DISTRITAIS)",
        "CARVEDILOL 6,25MG (FARM. DISTRITAIS)",
        "CEFALEXINA 250MG/5ML -SUSP. ORAL 60 ML",
        "CEFALEXINA 500 MG",
        "CEFTRIAXONA 1GR - PÓ P/SOL. INJETÁVEL IM (INTRAMUSCULAR)",
        "CEFTRIAXONA 500MG- PÓ P/SOL. INJETÁVEL IM (INTRAMUSCULAR)",
        "CIMETIDINA, 150MG/ML - AMPOLA 2ML",
        "CINARIZINA 75 MG",
        "CIPROFLOXACINO 500MG",
        "CLARITROMICINA 500MG",
        "CLONAZEPAM 2,5MG/ML - SOL. ORAL 20ML (1 GOTA = 0,1 MG)",
        "CLONAZEPAM 2MG",
        "CLOPIDOGREL 75MG (FARM. DISTRITAIS)",
        "CLORPROMAZINA 100 MG",
        "CLORPROMAZINA 25 MG",
        "CLORPROMAZINA 4% - SOL. ORAL GOTAS 20 ML",
        "COLAGENASE 0,6 A 1,2U/G- 30G POMADA",
        "DEXAMETASONA 4MG (FARM. DISTRITAIS)",
        "DEXAMETASONA, ACETATO DE 1MG/G (0,1%) - CREME 10 G",
        "DEXAMETASONA, FOSFATO DISSODICO 4MG/ML INJ. 2,5ML",
        "DIAZEPAM 10MG",
        "DIAZEPAM 5 MG",
        "DICLOFENACO DE SÓDIO 50 MG",
        "DICLOFENACO SODICO 25MG/ML INJ. 3ML",
        "DIGOXINA 0,25MG",
        "DIPIRONA 500 MG",
        "DIPIRONA 500MG/ML - SOL. ORAL GOTAS 10 ML",
        "DIPIRONA SÓDICA 500MG/ML AMPOLA DE 2ML",
        "DIPIRONA SÓDICA+BROMETO DE N BUTIL ESCOPOLAMINA SOL INJ 5 ML",
        "DOLUTEGRAVIR 50 MG",
        "DOXAZOSINA 2MG (FARM. DISTRITAIS)",
        "ENALAPRIL 10MG",
        "ENALAPRIL 20MG",
        "ENALAPRIL 5MG",
        "EPINEFRINA 1MG/ML (ADRENALINA)",
        "ESPIRONOLACTONA 25MG",
        "FENITOÍNA 100 MG",
        "FENOBARBITAL 100 MG",
        "FENOBARBITAL 40 MG/ML - SOL. ORAL GOTAS 20 ML",
        "FINASTERIDA 5MG (FARM. DISTRITAIS)",
        "FITOMENADIONA 10MG/ML INJ 1ML (VIT. K)",
        "FLUCONAZOL 150MG",
        "FLUOXETINA 20MG",
        "FUROSEMIDA 40MG",
        "GLIBENCLAMIDA 5MG",
        "GLICLAZIDA 30MG LIBERAÇÃO PROLONGADA",
        "GOMA DE NICOTINA 2MG",
        "HALOPERIDOL 0,2% - SOL. ORAL GOTAS 20ML",
        "HALOPERIDOL 1 MG",
        "HALOPERIDOL 5 MG",
        "HALOPERIDOL, DECANOATO DE 70,52MG (50MG/ML) - AMPOLA 1ML (IM)",
        "HEPARINA 5000 UI SUBCUTÂNEA SOL INJ. 0,25 ML",
        "HIDROCLOROTIAZIDA 25MG",
        "HIDROXIDO DE ALUMÍNIO+MAGNÉSIO 60+40/ML - SUSP. ORAL 100ML",
        "IBUPROFENO 100MG/ML FR 20ML",
        "IBUPROFENO 600MG",
        "IMIPRAMINA 25 MG",
        "IPRATRÓPIO, BROMETO DE 0,25 MG/ML - 20 ML",
        "ISOSSORBIDA 20MG, MONONITRATO",
        "ISOSSORBIDA 40MG, MONONITRATO",
        "ISOSSORBIDA, DINITRATO DE 5MG - SUBLINGUAL",
        "IVERMECTINA 6MG COMPRIMIDO (FARM. DISTRITAIS)",
        "LEVODOPA+BENSERAZIDA 100+25MG BD (BIRRANHURADO) (FARM. DISTRITAIS)",
        "LEVODOPA+BENSERAZIDA 100+25MG HBS (FARM. DISTRITAIS)",
        "LEVODOPA+BENSERAZIDA 200+50 MG (FARM. DISTRITAIS)",
        "LEVOMEPROMAZINA 100 MG",
        "LEVOMEPROMAZINA 25 MG",
        "LEVONORGESTREL+ETINILESTRADIOL 0,15+0,03MG (CICLO 21) C/ 21 CP",
        "LEVOTIROXINA 100MCG (FARM. DISTRITAIS)",
        "LEVOTIROXINA 25MCG (FARM. DISTRITAIS)",
        "LEVOTIROXINA 50MCG (FARM. DISTRITAIS)",
        "LIDOCAÍNA 2% (SEM VASO), CLORIDRATO FR 20ML",
        "LIDOCAÍNA 2% - GEL 30G",
        "LORATADINA 10MG",
        "LORATADINA 1MG/ML",
        "LOSARTANA POTÁSSICA 50MG",
        "MEDROXIPROGESTERONA 150MG/ML AMPOLA 1ML (IM)",
        "METFORMINA 500MG",
        "METFORMINA 850MG",
        "METILDOPA 250MG",
        "METILFENIDATO 10MG",
        "METOCLOPRAMIDA 10 MG",
        "METOCLOPRAMIDA, CLORIDRATO DE 4MG/ML - SOL. ORAL GOTAS 10ML",
        "METOCLOPRAMIDA, CLORIDRATO DE 5MG/ML - AMPOLA 2ML",
        "METOPROLOL, SUCCINATO DE 50MG",
        "METRONIDAZOL 100MG/G - GEL INTRAVAGINAL 50G",
        "METRONIDAZOL 250 MG",
        "MICONAZOL 20MG/G - CREME DERMATOLÓGICO 30G",
        "MICONAZOL 20MG/G - CREME VAGINAL 80G",
        "MIKANIA GLOMERATA SPRENG (XAROPE DE GUACO)",
        "MORFINA 30 MG CP",
        "MORFINA, SULFATO DE 10 MG/ML - AMPOLA 1ML (IM/IV)",
        "NEOMICINA+BACITRACINA 5MG+250UI - POMADA 10G A 15G",
        "NICOTINA, 14MG ADESIVO TRASNDÉRMICO",
        "NICOTINA, 21MG ADESIVO TRASNDÉRMICO",
        "NICOTINA, 7MG ADESIVO TRASNDÉRMICO",
        "NIFEDIPINO 10 MG",
        "NIFEDIPINO 20MG (RETARD)",
        "NISTATINA 100.000UI 50ML SOL. ORAL",
        "NITROFURANTOINA 100MG",
        "NORETISTERONA 0,35MG C/ 35CP",
        "NORETISTERONA+ESTRADIOL 50+5MG/ML - AMPOLA 1ML (IM)",
        "OMEPRAZOL 20 MG",
        "ONDANSETRONA 4MG CP",
        "OSELTAMIVIR 30MG",
        "OSELTAMIVIR 45MG",
        "OSELTAMIVIR 75MG",
        "PARACETAMOL 200MG/ML SOLUÇÃO ORAL FRASCO DE 15ML",
        "PARACETAMOL 500 MG",
        "PERMETRINA 1%",
        "PERMETRINA 5%",
        "PREDNISOLONA 3MG/ML FRASCO DE 60ML",
        "PREDNISONA 20 MG",
        "PREDNISONA 5 MG",
        "PROMETAZINA 25 MG",
        "PROPRANOLOL 40MG",
        "RETINOL, ACETATO DE+CLORANFENICOL+METIONINA - POMADA OFTÁLMOLOGICA",
        "RISPERIDONA 1MG",
        "RISPERIDONA 2MG",
        "SALBUTAMOL 100MCG/DOSE - AEROSSOL",
        "SERINGA DESCARTÁVEL 10 ML S/AGULHA",
        "SERINGA DESCARTÁVEL 20 ML S/AGULHA",
        "SERINGA DESCARTÁVEL 5 ML S/AGULHA",
        "SERTRALINA 50MG",
        "SIMETICONA 75MG/ML FR",
        "SINVASTATINA 20 MG",
        "SINVASTATINA 40MG",
        "SULFADIAZINA DE PRATA 10MG/G (1%) - BIS 50GR",
        "SULFADIAZINA DE PRATA 10MG/G - POTE 400GR",
        "SULFAMETOXAZOL+TRIMETOPRIMA 200+40MG/5ML - SOL ORAL 100ML",
        "SULFAMETOXAZOL+TRIMETOPRIMA 400+80MG",
        "SULFATO FERROSO 125MG/ML - SOL. ORAL GOTAS 30 ML",
        "SULFATO FERROSO 40 MG",
        "TENOFOVIR 300 MG + LAMIVUDINA 300 MG",
        "TIMOLOL, MALEATO DE 0,5% SOL. OFTALMICA 5ML (FARM. DISTRITAIS)",
        "TRAMADOL, CLORIDRATO DE 50MG",
        "TRAMADOL, CLORIDRATO DE 50MG/ML - AMPOLA 1ML (IM/IV)",
        "VALPROATO DE SÓDIO 250MG/5ML - XAROPE 100 ML",
        "VARFARINA 5MG (FARM. DISTRITAIS)",
        "VERAPAMIL 80 MG",
        "VITAMINA C 100MG/ML SOL INJ. 5 ML",
        "VITAMINAS DO COMPLEXO B (B3+B5+B6+B2+B1+B12)",
        "ÁCIDO ACETILSALICÍLICO 100 MG",
        "ÁCIDO FÓLICO 5 MG",
        "ÁCIDO VALPRÓICO 250 MG",
        "ÁCIDO VALPRÓICO 500 MG",
        "ÓLEO DE GIRASSOL- 100 ML AGE",
        "ÓLEO MINERAL - SOL. ORAL 100ML",
        "ÓXIDO DE ZINCO 25% - PASTA D'ÁGUA"
    ];

    /*
     * Marcadores administrativos e de embalagem que não fazem parte da
     * identidade clínica do produto.
     */
    const RUIDO_NOME_MEDICAMENTO =
        /\((?:FARM\.?\s*DISTRITAIS|BIRRANHURADO)\)/g;

    function normalizarNomeMedicamentoCatalogo(valor) {
        return String(valor || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toUpperCase()
            .replace(RUIDO_NOME_MEDICAMENTO, " ")
            /* "500 MG" e "500MG" são a mesma dose. */
            .replace(/(\d)\s+(MG|MCG|G|ML|UI|MUI|MEQ|L)\b/g, "$1$2")
            .replace(/\s*\/\s*/g, "/")
            .replace(/\s*\+\s*/g, "+")
            .replace(/[^A-Z0-9+/.,%-]+/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    /*
     * Separa "SINVASTATINA 20MG" em princípio ("SINVASTATINA") e primeira
     * dose ("20MG"). A dose é o que impede casar 20MG com 40MG.
     */
    function separarPrincipioEDose(nomeNormalizado) {
        const dose = nomeNormalizado.match(
            /\d+(?:[.,]\d+)?\s*(?:MG|MCG|G|ML|UI|MUI|MEQ|%)/
        );
        const posicao = nomeNormalizado.search(/\d/);

        return {
            principio: (
                posicao >= 0
                    ? nomeNormalizado.slice(0, posicao)
                    : nomeNormalizado
            ).replace(/[\s,+-]+$/, "").trim(),
            dose: dose ? dose[0].replace(/\s+/g, "") : ""
        };
    }

    function distanciaDeEdicao(a, b, limite) {
        if (Math.abs(a.length - b.length) > limite) {
            return limite + 1;
        }

        let anterior = Array.from({ length: b.length + 1 }, (_, i) => i);

        for (let i = 1; i <= a.length; i += 1) {
            const atual = [i];
            let menor = i;

            for (let j = 1; j <= b.length; j += 1) {
                const custo = a[i - 1] === b[j - 1] ? 0 : 1;
                atual[j] = Math.min(
                    anterior[j] + 1,
                    atual[j - 1] + 1,
                    anterior[j - 1] + custo
                );
                menor = Math.min(menor, atual[j]);
            }

            /* Nenhuma célula da linha ficou dentro do limite: pode desistir. */
            if (menor > limite) {
                return limite + 1;
            }

            anterior = atual;
        }

        return anterior[b.length];
    }

    function limiteDeErroDeGrafia(texto) {
        if (texto.length < 5) {
            return 0;
        }

        return texto.length < 8 ? 1 : 2;
    }

    let indiceCatalogoCache = null;

    function obterIndiceCatalogo() {
        if (indiceCatalogoCache) {
            return indiceCatalogoCache;
        }

        indiceCatalogoCache = CATALOGO_MEDICAMENTOS_FORNECIDOS.map(nome => {
            const normalizado = normalizarNomeMedicamentoCatalogo(nome);

            return {
                nome,
                normalizado,
                ...separarPrincipioEDose(normalizado)
            };
        });

        return indiceCatalogoCache;
    }

    /*
     * Devolve a entrada do catálogo correspondente, ou null.
     *
     * A dose SEMPRE precisa bater — nunca casa 20MG com 40MG. Erro de grafia
     * é tolerado no princípio ativo, mas só quando sobra um único candidato:
     * havendo empate, prefere-se não casar a casar errado. Nome comercial
     * (ex.: "Miosan") não casa, porque não se parece com o princípio ativo.
     */
    function localizarMedicamentoNoCatalogo(nome) {
        const normalizado = normalizarNomeMedicamentoCatalogo(nome);

        if (!normalizado || normalizado.length < 3) {
            return null;
        }

        const indice = obterIndiceCatalogo();
        const exato = indice.find(item => item.normalizado === normalizado);

        if (exato) {
            return { ...exato, confianca: "exata" };
        }

        const alvo = separarPrincipioEDose(normalizado);

        if (!alvo.principio) {
            return null;
        }

        if (alvo.dose) {
            const mesmaDose = indice.filter(item => item.dose === alvo.dose);
            const iguais = mesmaDose.filter(
                item => item.principio === alvo.principio
            );

            if (iguais.length === 1) {
                return { ...iguais[0], confianca: "dose_exata" };
            }

            const limite = limiteDeErroDeGrafia(alvo.principio);

            if (limite > 0) {
                const proximos = mesmaDose.filter(
                    item =>
                        distanciaDeEdicao(
                            item.principio,
                            alvo.principio,
                            limite
                        ) <= limite
                );

                if (proximos.length === 1) {
                    return { ...proximos[0], confianca: "grafia" };
                }
            }

            return null;
        }

        /*
         * Receita sem dose: só aceita quando o princípio existe uma única
         * vez no catálogo. "SINVASTATINA" sozinha empata entre 20 e 40 MG,
         * então fica sem casar de propósito.
         */
        const porPrincipio = indice.filter(
            item => item.principio === alvo.principio
        );

        return porPrincipio.length === 1
            ? { ...porPrincipio[0], confianca: "sem_dose" }
            : null;
    }

    function contarItensFornecidos(medicamentos) {
        const encontrados = [];

        for (const medicamento of medicamentos || []) {
            const item = localizarMedicamentoNoCatalogo(medicamento.nome);

            if (item) {
                encontrados.push(item.nome);
            }
        }

        return [...new Set(encontrados)];
    }

    instalarEstilos();
    instalarEventos();

    function instalarEventos() {
        window.addEventListener(EVENTO_EDITAR_RECEITA, evento => {
            if (evento.detail) {
                abrirEditor(evento.detail);
            }
        });

        window.addEventListener("storage", evento => {
            if (
                evento.key !== CHAVE_RECEITA_EDICAO ||
                !evento.newValue
            ) {
                return;
            }

            try {
                abrirEditor(JSON.parse(evento.newValue));
            } catch (erro) {
                console.error(
                    "[CELK Preenchimento] Receita publicada inválida:",
                    erro
                );
            }
        });

        /*
         * Recupera uma publicação que tenha ocorrido antes deste script
         * terminar de iniciar.
         */
        const pendente =
            window.__CELK_RECEITA_PARA_EDICAO__ ||
            lerJSONLocalStorage(CHAVE_RECEITA_EDICAO);

        if (pendente?.receita) {
            /*
             * Não abre automaticamente após Ctrl+F5. Só recupera dados
             * publicados nos últimos 20 segundos.
             */
            if (
                Date.now() - Number(pendente.publicadoEm || 0) <=
                20000
            ) {
                abrirEditor(pendente);
            }
        }
    }

    function abrirEditor(payloadOriginal) {
        document.getElementById(ID_MODAL)?.remove();

        const payload = clonar(payloadOriginal);

        if (payload.receita) {
            payload.receita.profissional =
                limparRegistroProfissional(
                    payload.receita.profissional
                );
        }

        const pacienteAtual = obterPacienteAtual();
        const comparacao = compararPacientes(
            pacienteAtual,
            payload.pacienteReferencia || {}
        );
        const receita = payload.receita || {};
        const medicamentosDaReceita = Array.isArray(receita.medicamentos)
            ? receita.medicamentos.filter(
                  item => normalizar(item.situacao) !== "CANCELADO"
              )
            : [];

        /*
         * Medicamentos que não existem no catálogo de fornecidos ficam fora
         * da revisão: tentar dispensá-los só produzia "Falha no
         * preenchimento" (caso do "BUSCOPAM COMPOSTO", nome comercial que o
         * cadastro do CELK não conhece).
         *
         * Eles NÃO somem em silêncio — a lista dos excluídos aparece acima
         * dos medicamentos. O catálogo cobre apenas o que teve movimento no
         * período do relatório, então o operador precisa poder conferir.
         */
        const medicamentos = [];
        const medicamentosForaDoCatalogo = [];

        for (const item of medicamentosDaReceita) {
            (localizarMedicamentoNoCatalogo(item.nome)
                ? medicamentos
                : medicamentosForaDoCatalogo
            ).push(item);
        }

        const fundo = document.createElement("div");
        fundo.id = ID_MODAL;
        fundo.className = "tm-celk-editor-fundo";

        fundo.innerHTML = `
            <div
                class="tm-celk-editor-caixa"
                role="dialog"
                aria-modal="true"
                aria-labelledby="tm-celk-titulo-editor"
            >
                <div class="tm-celk-cabecalho">
                    <div class="tm-celk-cabecalho-texto">
                        <h2 id="tm-celk-titulo-editor">
                            Revisar dados da dispensação
                        </h2>
                    </div>

                    <div
                        class="tm-celk-paciente ${
                            comparacao.compativel
                                ? "tm-celk-paciente-ok"
                                : "tm-celk-paciente-erro"
                        }"
                        title="${escapeAtributo(comparacao.mensagem)}"
                    >
                        <span class="tm-celk-paciente-rotulo">Paciente</span>
                        <span class="tm-celk-paciente-valor">${escapeHtml(
                            comparacao.mensagem
                        )}</span>
                    </div>

                    <button
                        type="button"
                        class="tm-celk-fechar"
                        data-acao="cancelar"
                        aria-label="Fechar"
                        title="Fechar (Esc)"
                    >×</button>
                </div>

                <div class="tm-celk-corpo">
                    <section class="tm-celk-secao">
                        <div class="tm-celk-secao-barra">
                            <h3 class="tm-celk-secao-titulo">
                                Dados da receita
                            </h3>
                        </div>

                        <div class="tm-celk-editor-grade">
                            <label class="tm-celk-campo-profissional">
                                <span>Profissional</span>
                                <input
                                    type="text"
                                    data-campo="profissional"
                                    value="${escapeAtributo(receita.profissional || "")}"
                                >
                            </label>

                            <label class="tm-celk-campo-unidade">
                                <span>Unidade</span>
                                <input
                                    type="text"
                                    data-campo="unidade"
                                    value="${escapeAtributo(receita.unidade || "")}"
                                >
                            </label>

                            <label class="tm-celk-campo-tipo">
                                <span>Tipo</span>
                                <select data-campo="tipoReceita">
                                    ${montarOpcoesTipoReceita(
                                        receita.tipoReceita || ""
                                    )}
                                </select>
                            </label>

                            <label class="tm-celk-campo-data">
                                <span>Data</span>
                                <input
                                    type="text"
                                    data-campo="data"
                                    placeholder="dd/mm/aaaa"
                                    value="${escapeAtributo(extrairData(receita.dataHora || ""))}"
                                >
                            </label>

                            ${
                                receita.codigoValidador
                                    ? `
                                        <label class="tm-celk-campo-validador">
                                            <span>Código validador</span>
                                            <input
                                                type="text"
                                                inputmode="numeric"
                                                data-campo="codigoValidador"
                                                value="${escapeAtributo(receita.codigoValidador)}"
                                            >
                                        </label>
                                    `
                                    : ""
                            }
                        </div>
                    </section>

                    <section class="tm-celk-secao">
                        <div class="tm-celk-secao-barra">
                            <h3 class="tm-celk-secao-titulo">
                                Medicamentos
                                <span
                                    class="tm-celk-contador"
                                    data-contador
                                >${medicamentos.length}</span>
                            </h3>

                            <button
                                type="button"
                                class="tm-celk-adicionar-medicamento"
                                data-acao="adicionar-medicamento"
                            >
                                + Adicionar medicamento
                            </button>
                        </div>

                        ${
                            medicamentosForaDoCatalogo.length
                                ? `<p class="tm-celk-fora-do-catalogo">
                                       <strong>${medicamentosForaDoCatalogo.length}</strong>
                                       não consta da lista de fornecidos e ficou de fora:
                                       ${escapeHtml(
                                           medicamentosForaDoCatalogo
                                               .map(item => item.nome)
                                               .join(" · ")
                                       )}
                                   </p>`
                                : ""
                        }

                        <div class="tm-celk-medicamentos-editor" data-lista-medicamentos>
                            ${medicamentos
                                .map((item, indice) =>
                                    montarLinhaMedicamento(item, indice)
                                )
                                .join("")}
                        </div>

                        <p class="tm-celk-lista-vazia" data-lista-vazia hidden>
                            Nenhum medicamento na lista.
                            Use “+ Adicionar medicamento” para incluir um item.
                        </p>
                    </section>
                </div>

                <div class="tm-celk-rodape">
                    <div
                        class="tm-celk-status-editor"
                        data-status
                        role="status"
                        aria-live="polite"
                    ></div>

                    <div class="tm-celk-editor-acoes">
                        <button
                            type="button"
                            data-acao="cancelar"
                            class="tm-celk-cancelar"
                        >
                            Cancelar
                        </button>
                        <button
                            type="button"
                            data-acao="dispensar"
                            class="tm-celk-dispensar"
                            title="Dispensar (Ctrl+Enter)"
                            ${comparacao.compativel ? "" : "disabled"}
                        >
                            Dispensar
                        </button>
                    </div>
                </div>
            </div>
        `;

        fundo.addEventListener("click", async evento => {
            const acao = evento.target.closest("[data-acao]")?.dataset
                .acao;

            if (!acao) {
                if (evento.target === fundo) {
                    fecharEditor(fundo);
                }
                return;
            }

            if (acao === "cancelar") {
                fecharEditor(fundo);
                return;
            }

            if (acao === "adicionar-medicamento") {
                adicionarLinhaMedicamento(fundo);
                return;
            }

            if (acao === "liberar-antecipado") {
                const linha = evento.target.closest(
                    ".tm-celk-medicamento-linha"
                );
                const aviso = evento.target.closest(
                    ".tm-celk-medicamento-bloqueado"
                );

                if (linha) {
                    const prevista =
                        linha.dataset.proximaDispensacao || "";

                    linha.dataset.proximaOriginal = prevista;
                    linha.dataset.proximaDispensacao = "";
                    linha.dataset.liberarAntecipado = "1";
                    linha.classList.remove("tm-celk-linha-bloqueada");

                    if (aviso) {
                        aviso.outerHTML =
                            montarNotaLiberacaoAntecipada(prevista);
                    }
                }
                return;
            }

            if (acao === "passo") {
                const botaoPasso = evento.target.closest(
                    "[data-acao='passo']"
                );

                aplicarPassoNumerico(
                    botaoPasso
                        .closest(".tm-celk-numero-campo")
                        ?.querySelector("input"),
                    Number(botaoPasso.dataset.passo || 1)
                );
                return;
            }

            if (acao === "remover-medicamento") {
                evento.target
                    .closest(".tm-celk-medicamento-linha")
                    ?.remove();
                renumerarMedicamentos(fundo);
                return;
            }

            if (acao === "dispensar") {
                const botao = evento.target.closest("button");
                botao.disabled = true;

                let receitaEditada;

                try {
                    receitaEditada = coletarDadosEditor(
                        fundo,
                        payload
                    );

                    validarPacienteAntesDePreencher(
                        payload.pacienteReferencia || {}
                    );
                    validarReceitaEditada(receitaEditada);

                    publicarReceitaEditada(
                        payload,
                        receitaEditada
                    );
                } catch (erro) {
                    mostrarStatusEditor(
                        fundo,
                        erro.message || String(erro),
                        true
                    );
                    botao.disabled = false;
                    return;
                }

                /*
                 * Fecha antes de iniciar para permitir acompanhar a página
                 * e os modais nativos do CELK durante o preenchimento.
                 */
                fecharEditor(fundo);
                mostrarAvisoPagina(
                    "Iniciando o preenchimento da dispensação...",
                    false
                );

                try {
                    const resumo =
                        await preencherDispensacao(
                            receitaEditada,
                            null
                        );

                    const partes = [
                        `${resumo.adicionados.length} item(ns) adicionado(s)`
                    ];

                    if (
                        resumo.ignoradosSemEstoque.length
                    ) {
                        partes.push(
                            `${resumo.ignoradosSemEstoque.length} sem estoque`
                        );
                    }

                    if (
                        resumo.ignoradosJaDispensados.length
                    ) {
                        partes.push(
                            `${resumo.ignoradosJaDispensados.length} já dispensado(s)`
                        );
                    }

                    /*
                     * As falhas viram aviso vermelho e nomeiam os itens: o
                     * preenchimento continua nos demais, mas quem opera
                     * precisa saber exatamente o que ficou de fora.
                     */
                    if (resumo.falhas.length) {
                        mostrarAvisoPagina(
                            `${partes.join(", ")}, ` +
                            `${resumo.falhas.length} com falha: ` +
                            `${resumo.falhas
                                .map(falha => falha.nome)
                                .join(" · ")}. ` +
                            "Adicione esses itens manualmente e confira o " +
                            "restante antes de salvar.",
                            true
                        );
                    } else {
                        mostrarAvisoPagina(
                            `${partes.join(", ")}. Confira os itens e lotes antes de salvar.`,
                            false
                        );
                    }
                } catch (erro) {
                    mostrarAvisoPagina(
                        `Falha no preenchimento: ${
                            erro.message || String(erro)
                        }`,
                        true
                    );
                    console.error(
                        "[CELK Preenchimento]",
                        erro
                    );
                }
            }
        });

        focoAnteriorEditor =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;

        document.body.appendChild(fundo);
        instalarCamposNumericos(fundo);
        instalarBuscaMedicamentos(fundo);
        instalarAtalhosEditor(fundo);
        atualizarResumoMedicamentos(fundo);

        fundo
            .querySelector(
                comparacao.compativel
                    ? "[data-campo='profissional']"
                    : ".tm-celk-fechar"
            )
            ?.focus();
    }

    /*
     * Fecha a janela e devolve o foco ao elemento que a abriu, para que o
     * operador continue navegando pelo teclado sem voltar ao topo da página.
     */
    function fecharEditor(fundo) {
        fundo.remove();

        if (focoAnteriorEditor?.isConnected) {
            try {
                focoAnteriorEditor.focus();
            } catch (erro) {
                /* Elemento substituído pelo Wicket; sem ação. */
            }
        }

        focoAnteriorEditor = null;
    }

    function instalarAtalhosEditor(fundo) {
        fundo.tabIndex = -1;

        fundo.addEventListener("keydown", evento => {
            if (evento.key === "Escape") {
                evento.preventDefault();
                fecharEditor(fundo);
                return;
            }

            if (
                evento.key === "Enter" &&
                (evento.ctrlKey || evento.metaKey)
            ) {
                evento.preventDefault();
                fundo
                    .querySelector("[data-acao='dispensar']:not([disabled])")
                    ?.click();
            }
        });
    }

    /*
     * Mantém o contador do cabeçalho da seção e o aviso de lista vazia
     * coerentes com a quantidade de linhas exibidas.
     */
    function atualizarResumoMedicamentos(fundo) {
        const total = fundo.querySelectorAll(
            ".tm-celk-medicamento-linha"
        ).length;

        const contador = fundo.querySelector("[data-contador]");

        if (contador) {
            contador.textContent = String(total);
        }

        const vazio = fundo.querySelector("[data-lista-vazia]");

        if (vazio) {
            vazio.hidden = total > 0;
        }
    }

    /*
     * Busca ao digitar no nome do medicamento (3 letras ou mais). Consulta
     * a mesma fonte do campo de produto do CELK, que traz o nome do
     * cadastro e o estoque. Sem ela, filtra a lista de fornecidos.
     */
    function instalarBuscaMedicamentos(fundo) {
        const caixa = document.createElement("div");
        caixa.className = "tm-celk-busca-med";
        caixa.setAttribute("role", "listbox");
        caixa.hidden = true;
        fundo.appendChild(caixa);

        let campoAtual = null;
        let temporizador = null;
        let sequencia = 0;
        let itens = [];
        let ativo = -1;

        const fechar = () => {
            clearTimeout(temporizador);
            sequencia += 1;
            caixa.hidden = true;
            caixa.innerHTML = "";
            itens = [];
            ativo = -1;
        };

        const posicionar = () => {
            if (!campoAtual) {
                return;
            }

            const r = campoAtual.getBoundingClientRect();
            caixa.style.left = `${Math.round(r.left)}px`;
            caixa.style.top = `${Math.round(r.bottom + 2)}px`;
            caixa.style.width = `${Math.round(Math.max(r.width, 340))}px`;
        };

        const marcar = () => {
            caixa.querySelectorAll("[data-i]").forEach(elemento => {
                elemento.classList.toggle(
                    "tm-celk-busca-ativo",
                    Number(elemento.dataset.i) === ativo
                );
            });
            caixa
                .querySelector(".tm-celk-busca-ativo")
                ?.scrollIntoView({ block: "nearest" });
        };

        const escolher = indice => {
            const item = itens[indice];

            if (!item || !campoAtual) {
                return;
            }

            const campo = campoAtual;
            campo.value = item.nome;
            campo.dispatchEvent(new Event("change", { bubbles: true }));
            fechar();
            campo.focus();
        };

        const mostrar = html => {
            caixa.innerHTML = html;
            posicionar();
            caixa.hidden = false;
        };

        const renderizar = (resultado, termo) => {
            itens = resultado.itens;
            ativo = itens.length ? 0 : -1;

            if (!itens.length) {
                mostrar(
                    `<div class="tm-celk-busca-vazia">Nada encontrado para “${escapeHtml(termo)}”.</div>`
                );
                return;
            }

            mostrar(
                itens
                    .map((item, indice) => {
                        const zerado = ehValorCelkZero(item.estoque);
                        const estoque =
                            item.estoque === ""
                                ? ""
                                : zerado
                                    ? "sem estoque"
                                    : `estoque ${escapeHtml(item.estoque)}`;

                        return `
                            <div
                                class="tm-celk-busca-item${zerado ? " tm-celk-busca-sem" : ""}"
                                data-i="${indice}"
                                role="option"
                            >
                                <span class="tm-celk-busca-nome">${escapeHtml(item.nome)}</span>
                                <span class="tm-celk-busca-estoque">${
                                    [escapeHtml(item.unidade || ""), estoque]
                                        .filter(Boolean)
                                        .join(" · ")
                                }</span>
                            </div>
                        `;
                    })
                    .join("") +
                (
                    resultado.origem === "catalogo"
                        ? '<div class="tm-celk-busca-rodape">Lista de fornecidos (sem consulta ao estoque do CELK)</div>'
                        : ""
                )
            );
            marcar();
        };

        fundo.addEventListener("input", evento => {
            const campo = evento.target.closest?.("[data-med='nome']");

            if (!campo) {
                return;
            }

            campoAtual = campo;
            const termo = normalizarEspacos(campo.value);

            if (termo.length < 3) {
                fechar();
                return;
            }

            /* a lista nativa (datalist) competiria com a busca */
            campo.removeAttribute("list");
            clearTimeout(temporizador);

            temporizador = setTimeout(async () => {
                const minha = ++sequencia;

                if (caixa.hidden) {
                    mostrar('<div class="tm-celk-busca-vazia">Buscando…</div>');
                }

                const resultado = await buscarProdutosParaEditor(termo);

                if (
                    minha !== sequencia ||
                    campoAtual !== campo ||
                    document.activeElement !== campo
                ) {
                    return;
                }

                renderizar(resultado, termo);
            }, 300);
        });

        /*
         * Fase de captura: as teclas da busca não podem chegar ao atalho
         * do editor (Esc fecha a janela, Enter dispara ações).
         */
        fundo.addEventListener(
            "keydown",
            evento => {
                if (caixa.hidden || evento.target !== campoAtual) {
                    return;
                }

                if (evento.key === "ArrowDown" || evento.key === "ArrowUp") {
                    if (!itens.length) {
                        return;
                    }

                    evento.preventDefault();
                    evento.stopPropagation();
                    const passo = evento.key === "ArrowDown" ? 1 : -1;
                    ativo = (ativo + passo + itens.length) % itens.length;
                    marcar();
                    return;
                }

                if (
                    evento.key === "Enter" &&
                    !evento.ctrlKey &&
                    !evento.metaKey
                ) {
                    if (ativo >= 0) {
                        evento.preventDefault();
                        evento.stopPropagation();
                        escolher(ativo);
                    }
                    return;
                }

                if (evento.key === "Escape") {
                    evento.preventDefault();
                    evento.stopPropagation();
                    fechar();
                    return;
                }

                if (evento.key === "Tab") {
                    fechar();
                }
            },
            true
        );

        caixa.addEventListener("mousedown", evento => {
            /* mantém o foco no campo */
            evento.preventDefault();

            const opcao = evento.target.closest("[data-i]");

            if (opcao) {
                escolher(Number(opcao.dataset.i));
            }
        });

        fundo.addEventListener("focusout", evento => {
            if (evento.target === campoAtual) {
                setTimeout(() => {
                    if (document.activeElement !== campoAtual) {
                        fechar();
                    }
                }, 120);
            }
        });

        fundo.addEventListener(
            "scroll",
            () => {
                if (!caixa.hidden) {
                    posicionar();
                }
            },
            true
        );
    }

    async function buscarProdutosParaEditor(termo) {
        const fonte = obterFonteTokenInput(SELETOR_PRODUTO_WRAPPER);

        if (fonte) {
            try {
                const resultados = await consultarFonteTokenInput(
                    fonte.$,
                    fonte.original,
                    fonte.settings,
                    fonte.url,
                    termo
                );
                const propriedade =
                    fonte.settings.propertyToSearch || "name";

                const itens = resultados
                    .filter(item => item && item[propriedade])
                    .map(item => ({
                        nome: normalizarEspacos(String(item[propriedade])),
                        unidade: normalizarEspacos(item.unidade || ""),
                        estoque: String(
                            item.estoqueDisponivel ??
                            item.estoqueUnidade ??
                            ""
                        )
                    }))
                    .filter(item => !produtoEstaInativo(item.nome));

                /* com estoque primeiro, mantendo a ordem do CELK */
                itens.sort(
                    (a, b) =>
                        Number(ehValorCelkZero(a.estoque)) -
                        Number(ehValorCelkZero(b.estoque))
                );

                return {
                    origem: "celk",
                    itens: itens.slice(0, 40)
                };
            } catch (erro) {
                console.warn(
                    "[CELK Preenchimento] Busca de produtos falhou; " +
                    "usando a lista de fornecidos:",
                    erro?.message || erro
                );
            }
        }

        const procurado = normalizarAutocomplete(termo);
        const posicao = nome => {
            if (normalizarAutocomplete(nome).startsWith(procurado)) {
                return 0;
            }

            return normalizarEspacos(nome)
                .split(/[\s/+-]+/)
                .some(palavra =>
                    normalizarAutocomplete(palavra).startsWith(procurado)
                )
                ? 1
                : 2;
        };

        return {
            origem: "catalogo",
            itens: CATALOGO_MEDICAMENTOS_FORNECIDOS
                .filter(nome =>
                    normalizarAutocomplete(nome).includes(procurado)
                )
                .map(nome => ({ nome, ordem: posicao(nome) }))
                .sort((a, b) => a.ordem - b.ordem)
                .map(item => item.nome)
                .slice(0, 40)
                .map(nome => ({
                    nome,
                    unidade: "",
                    estoque: ""
                }))
        };
    }

    const SELETOR_CAMPOS_NUMERICOS =
        "[data-med='frequencia'], [data-med='quantidade']";

    function instalarCamposNumericos(fundo) {
        fundo.addEventListener("input", evento => {
            const campo = evento.target.closest(
                SELETOR_CAMPOS_NUMERICOS
            );

            if (!campo) {
                return;
            }

            const somenteNumeros = String(campo.value || "")
                .replace(/\D+/g, "");

            if (campo.value !== somenteNumeros) {
                campo.value = somenteNumeros;
            }
        });

        fundo.addEventListener("keydown", evento => {
            if (
                evento.key !== "ArrowUp" &&
                evento.key !== "ArrowDown"
            ) {
                return;
            }

            const campo = evento.target.closest?.(
                SELETOR_CAMPOS_NUMERICOS
            );

            if (!campo) {
                return;
            }

            evento.preventDefault();
            aplicarPassoNumerico(
                campo,
                evento.key === "ArrowUp" ? 1 : -1
            );
        });
    }

    /*
     * Soma um passo ao campo respeitando o mínimo do próprio campo e o
     * limite do maxlength. O zero à esquerda usado pela frequência
     * ("01", "04") é preservado.
     */
    function aplicarPassoNumerico(campo, passo) {
        if (!campo) {
            return;
        }

        const atual = String(campo.value || "");
        const minimo = Number(campo.dataset.min || 0);
        const casas =
            Number(campo.maxLength) > 0
                ? Number(campo.maxLength)
                : 6;
        const maximo = Number("9".repeat(casas));

        const numero = Number(atual.replace(/\D+/g, "")) || 0;
        const proximo = Math.min(
            maximo,
            Math.max(minimo, numero + passo)
        );

        campo.value = /^0\d/.test(atual)
            ? String(proximo).padStart(atual.length, "0")
            : String(proximo);
    }

    function montarLinhaMedicamento(item, indice) {
        const resumo = obterResumoUsoMedicamento(item);

        /*
         * O nome da receita quase nunca é igual ao do cadastro do CELK
         * ("ONDANSETRONA 4 MG" x "ONDANSETRONA 4MG CP"), e era isso que
         * fazia a busca falhar na hora de dispensar. Quando o catálogo de
         * fornecidos dá uma correspondência confiável — mesma dose e
         * candidato único — o campo já abre com o nome do cadastro, e a
         * lista oferece as demais apresentações compatíveis.
         *
         * O nome original da receita continua visível abaixo do campo,
         * para a troca nunca ser silenciosa.
         */
        const nomeDaReceita = normalizarEspacos(item.nome || "");
        const doCatalogo = localizarMedicamentoNoCatalogo(nomeDaReceita);
        const nomeExibido = doCatalogo ? doCatalogo.nome : nomeDaReceita;
        const sugestoes = sugerirApresentacoesDoCatalogo(nomeDaReceita);
        const idSugestoes = `tm-celk-apresentacoes-${indice}`;
        const foiAjustado =
            nomeExibido && nomeExibido !== nomeDaReceita;

        return `
            <div
                class="tm-celk-medicamento-linha${
                    item.proximaDispensacao
                        ? " tm-celk-linha-bloqueada"
                        : ""
                }"
                data-indice="${indice}"
                data-proxima-dispensacao="${escapeAtributo(item.proximaDispensacao || "")}"
                data-liberar-antecipado="${item.liberarAntecipado ? "1" : ""}"
                data-proxima-original="${escapeAtributo(item.proximaOriginal || "")}"
            >
                <div class="tm-celk-numero">${indice + 1}</div>

                <label class="tm-celk-campo-nome">
                    <span>Medicamento</span>
                    <input
                        type="text"
                        data-med="nome"
                        list="${idSugestoes}"
                        placeholder="Nome igual ao cadastro do CELK"
                        value="${escapeAtributo(nomeExibido)}"
                    >
                    <datalist id="${idSugestoes}">
                        ${
                            sugestoes
                                .map(
                                    sugestao =>
                                        `<option value="${escapeAtributo(sugestao)}"></option>`
                                )
                                .join("")
                        }
                    </datalist>
                    ${
                        foiAjustado
                            ? `<small
                                  class="tm-celk-nome-ajustado"
                                  title="Nome trocado pelo do cadastro do CELK, com a mesma dose."
                              >receita: ${escapeAtributo(nomeDaReceita)}</small>`
                            : ""
                    }
                </label>

                <div class="tm-celk-uso-compacto">
                    <label class="tm-celk-campo-frequencia">
                        <span>Uso</span>
                        <div class="tm-celk-numero-campo">
                            <input
                                type="text"
                                inputmode="numeric"
                                maxlength="3"
                                data-med="frequencia"
                                data-min="1"
                                placeholder="04"
                                value="${escapeAtributo(resumo.frequencia)}"
                            >
                            ${montarSetasNumericas()}
                        </div>
                    </label>

                    <label class="tm-celk-campo-periodo">
                        <span>Período</span>
                        <select data-med="periodo">
                            <option value="dia" ${
                                resumo.periodo === "dia"
                                    ? "selected"
                                    : ""
                            }>por dia</option>
                            <option value="semana" ${
                                resumo.periodo === "semana"
                                    ? "selected"
                                    : ""
                            }>por semana</option>
                            <option value="mes" ${
                                resumo.periodo === "mes"
                                    ? "selected"
                                    : ""
                            }>por mês</option>
                        </select>
                    </label>

                    <label class="tm-celk-campo-total">
                        <span>Total</span>
                        <div class="tm-celk-numero-campo">
                            <input
                                type="text"
                                inputmode="numeric"
                                maxlength="6"
                                data-med="quantidade"
                                data-min="0"
                                placeholder="0"
                                value="${escapeAtributo(resumo.quantidade)}"
                            >
                            ${montarSetasNumericas()}
                        </div>
                    </label>
                </div>

                <button
                    type="button"
                    data-acao="remover-medicamento"
                    class="tm-celk-remover"
                    aria-label="Remover medicamento"
                    title="Remover medicamento"
                >
                    ×
                </button>

                ${
                    resumo.ajustado
                        ? `
                            <p class="tm-celk-limite-ajustado">
                                Receita: <strong>${escapeHtml(resumo.quantidadeReceita)}</strong>
                                — convertido para
                                <strong>${escapeHtml(resumo.quantidade)}</strong> unidade(s).
                            </p>
                        `
                        : ""
                }

                ${
                    item.proximaDispensacao
                        ? `
                            <p class="tm-celk-medicamento-bloqueado">
                                Já dispensado — próxima liberação em
                                <strong>${escapeHtml(item.proximaDispensacao)}</strong>.
                                <button
                                    type="button"
                                    data-acao="liberar-antecipado"
                                    class="tm-celk-liberar-antecipado"
                                    title="Remove o aviso e dispensa este item mesmo assim"
                                >Liberar mesmo assim</button>
                            </p>
                        `
                        : item.liberarAntecipado
                            ? montarNotaLiberacaoAntecipada(item.proximaOriginal)
                            : ""
                }
            </div>
        `;
    }

    function montarNotaLiberacaoAntecipada(dataPrevista) {
        return `
            <p class="tm-celk-liberado-antecipado">
                Liberação antecipada${
                    dataPrevista
                        ? ` — a próxima seria em <strong>${escapeHtml(dataPrevista)}</strong>`
                        : ""
                }.
            </p>
        `;
    }

    /*
     * Setas de ajuste fino. Ficam fora da ordem de tabulação para não
     * atrapalhar quem preenche a janela inteira pelo teclado — nesse caso
     * as próprias setas ↑/↓ do teclado já alteram o valor.
     */
    function montarSetasNumericas() {
        return `
            <span class="tm-celk-passos">
                <button
                    type="button"
                    data-acao="passo"
                    data-passo="1"
                    tabindex="-1"
                    aria-label="Aumentar em 1"
                >▲</button>
                <button
                    type="button"
                    data-acao="passo"
                    data-passo="-1"
                    tabindex="-1"
                    aria-label="Diminuir em 1"
                >▼</button>
            </span>
        `;
    }

    function obterResumoUsoMedicamento(item) {
        const posologia = normalizarEspacos(item?.posologia || "");
        const quantidade = extrairSomenteNumeros(
            item?.quantidade || ""
        );

        let frequencia = extrairSomenteNumeros(
            item?.frequencia || ""
        );
        let periodo = normalizarPeriodo(item?.periodo || "");

        if (!frequencia || !periodo) {
            const inferido = interpretarPosologiaResumida(posologia);

            if (!frequencia) {
                frequencia = inferido.frequencia;
            }

            if (!periodo) {
                periodo = inferido.periodo;
            }
        }

        const convertida = converterQuantidadePrescrita(
            item?.quantidade,
            quantidade
        );

        return {
            frequencia: frequencia || "01",
            periodo: periodo || "dia",
            quantidade: convertida,
            quantidadeReceita: normalizarEspacos(item?.quantidade || ""),
            /*
             * Só marca quando a embalagem foi convertida em unidades. A
             * linha da revisão então mostra de onde veio o número, para a
             * conversão não passar despercebida.
             */
            ajustado: convertida !== quantidade
        };
    }

    /*
     * A quantidade dispensada é a prescrita. A única conversão é quando a
     * receita expressa a quantidade em EMBALAGENS ("1 CAIXA"), porque o
     * campo do CELK espera unidades — dispensar "1" ali entregaria um
     * comprimido em vez de uma caixa.
     *
     * Qualquer outra unidade (comprimido, cápsula, ou nenhuma) passa
     * intacta: o número da receita já está em unidades.
     */
    function converterQuantidadePrescrita(textoQuantidade, somenteNumeros) {
        const numero = Number(somenteNumeros || 0);
        const texto = normalizar(textoQuantidade || "");

        if (!numero || !texto) {
            return somenteNumeros;
        }

        for (const embalagem of UNIDADES_DE_EMBALAGEM) {
            if (embalagem.expressao.test(texto)) {
                return String(numero * embalagem.fator);
            }
        }

        return somenteNumeros;
    }

    function interpretarPosologiaResumida(posologia) {
        const texto = normalizar(posologia);

        /*
         * 6/6 h = 4 vezes ao dia
         * 8/8 h = 3 vezes ao dia
         * 12/12 h = 2 vezes ao dia
         * 24/24 h = 1 vez ao dia
         */
        let correspondencia = texto.match(
            /(?:DE|A CADA)?\s*(\d{1,2})\s*\/\s*\1\s*(?:H|HORA|HORAS)\b/
        );

        if (!correspondencia) {
            correspondencia = texto.match(
                /A CADA\s+(\d{1,2})\s*(?:H|HORA|HORAS)\b/
            );
        }

        if (correspondencia) {
            const intervalo = Number(correspondencia[1]);

            if (intervalo > 0 && 24 % intervalo === 0) {
                return {
                    frequencia: String(24 / intervalo).padStart(2, "0"),
                    periodo: "dia"
                };
            }
        }

        correspondencia = texto.match(
            /(\d{1,2})\s*(?:X|VEZ|VEZES)\s*(?:AO|POR)?\s*DIA\b/
        );

        if (correspondencia) {
            return {
                frequencia: correspondencia[1].padStart(2, "0"),
                periodo: "dia"
            };
        }

        correspondencia = texto.match(
            /(\d{1,2})\s*(?:X|VEZ|VEZES)\s*(?:NA|POR)?\s*SEMANA\b/
        );

        if (correspondencia) {
            return {
                frequencia: correspondencia[1].padStart(2, "0"),
                periodo: "semana"
            };
        }

        correspondencia = texto.match(
            /(\d{1,2})\s*(?:X|VEZ|VEZES)\s*(?:AO|POR)?\s*(?:MES|MÊS)\b/
        );

        if (correspondencia) {
            return {
                frequencia: correspondencia[1].padStart(2, "0"),
                periodo: "mes"
            };
        }

        if (
            /\b(?:1X\/DIA|UMA VEZ AO DIA|AO DIA|DIARIAMENTE|TODO DIA)\b/.test(
                texto
            )
        ) {
            return {
                frequencia: "01",
                periodo: "dia"
            };
        }

        if (
            /\b(?:1X\/SEMANA|UMA VEZ NA SEMANA|SEMANALMENTE)\b/.test(
                texto
            )
        ) {
            return {
                frequencia: "01",
                periodo: "semana"
            };
        }

        if (
            /\b(?:1X\/MES|1X\/MÊS|UMA VEZ AO MES|UMA VEZ AO MÊS|MENSALMENTE)\b/.test(
                texto
            )
        ) {
            return {
                frequencia: "01",
                periodo: "mes"
            };
        }

        return {
            frequencia: "01",
            periodo: "dia"
        };
    }

    function normalizarPeriodo(valor) {
        const periodo = normalizar(valor);

        if (periodo.startsWith("SEMANA")) {
            return "semana";
        }

        if (periodo.startsWith("MES")) {
            return "mes";
        }

        if (periodo.startsWith("DIA")) {
            return "dia";
        }

        return "";
    }

    function extrairSomenteNumeros(valor) {
        const correspondencia = String(valor || "").match(/\d+/);
        return correspondencia ? correspondencia[0] : "";
    }

    function adicionarLinhaMedicamento(fundo) {
        const lista = fundo.querySelector(
            "[data-lista-medicamentos]"
        );
        const indice = lista.querySelectorAll(
            ".tm-celk-medicamento-linha"
        ).length;

        lista.insertAdjacentHTML(
            "beforeend",
            montarLinhaMedicamento(
                {
                    nome: "",
                    quantidade: "",
                    frequencia: "01",
                    periodo: "dia"
                },
                indice
            )
        );

        renumerarMedicamentos(fundo);

        lista
            .querySelector(
                ".tm-celk-medicamento-linha:last-child [data-med='nome']"
            )
            ?.focus();
    }

    function renumerarMedicamentos(fundo) {
        fundo
            .querySelectorAll(".tm-celk-medicamento-linha")
            .forEach((linha, indice) => {
                linha.dataset.indice = String(indice);
                linha.querySelector(".tm-celk-numero").textContent =
                    String(indice + 1);
            });

        atualizarResumoMedicamentos(fundo);
    }

    function coletarDadosEditor(fundo, payload) {
        const medicamentos = [
            ...fundo.querySelectorAll(
                ".tm-celk-medicamento-linha"
            )
        ]
            .map(linha => {
                const frequencia = extrairSomenteNumeros(
                    linha.querySelector(
                        "[data-med='frequencia']"
                    )?.value
                );
                const periodo = normalizarPeriodo(
                    linha.querySelector(
                        "[data-med='periodo']"
                    )?.value
                );
                const quantidade = extrairSomenteNumeros(
                    linha.querySelector(
                        "[data-med='quantidade']"
                    )?.value
                );

                return {
                    nome: normalizarEspacos(
                        linha.querySelector(
                            "[data-med='nome']"
                        )?.value
                    ),
                    frequencia,
                    periodo,
                    quantidade,
                    /*
                     * Mantém uma versão compacta para eventual campo
                     * textual existente no formulário do CELK.
                     */
                    posologia: montarPosologiaCompacta(
                        frequencia,
                        periodo
                    ),
                    situacao: "Normal",
                    proximaDispensacao:
                        normalizarEspacos(
                            linha.dataset.proximaDispensacao || ""
                        ),
                    liberarAntecipado:
                        linha.dataset.liberarAntecipado === "1",
                    proximaOriginal: normalizarEspacos(
                        linha.dataset.proximaOriginal || ""
                    )
                };
            })
            .filter(item => item.nome);

        const selectTipo = fundo.querySelector(
            "[data-campo='tipoReceita']"
        );
        const opcaoTipo = selectTipo?.selectedOptions?.[0];

        return {
            dataHora: normalizarEspacos(
                fundo.querySelector("[data-campo='data']")?.value
            ),
            tipoReceita: normalizarEspacos(
                opcaoTipo?.textContent || ""
            ),
            tipoReceitaCodigo: normalizarEspacos(
                selectTipo?.value || ""
            ),
            unidade: normalizarEspacos(
                fundo.querySelector("[data-campo='unidade']")?.value
            ),
            profissional:
                limparRegistroProfissional(
                    fundo.querySelector(
                        "[data-campo='profissional']"
                    )?.value
                ),
            codigoValidador: normalizarEspacos(
                fundo.querySelector(
                    "[data-campo='codigoValidador']"
                )?.value ||
                payload.receita?.codigoValidador ||
                ""
            ).replace(/\D+/g, ""),
            cid: payload.receita?.cid || "",
            situacao: payload.receita?.situacao || "Prescrito",
            medicamentos
        };
    }

    function montarPosologiaCompacta(frequencia, periodo) {
        const quantidade = Number(frequencia || 0);
        const rotulo =
            periodo === "semana"
                ? "por semana"
                : periodo === "mes"
                  ? "por mês"
                  : "por dia";

        return `${quantidade || 0} ${rotulo}`;
    }

    function validarReceitaEditada(receita) {
        if (!receita.dataHora) {
            throw new Error("Informe a data da receita.");
        }

        if (!/^\d{2}\/\d{2}\/\d{4}$/.test(receita.dataHora)) {
            throw new Error(
                "A data deve estar no formato dd/mm/aaaa."
            );
        }

        if (!receita.tipoReceita) {
            throw new Error("Informe o tipo da receita.");
        }

        if (!receita.unidade) {
            throw new Error("Informe a unidade/atendimento.");
        }

        if (!receita.profissional) {
            throw new Error("Informe o médico/profissional.");
        }

        if (!receita.medicamentos.length) {
            throw new Error("Inclua pelo menos um medicamento.");
        }

        /*
         * A mensagem cita o nome do medicamento, e não a posição na lista:
         * linhas sem nome são descartadas antes desta validação, então o
         * índice daqui não corresponde ao número exibido na janela.
         */
        for (const item of receita.medicamentos) {
            if (!/^\d+$/.test(item.frequencia || "")) {
                throw new Error(
                    `Informe apenas números no campo de uso de “${item.nome}”.`
                );
            }

            if (!["dia", "semana", "mes"].includes(item.periodo)) {
                throw new Error(
                    `Selecione o período de “${item.nome}”.`
                );
            }

            if (!/^\d+$/.test(item.quantidade || "")) {
                throw new Error(
                    `Informe apenas números na quantidade total de “${item.nome}”.`
                );
            }
        }
    }

    function publicarReceitaEditada(payloadOriginal, receitaEditada) {
        const payloadFinal = {
            versao: 1,
            origem: "celk-preencher-dispensacao",
            publicadoEm: Date.now(),
            pacienteReferencia:
                payloadOriginal.pacienteReferencia || {},
            receita: receitaEditada
        };

        window.__CELK_RECEITA_EDITADA__ = payloadFinal;

        try {
            localStorage.setItem(
                CHAVE_RECEITA_FINAL,
                JSON.stringify(payloadFinal)
            );
        } catch (erro) {
            console.warn(
                "[CELK Preenchimento] Não foi possível persistir a receita editada:",
                erro
            );
        }

        window.dispatchEvent(
            new CustomEvent(EVENTO_RECEITA_FINAL, {
                detail: payloadFinal
            })
        );
    }

    async function preencherDispensacao(receita, fundo) {
        mostrarStatusEditor(
            fundo,
            "Preenchendo tipo e data da receita...",
            false
        );

        const tipo = document.querySelector(SELETOR_TIPO_RECEITA);
        const data = document.querySelector(SELETOR_DATA_RECEITA);

        if (!tipo || !data) {
            throw new Error(
                "Os campos de dados da receita não foram encontrados."
            );
        }

        selecionarTipoReceita(
            tipo,
            receita.tipoReceita,
            receita.tipoReceitaCodigo
        );
        definirValorCampo(data, receita.dataHora);

        mostrarStatusEditor(
            fundo,
            "Selecionando unidade de origem...",
            false
        );
        await selecionarTokenAutocomplete(
            SELETOR_UNIDADE_WRAPPER,
            receita.unidade,
            "unidade de origem"
        );

        mostrarStatusEditor(
            fundo,
            "Selecionando profissional...",
            false
        );
        receita.profissional =
            limparRegistroProfissional(
                receita.profissional
            );

        await selecionarTokenAutocomplete(
            SELETOR_PROFISSIONAL_WRAPPER,
            receita.profissional,
            "profissional"
        );

        const resumo = {
            adicionados: [],
            ignoradosSemEstoque: [],
            ignoradosJaDispensados: [],
            falhas: []
        };

        for (
            let indice = 0;
            indice < receita.medicamentos.length;
            indice += 1
        ) {
            const medicamento = receita.medicamentos[indice];

            if (
                !medicamento.liberarAntecipado &&
                dataProximaDispensacaoEhFutura(
                    medicamento.proximaDispensacao
                )
            ) {
                resumo.ignoradosJaDispensados.push({
                    nome: medicamento.nome,
                    proximaDispensacao:
                        medicamento.proximaDispensacao
                });

                mostrarStatusEditor(
                    fundo,
                    `Já dispensado; próxima data ${medicamento.proximaDispensacao}: ${medicamento.nome}`,
                    false
                );
                continue;
            }

            mostrarStatusEditor(
                fundo,
                `Verificando medicamento ${indice + 1}/${receita.medicamentos.length}: ${medicamento.nome}`,
                false
            );

            /*
             * A falha de um item não pode derrubar os demais: antes, o
             * primeiro erro abortava a receita inteira e obrigava a refazer
             * tudo. Agora o item problemático é anotado e o preenchimento
             * segue — o resumo final lista o que não entrou.
             */
            let resultado;

            try {
                resultado =
                    await adicionarMedicamentoAoFormulario(
                        medicamento
                    );
            } catch (erro) {
                resumo.falhas.push({
                    nome: medicamento.nome,
                    erro: erro?.message || String(erro)
                });

                mostrarStatusEditor(
                    fundo,
                    `Falhou e foi pulado: ${medicamento.nome}`,
                    false
                );
                console.warn(
                    "[CELK Preenchimento] Item pulado:",
                    medicamento.nome,
                    erro
                );

                await recuperarDeFalhaDeItem();
                continue;
            }

            if (resultado?.ignoradoSemEstoque) {
                resumo.ignoradosSemEstoque.push({
                    nome: medicamento.nome,
                    disponivel: resultado.disponivel || "",
                    saldoFarmacia: resultado.saldoFarmacia || ""
                });

                mostrarStatusEditor(
                    fundo,
                    `Sem estoque; item ignorado: ${medicamento.nome}`,
                    false
                );
                continue;
            }

            if (resultado?.ignoradoJaDispensado) {
                resumo.ignoradosJaDispensados.push({
                    nome: medicamento.nome,
                    proximaDispensacao:
                        resultado.proximaDispensacao || ""
                });

                mostrarStatusEditor(
                    fundo,
                    resultado.proximaDispensacao
                        ? `Já dispensado; próxima data ${resultado.proximaDispensacao}: ${medicamento.nome}`
                        : `Medicamento já dispensado; item ignorado: ${medicamento.nome}`,
                    false
                );
                continue;
            }

            resumo.adicionados.push(medicamento.nome);
        }

        const partesResumo = [
            `${resumo.adicionados.length} adicionado(s)`
        ];

        if (resumo.ignoradosSemEstoque.length) {
            partesResumo.push(
                `${resumo.ignoradosSemEstoque.length} sem estoque`
            );
        }

        if (resumo.ignoradosJaDispensados.length) {
            partesResumo.push(
                `${resumo.ignoradosJaDispensados.length} já dispensado(s)`
            );
        }

        if (resumo.falhas.length) {
            partesResumo.push(
                `${resumo.falhas.length} com falha`
            );
        }

        mostrarStatusEditor(
            fundo,
            `Preenchimento concluído: ${partesResumo.join(", ")}. Confira antes de salvar.`,
            false
        );

        return resumo;
    }

    async function adicionarMedicamentoAoFormulario(medicamento) {
        const corpo = document.querySelector(SELETOR_CORPO_ITENS);
        const botaoAdicionar = document.querySelector(
            SELETOR_ADICIONAR_ITEM
        );

        if (!corpo || !botaoAdicionar) {
            throw new Error(
                "A área de inclusão de medicamentos não foi encontrada."
            );
        }

        const linhasAntes = obterLinhasReais(corpo).length;

        const selecao = await selecionarTokenAutocomplete(
            SELETOR_PRODUTO_WRAPPER,
            medicamento.nome,
            `medicamento “${medicamento.nome}”`,
            {
                ehMedicamento: true
            }
        );

        if (selecao?.ignoradoSemEstoque) {
            return {
                adicionado: false,
                ignoradoSemEstoque: true,
                disponivel: selecao.disponivel || "",
                saldoFarmacia: selecao.saldoFarmacia || ""
            };
        }

        botaoAdicionar.click();

        const abertura = await aguardarAberturaMedicamento(6000);

        if (!abertura) {
            throw new Error(
                `Nenhum modal foi aberto para ${medicamento.nome}.`
            );
        }

        let modal = null;

        if (abertura.tipo === "ja_dispensado") {
            if (!medicamento.liberarAntecipado) {
                return await fecharAvisoMedicamentoJaDispensado(
                    abertura.aviso
                );
            }

            /*
             * Liberação antecipada escolhida na revisão: fecha só o aviso
             * do CELK e segue com a janela do item, como o operador faria.
             */
            await fecharSomenteAvisoJaDispensado(abertura.aviso);
            modal = await aguardarModalItemDispensar(4000);

            if (!modal) {
                throw new Error(
                    `Depois do aviso de já dispensado, o CELK não abriu o ` +
                    `item de ${medicamento.nome}; a liberação antecipada ` +
                    "não foi aceita."
                );
            }
        } else if (
            abertura.tipo !== "item" ||
            !abertura.modal
        ) {
            throw new Error(
                `O CELK abriu uma janela inesperada para ${medicamento.nome}.`
            );
        } else {
            modal = abertura.modal;
        }
        await preencherModalItemDispensar(
            modal,
            medicamento
        );
        await esperar(220);

        const botaoConfirmar = document.querySelector(
            SELETOR_MODAL_ADICIONAR
        );

        if (!botaoConfirmar) {
            throw new Error(
                `O botão final “Adicionar” não foi encontrado para ${medicamento.nome}.`
            );
        }

        botaoConfirmar.click();

        const confirmacao = await aguardarConfirmacaoOuAviso(
            corpo,
            linhasAntes,
            6000
        );

        if (!confirmacao) {
            throw new Error(
                "O CELK não adicionou o medicamento à tabela dentro do tempo esperado."
            );
        }

        if (confirmacao.tipo === "ja_dispensado") {
            if (medicamento.liberarAntecipado) {
                await fecharSomenteAvisoJaDispensado(
                    confirmacao.aviso
                );

                const entrou = await aguardarCondicao(
                    () => obterLinhasReais(corpo).length > linhasAntes,
                    4000
                );

                if (entrou) {
                    return {
                        adicionado: true,
                        ignoradoSemEstoque: false,
                        ignoradoJaDispensado: false
                    };
                }
            }

            return await fecharAvisoMedicamentoJaDispensado(
                confirmacao.aviso
            );
        }

        return {
            adicionado: true,
            ignoradoSemEstoque: false,
            ignoradoJaDispensado: false
        };
    }

    async function aguardarModalItemDispensar(limiteMs) {
        const resultado = await aguardarAberturaMedicamento(
            limiteMs
        );

        return resultado?.tipo === "item"
            ? resultado.modal
            : null;
    }

    async function aguardarAberturaMedicamento(limiteMs) {
        return await aguardarCondicao(() => {
            const aviso = localizarAvisoMedicamentoJaDispensado();

            if (aviso) {
                return {
                    tipo: "ja_dispensado",
                    aviso
                };
            }

            const modal = obterModalItemDispensarAtual();

            return modal
                ? {
                      tipo: "item",
                      modal
                  }
                : null;
        }, limiteMs);
    }

    function obterModalItemDispensarAtual() {
        const quantidadePrescrita = document.querySelector(
            SELETOR_MODAL_QUANTIDADE_PRESCRITA
        );
        const posologia = document.querySelector(
            SELETOR_MODAL_POSOLOGIA
        );
        const tipoUso = document.querySelector(
            SELETOR_MODAL_TIPO_USO
        );
        const quantidadeDispensada = document.querySelector(
            SELETOR_MODAL_QUANTIDADE_DISPENSADA
        );
        const botaoAdicionar = document.querySelector(
            SELETOR_MODAL_ADICIONAR
        );

        if (
            !quantidadePrescrita ||
            !posologia ||
            !tipoUso ||
            !quantidadeDispensada ||
            !botaoAdicionar
        ) {
            return null;
        }

        const quantidadeLote = document.querySelector(
            SELETOR_MODAL_QUANTIDADE_LOTE
        );
        const botaoAdicionarLote = document.querySelector(
            SELETOR_MODAL_ADICIONAR_LOTE
        );

        return {
            quantidadePrescrita,
            posologia,
            tipoUso,
            quantidadeDispensada,
            lote: document.querySelector(SELETOR_MODAL_LOTE),
            quantidadeLote,
            botaoAdicionarLote,
            corpoLotes: document.querySelector(
                SELETOR_MODAL_CORPO_LOTES
            ),
            temMultiplosLotes: Boolean(
                quantidadeLote && botaoAdicionarLote
            ),
            botaoAdicionar
        };
    }

    function localizarAvisoMedicamentoJaDispensado() {
        const modal = [
            ...document.querySelectorAll(
                ".w_right"
            )
        ].find(elemento => {
            if (elemento.style.display === "none") {
                return false;
            }

            const titulo = normalizar(
                elemento.querySelector(
                    ".w_captionText"
                )?.textContent || ""
            );
            const mensagem = normalizar(
                elemento.querySelector(
                    '[wicketpath$="_content_form_msg"]'
                )?.textContent ||
                elemento.textContent ||
                ""
            );

            return (
                titulo.includes(
                    "MEDICAMENTO JA DISPENSADO"
                ) ||
                mensagem.includes(
                    "JA DISPENSADO PARA O PACIENTE"
                )
            );
        });

        if (!modal) {
            return null;
        }

        const mensagem = normalizarEspacos(
            modal.querySelector(
                '[wicketpath$="_content_form_msg"]'
            )?.textContent ||
            modal.textContent ||
            ""
        );
        const proximaDispensacao =
            mensagem.match(
                /DATA DA PR[ÓO]XIMA DISPENSA[CÇ][AÃ]O\s*:\s*(\d{2}\/\d{2}\/\d{4})/i
            )?.[1] || "";

        return {
            modal,
            mensagem,
            proximaDispensacao,
            botaoFechar:
                modal.querySelector(
                    'input[wicketpath$="_content_form_btnFechar"]'
                ) ||
                modal.querySelector(
                    'input[value="Fechar"]'
                ) ||
                modal.querySelector(
                    "a.w_close"
                )
        };
    }

    async function fecharSomenteAvisoJaDispensado(aviso) {
        const botoes = [
            aviso?.botaoFechar,
            aviso?.modal?.querySelector("a.w_close")
        ];

        for (const botao of botoes) {
            if (!botao) {
                continue;
            }

            botao.click();

            if (
                await aguardarCondicao(
                    () => !localizarAvisoMedicamentoJaDispensado(),
                    2500
                )
            ) {
                return;
            }
        }

        const restante = localizarAvisoMedicamentoJaDispensado();

        if (restante?.modal) {
            restante.modal.style.display = "none";
            restante.modal.style.pointerEvents = "none";
        }
    }

    async function fecharAvisoMedicamentoJaDispensado(
        aviso
    ) {
        if (!aviso?.modal) {
            return {
                adicionado: false,
                ignoradoSemEstoque: false,
                ignoradoJaDispensado: true,
                proximaDispensacao: ""
            };
        }

        let modalAviso = aviso.modal;
        const campoItemAntes =
            document.querySelector(
                SELETOR_MODAL_QUANTIDADE_PRESCRITA
            );
        const modalItemAntes =
            campoItemAntes?.closest(
                ".w_right"
            ) || null;

        const tentarFecharAviso = async botao => {
            if (!botao) {
                return false;
            }

            botao.click();

            return Boolean(
                await aguardarCondicao(
                    () =>
                        !localizarAvisoMedicamentoJaDispensado(),
                    2500
                )
            );
        };

        let fechou = await tentarFecharAviso(
            aviso.botaoFechar
        );

        if (!fechou) {
            modalAviso =
                localizarAvisoMedicamentoJaDispensado()
                    ?.modal ||
                modalAviso;

            fechou = await tentarFecharAviso(
                modalAviso.querySelector(
                    "a.w_close"
                )
            );
        }

        /*
         * Caso o Wicket tenha removido somente o conteúdo e deixado a
         * moldura antiga no DOM, ela é ocultada para não bloquear a página.
         */
        const avisoRestante =
            localizarAvisoMedicamentoJaDispensado();

        if (avisoRestante?.modal) {
            avisoRestante.modal.style.display =
                "none";
            avisoRestante.modal.style.pointerEvents =
                "none";
        }

        const campoItemDepois =
            document.querySelector(
                SELETOR_MODAL_QUANTIDADE_PRESCRITA
            );
        const modalItemDepois =
            campoItemDepois?.closest(
                ".w_right"
            ) ||
            (
                modalItemAntes?.isConnected
                    ? modalItemAntes
                    : null
            );

        if (
            modalItemDepois &&
            modalItemDepois !==
                avisoRestante?.modal
        ) {
            const fecharItem =
                modalItemDepois.querySelector(
                    "a.w_close"
                ) ||
                modalItemDepois.querySelector(
                    'input[value="Fechar"]'
                );

            fecharItem?.click();

            await aguardarCondicao(
                () =>
                    !document.querySelector(
                        SELETOR_MODAL_QUANTIDADE_PRESCRITA
                    ),
                1800
            );
        }

        const wrapperProduto =
            document.querySelector(
                SELETOR_PRODUTO_WRAPPER
            );

        if (wrapperProduto) {
            await removerTokenExistente(
                wrapperProduto
            );
        }

        return {
            adicionado: false,
            ignoradoSemEstoque: false,
            ignoradoJaDispensado: true,
            proximaDispensacao:
                aviso.proximaDispensacao || ""
        };
    }

    async function aguardarConfirmacaoOuAviso(
        corpoInicial,
        quantidadeAntes,
        limiteMs
    ) {
        return await aguardarCondicao(() => {
            const aviso = localizarAvisoMedicamentoJaDispensado();

            if (aviso) {
                return {
                    tipo: "ja_dispensado",
                    aviso
                };
            }

            const corpoAtual =
                document.querySelector(SELETOR_CORPO_ITENS) ||
                corpoInicial;
            const linhas = obterLinhasReais(corpoAtual);

            if (linhas.length > quantidadeAntes) {
                return {
                    tipo: "adicionado",
                    linha: linhas[linhas.length - 1]
                };
            }

            return null;
        }, limiteMs);
    }

    async function preencherModalItemDispensar(modal, medicamento) {
        if (
            !modal ||
            !modal.quantidadePrescrita ||
            !modal.posologia ||
            !modal.tipoUso
        ) {
            throw new Error(
                `O modal de dispensação de ${medicamento.nome} não foi identificado corretamente.`
            );
        }

        const total = extrairSomenteNumeros(
            medicamento.quantidade
        );
        const frequencia = extrairSomenteNumeros(
            medicamento.frequencia
        );
        const tipoUso = obterCodigoTipoUso(
            medicamento.periodo
        );

        if (!total) {
            throw new Error(
                `A quantidade total de ${medicamento.nome} está vazia.`
            );
        }

        if (!frequencia) {
            throw new Error(
                `A frequência de uso de ${medicamento.nome} está vazia.`
            );
        }

        definirValorCampo(
            modal.quantidadePrescrita,
            total
        );
        definirValorCampo(
            modal.posologia,
            frequencia
        );
        definirValorCampo(
            modal.tipoUso,
            tipoUso
        );

        if (modal.temMultiplosLotes) {
            await adicionarQuantidadeAoLoteSelecionado(
                modal,
                total,
                medicamento.nome
            );
            return;
        }

        /*
         * Modal de lote único: o campo Quantidade a Dispensar é editável.
         */
        definirValorCampo(
            modal.quantidadeDispensada,
            total
        );
    }

    async function adicionarQuantidadeAoLoteSelecionado(
        modal,
        total,
        nomeMedicamento
    ) {
        const loteSelecionado = normalizarEspacos(
            modal.lote?.value || ""
        );

        if (!loteSelecionado) {
            throw new Error(
                `Nenhum lote foi selecionado automaticamente para ${nomeMedicamento}. ` +
                "Selecione um lote manualmente e tente novamente."
            );
        }

        const linhasAntes = contarLotesAdicionados();
        const totalAntes = obterNumeroCampoCelk(
            document.querySelector(
                SELETOR_MODAL_QUANTIDADE_DISPENSADA
            )?.value
        );

        definirValorCampo(
            modal.quantidadeLote,
            total
        );

        await esperar(180);
        modal.botaoAdicionarLote.click();

        const adicionou = await aguardarCondicao(() => {
            const linhasDepois = contarLotesAdicionados();
            const totalDepois = obterNumeroCampoCelk(
                document.querySelector(
                    SELETOR_MODAL_QUANTIDADE_DISPENSADA
                )?.value
            );

            return (
                linhasDepois > linhasAntes ||
                totalDepois > totalAntes
            );
        }, 6000);

        if (!adicionou) {
            throw new Error(
                `O CELK não adicionou a quantidade ${total} ao lote ${loteSelecionado} ` +
                `de ${nomeMedicamento}. O saldo desse lote pode ser insuficiente; ` +
                "divida a quantidade entre os lotes manualmente."
            );
        }

        const totalConfirmado = obterNumeroCampoCelk(
            document.querySelector(
                SELETOR_MODAL_QUANTIDADE_DISPENSADA
            )?.value
        );

        if (
            Number.isFinite(totalConfirmado) &&
            totalConfirmado > 0 &&
            totalConfirmado < Number(total)
        ) {
            throw new Error(
                `O lote ${loteSelecionado} recebeu apenas ${totalConfirmado} de ${total} ` +
                `para ${nomeMedicamento}. Complete a quantidade usando outro lote.`
            );
        }
    }

    function contarLotesAdicionados() {
        const corpo = document.querySelector(
            SELETOR_MODAL_CORPO_LOTES
        );

        if (!corpo) {
            return 0;
        }

        return [
            ...corpo.querySelectorAll(":scope > tr")
        ].filter(linha => {
            if (
                linha.querySelector(".dataTables_empty") ||
                linha.querySelector("td[colspan]")
            ) {
                return false;
            }

            return linha.querySelectorAll("td").length >= 2;
        }).length;
    }

    function obterNumeroCampoCelk(valor) {
        const texto = String(valor ?? "")
            .trim()
            .replace(/\s+/g, "");

        if (!texto) {
            return 0;
        }

        /*
         * Quantidades do CELK podem usar vírgula decimal. Para dispensação
         * de comprimidos, o valor normalmente é inteiro, mas esta conversão
         * também aceita valores decimais.
         */
        const normalizado = texto
            .replace(/\.(?=\d{3}(?:\D|$))/g, "")
            .replace(",", ".")
            .replace(/[^0-9.-]/g, "");

        const numero = Number(normalizado);
        return Number.isFinite(numero) ? numero : 0;
    }

    function obterCodigoTipoUso(periodo) {
        if (periodo === "semana") {
            return "1";
        }

        if (periodo === "mes") {
            return "2";
        }

        return "0";
    }

    /*
     * Depois de um item falhar, o modal "Item a dispensar" pode ter ficado
     * aberto no meio do caminho. Sem fechá-lo, o próximo medicamento cairia
     * no modal errado e falharia em cadeia. Fecha pelo X do cabeçalho, que é
     * o único controle presente em qualquer etapa do modal.
     */
    async function recuperarDeFalhaDeItem() {
        const campo = document.querySelector(
            SELETOR_MODAL_QUANTIDADE_PRESCRITA
        );

        if (!campo || campo.offsetParent === null) {
            return;
        }

        const janela = campo.closest(".w_content_1, .w_content_2, .w_right") ||
            document;
        const fechar = janela.querySelector("a.w_close");

        if (fechar) {
            fechar.click();
        }

        await aguardarCondicao(() => {
            const atual = document.querySelector(
                SELETOR_MODAL_QUANTIDADE_PRESCRITA
            );

            return !atual || atual.offsetParent === null;
        }, 3000);
    }

    async function aguardarFechamentoModalItem(limiteMs) {
        const fechou = await aguardarCondicao(() => {
            const campo = document.querySelector(
                SELETOR_MODAL_QUANTIDADE_PRESCRITA
            );

            return (
                !campo ||
                campo.offsetParent === null
            );
        }, limiteMs);

        if (!fechou) {
            throw new Error(
                "O CELK não confirmou o item no modal dentro do tempo esperado."
            );
        }
    }

    async function selecionarTokenAutocomplete(
        seletorWrapper,
        texto,
        descricao,
        opcoes = {}
    ) {
        const wrapper = document.querySelector(seletorWrapper);

        if (!wrapper) {
            throw new Error(
                `O campo de ${descricao} não foi encontrado.`
            );
        }

        await removerTokenExistente(wrapper);

        /*
         * Caminho injetado: consulta a mesma fonte de dados do campo e
         * adiciona o token pela API do tokenInput, o que dispara o onAdd do
         * CELK (a mesma chamada Wicket de um clique). Se algo não bater,
         * retorna null e o fluxo de digitar no campo segue como antes.
         */
        const injetado = await selecionarTokenPorApi(
            seletorWrapper,
            texto,
            descricao,
            opcoes
        );

        if (injetado) {
            return injetado;
        }

        const entrada = wrapper.querySelector(
            'input[id^="token-input-"], input.autocomplete, input[type="text"]:not([style*="-100"])'
        );

        if (!entrada) {
            throw new Error(
                `A caixa de pesquisa de ${descricao} não foi encontrada.`
            );
        }

        const termos = opcoes.ehMedicamento
            ? gerarTermosPesquisaMedicamento(texto)
            : [normalizarEspacos(texto)];

        for (const termo of termos) {
            await executarPesquisaTokenInput(
                entrada,
                termo
            );

            const tokenPronto = localizarTokenSelecionado(
                wrapper,
                texto,
                opcoes
            );

            if (tokenPronto) {
                return {
                    selecionado: true,
                    ignoradoSemEstoque: false
                };
            }

            const candidato = await aguardarCandidatoAutocomplete(
                texto,
                termo,
                1800,
                opcoes
            );

            if (!candidato) {
                continue;
            }

            if (opcoes.ehMedicamento) {
                const estoque =
                    extrairSituacaoEstoqueDoResultado(
                        candidato.textContent
                    );

                if (estoque.semEstoque) {
                    limparPesquisaTokenInput(entrada);

                    return {
                        selecionado: false,
                        ignoradoSemEstoque: true,
                        disponivel: estoque.disponivel,
                        saldoFarmacia: estoque.saldoFarmacia
                    };
                }
            }

            clicarCandidatoAutocomplete(candidato);

            const confirmado = await aguardarCondicao(
                () => Boolean(
                    localizarTokenSelecionado(
                        wrapper,
                        texto,
                        opcoes
                    )
                ),
                4000
            );

            if (confirmado) {
                return {
                    selecionado: true,
                    ignoradoSemEstoque: false
                };
            }
        }

        const resultados = obterApresentacoesVisiveisAutocomplete();

        if (opcoes.ehMedicamento) {
            throw new Error(
                `Nenhuma apresentação com o mesmo princípio ativo e a mesma ` +
                `concentração foi encontrada para ${descricao}: ${texto}.` +
                (
                    resultados.length
                        ? ` Opções retornadas: ${resultados.join(" | ")}.`
                        : ""
                ) +
                " Abra o campo do medicamento na revisão e escolha a " +
                "apresentação na lista."
            );
        }

        throw new Error(
            `Nenhum resultado correspondente foi encontrado para ${descricao}: ` +
            `${texto}.` +
            (
                resultados.length
                    ? ` Opções retornadas: ${resultados.join(" | ")}.`
                    : ""
            )
        );
    }

    function obterEntradaOriginalTokenInput(wrapper, $) {
        return [...wrapper.querySelectorAll("input")].find(entrada => {
            try {
                return Boolean($(entrada).data("settings"));
            } catch (_) {
                return false;
            }
        }) || null;
    }

    function obterFonteTokenInput(seletorWrapper) {
        const $ = window.jQuery;

        if (typeof $ !== "function" || typeof $.fn?.tokenInput !== "function") {
            return null;
        }

        const wrapper = document.querySelector(seletorWrapper);
        const original = wrapper && obterEntradaOriginalTokenInput(wrapper, $);

        if (!original) {
            return null;
        }

        const settings = $(original).data("settings") || {};
        let url = settings.url;

        try {
            if (typeof url === "function") {
                url = url.call(original);
            }
        } catch (_) {
            return null;
        }

        if (!url || typeof url !== "string" || settings.crossDomain) {
            return null;
        }

        return { $, original, settings, url };
    }

    async function selecionarTokenPorApi(
        seletorWrapper,
        texto,
        descricao,
        opcoes = {}
    ) {
        const fonte = obterFonteTokenInput(seletorWrapper);

        if (!fonte) {
            return null;
        }

        const { $, original, settings, url } = fonte;
        const propriedade = settings.propertyToSearch || "name";
        const minimo = Number(settings.minChars) || 1;
        const desejado = normalizarAutocompleteParaCampo(texto, opcoes);
        const termos = (
            opcoes.ehMedicamento
                ? gerarTermosPesquisaMedicamento(texto)
                : [normalizarEspacos(texto)]
        ).filter(termo => termo && termo.length >= minimo);

        for (const termo of termos) {
            let resultados;

            try {
                resultados = await consultarFonteTokenInput(
                    $,
                    original,
                    settings,
                    url,
                    termo
                );
            } catch (erro) {
                console.warn(
                    "[CELK Preenchimento] Busca injetada falhou; " +
                    "usando o campo de pesquisa:",
                    descricao,
                    erro?.message || erro
                );
                return null;
            }

            const candidatos = resultados
                .filter(
                    item =>
                        item &&
                        item.id !== undefined &&
                        item.id !== null &&
                        item[propriedade]
                )
                .map(item => ({
                    item,
                    textContent: textoDoResultadoInjetado(
                        item,
                        propriedade,
                        opcoes
                    )
                }));

            if (!candidatos.length) {
                continue;
            }

            /*
             * localizarCandidatoMedicamento pode lançar erro quando há mais
             * de uma apresentação possível. Esse erro é uma decisão de
             * segurança, não uma falha técnica: ele sobe ao operador.
             */
            const escolhido = opcoes.ehMedicamento
                ? localizarCandidatoMedicamento(candidatos, texto)
                : candidatos.find(
                      candidato =>
                          normalizarAutocompleteParaCampo(
                              candidato.textContent,
                              opcoes
                          ) === desejado
                  );

            if (!escolhido) {
                continue;
            }

            if (opcoes.ehMedicamento) {
                const estoque = extrairSituacaoEstoqueDoResultado(
                    escolhido.textContent
                );

                if (estoque.semEstoque) {
                    return {
                        selecionado: false,
                        ignoradoSemEstoque: true,
                        disponivel: estoque.disponivel,
                        saldoFarmacia: estoque.saldoFarmacia
                    };
                }
            }

            const adicionado = await adicionarTokenInjetado(
                $,
                seletorWrapper,
                original,
                settings,
                escolhido.item,
                texto,
                opcoes
            );

            if (adicionado) {
                console.info(
                    "[CELK Preenchimento] Selecionado (injetado):",
                    descricao,
                    "→",
                    escolhido.item[propriedade]
                );

                return {
                    selecionado: true,
                    ignoradoSemEstoque: false
                };
            }

            return null;
        }

        return null;
    }

    function textoDoResultadoInjetado(item, propriedade, opcoes = {}) {
        const nome = normalizarEspacos(String(item[propriedade] || ""));

        if (!opcoes.ehMedicamento) {
            return nome;
        }

        const disponivel =
            item.estoqueDisponivel ?? item.estoqueUnidade;

        return disponivel === undefined || disponivel === null || disponivel === ""
            ? nome
            : `${nome} Estoque Disponível: ${disponivel}`;
    }

    function consultarFonteTokenInput($, original, settings, url, termo) {
        return new Promise((resolve, reject) => {
            const dados = {};
            dados[settings.queryParam || "q"] = termo;

            $.ajax({
                url,
                type: settings.method || "GET",
                data: dados,
                dataType: settings.contentType || "json",
                timeout: 8000,
                success(resposta) {
                    let resultados = resposta;

                    try {
                        if (settings.jsonContainer) {
                            resultados = resultados?.[settings.jsonContainer];
                        }

                        if (typeof settings.onResult === "function") {
                            resultados = settings.onResult.call(
                                original,
                                resultados
                            );
                        }
                    } catch (erro) {
                        reject(erro);
                        return;
                    }

                    if (!Array.isArray(resultados)) {
                        reject(new Error("resposta inesperada"));
                        return;
                    }

                    resolve(resultados);
                },
                error(_, status, erro) {
                    reject(new Error(erro || status || "erro na busca"));
                }
            });
        });
    }

    async function adicionarTokenInjetado(
        $,
        seletorWrapper,
        original,
        settings,
        item,
        texto,
        opcoes
    ) {
        const campo = $(original);

        try {
            const atuais = campo.tokenInput("get");

            if (Array.isArray(atuais) && atuais.length) {
                campo.tokenInput("clear");
                await esperar(300);
            }
        } catch (_) {
            /* versões antigas sem "get": o token já foi removido antes */
        }

        const espera = aguardarChamadaWicket(
            typeof settings.onAdd === "function" ? 6000 : 400
        );

        try {
            campo.tokenInput("add", item);
        } catch (erro) {
            espera.cancelar();
            console.warn(
                "[CELK Preenchimento] tokenInput add falhou:",
                erro?.message || erro
            );
            return false;
        }

        await espera.promessa;

        const confirmado = await aguardarCondicao(() => {
            const wrapper = document.querySelector(seletorWrapper);

            return Boolean(
                wrapper &&
                localizarTokenSelecionado(wrapper, texto, opcoes)
            );
        }, 4000);

        if (!confirmado) {
            const wrapper = document.querySelector(seletorWrapper);

            if (wrapper) {
                await removerTokenExistente(wrapper);
            }
        }

        return confirmado;
    }

    /*
     * O onAdd do CELK dispara Wicket.Ajax.post. Os próximos passos (botão
     * Adicionar, modal do item) dependem dessa resposta, então esperamos
     * a chamada terminar antes de seguir.
     */
    function aguardarChamadaWicket(limiteMs) {
        const eventos = window.Wicket?.Event;
        let ativo = true;
        let resolver;
        let temporizador;

        const promessa = new Promise(resolve => {
            resolver = resolve;
        });

        const concluir = () => {
            if (!ativo) {
                return;
            }

            ativo = false;
            clearTimeout(temporizador);

            try {
                eventos?.unsubscribe?.("/ajax/call/complete", concluir);
            } catch (_) {
                /* sem unsubscribe nesta versão: a flag já neutraliza */
            }

            setTimeout(resolver, 150);
        };

        if (typeof eventos?.subscribe === "function" && limiteMs > 400) {
            eventos.subscribe("/ajax/call/complete", concluir);
        }

        temporizador = setTimeout(concluir, limiteMs);

        return {
            promessa,
            cancelar: concluir
        };
    }

    function extrairSituacaoEstoqueDoResultado(valor) {
        const texto = normalizarEspacos(valor);

        const disponivel =
            texto.match(
                /(?:ESTOQUE\s+)?DISPON[IÍ]VEL\s*:\s*([+-]?\d[\d.,]*)/i
            )?.[1] || "";

        const saldoFarmacia =
            texto.match(
                /SALDO\s+(?:DA\s+)?FARM[AÁ]CIA\s*:\s*([+-]?\d[\d.,]*)/i
            )?.[1] || "";

        /*
         * Se qualquer indicador de estoque vier explicitamente zerado,
         * o produto não deve ser selecionado nem abrir o modal de item.
         *
         * Reconhece: 0, 0,00, 0.00, 0,000 e 0.000.
         */
        const semEstoque =
            ehValorCelkZero(disponivel) ||
            ehValorCelkZero(saldoFarmacia);

        return {
            semEstoque,
            disponivel,
            saldoFarmacia
        };
    }

    function ehValorCelkZero(valor) {
        const texto = String(valor || "").trim();

        if (!texto) {
            return false;
        }

        const digitos = texto.replace(/\D/g, "");

        return Boolean(digitos) && /^0+$/.test(digitos);
    }

    function limparPesquisaTokenInput(entrada) {
        definirValorNativo(entrada, "");
        dispararEvento(entrada, "input");
        dispararEventoTecladoAntigo(
            entrada,
            "keyup",
            8,
            "Backspace"
        );

        entrada.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "Escape",
                code: "Escape",
                bubbles: true,
                cancelable: true
            })
        );
        entrada.blur();
    }

    async function removerTokenExistente(wrapper) {
        const excluir = wrapper.querySelector(
            '[class*="token-input-delete-token"]'
        );

        if (!excluir) {
            return;
        }

        excluir.click();

        await aguardarCondicao(
            () =>
                !wrapper.querySelector(
                    'li[class*="token-input-token"] p'
                ),
            1500
        );
    }

    function gerarTermosPesquisaMedicamento(nome) {
        const original = normalizarEspacos(nome);

        /*
         * São permitidas somente variações de formatação do mesmo nome:
         * 600 MG <-> 600MG
         * 500 MG / ML <-> 500MG/ML
         *
         * Nunca reduzimos a pesquisa para apenas "DIPIRONA" ou removemos
         * concentração, forma farmacêutica, volume ou apresentação.
         */
        const compacto = original
            .replace(
                /(\d)\s+(MG|MCG|G|ML|UI|MUI|MEQ)\b/gi,
                "$1$2"
            )
            .replace(/\s*\/\s*/g, "/")
            .replace(/\s+/g, " ")
            .trim();

        /*
         * Se o nome da receita corresponder a um item do catálogo — mesmo
         * com erro de grafia — o nome oficial entra como PRIMEIRO termo de
         * busca. É o que faz "SIVASTATINA 20MG" encontrar o produto no
         * autocomplete do CELK. O nome original continua na lista como
         * alternativa, então nada é perdido se o casamento estiver errado.
         *
         * O casamento exige dose idêntica e candidato único; veja
         * localizarMedicamentoNoCatalogo.
         */
        const doCatalogo = localizarMedicamentoNoCatalogo(original);

        return [...new Set(
            [doCatalogo?.nome, compacto, original]
                .map(normalizarEspacos)
                .filter(Boolean)
        )];
    }

    async function executarPesquisaTokenInput(
        entrada,
        termo
    ) {
        entrada.style.removeProperty("display");
        entrada.focus();

        definirValorNativo(entrada, "");
        dispararEvento(entrada, "input");
        dispararEventoTecladoAntigo(
            entrada,
            "keyup",
            8,
            "Backspace"
        );

        await esperar(50);

        definirValorNativo(entrada, termo);
        dispararEvento(entrada, "input");

        const codigo = termo.length
            ? termo.toUpperCase().charCodeAt(
                  termo.length - 1
              )
            : 65;

        dispararEventoTecladoAntigo(
            entrada,
            "keydown",
            codigo,
            termo.slice(-1)
        );
        dispararEventoTecladoAntigo(
            entrada,
            "keyup",
            codigo,
            termo.slice(-1)
        );

        /*
         * O tokenInput antigo do CELK usa jQuery e costuma escutar keyup.
         * Este disparo complementa os eventos nativos do navegador.
         */
        if (typeof window.jQuery === "function") {
            try {
                const eventoJQuery = window.jQuery.Event(
                    "keyup",
                    {
                        keyCode: codigo,
                        which: codigo
                    }
                );

                window.jQuery(entrada)
                    .val(termo)
                    .trigger(eventoJQuery);
            } catch (erro) {
                console.warn(
                    "[CELK Preenchimento] Evento jQuery ignorado:",
                    erro
                );
            }
        }

        await esperar(420);
    }

    function dispararEventoTecladoAntigo(
        elemento,
        tipo,
        codigo,
        tecla
    ) {
        const evento = new KeyboardEvent(tipo, {
            key: tecla || "",
            code: tecla === " " ? "Space" : "",
            bubbles: true,
            cancelable: true
        });

        for (const propriedade of [
            "keyCode",
            "which",
            "charCode"
        ]) {
            try {
                Object.defineProperty(
                    evento,
                    propriedade,
                    {
                        configurable: true,
                        get: () => codigo
                    }
                );
            } catch (erro) {
                // Propriedade somente leitura em alguns navegadores.
            }
        }

        elemento.dispatchEvent(evento);
    }

    function localizarTokenSelecionado(
        wrapper,
        texto,
        opcoes = {}
    ) {
        const desejado = normalizarAutocompleteParaCampo(
            texto,
            opcoes
        );

        return [
            ...wrapper.querySelectorAll(
                'li[class*="token-input-token"] p'
            )
        ].find(item => {
            if (opcoes.ehMedicamento) {
                /*
                 * O token confirmado carrega o nome do CADASTRO, que pode ter
                 * tokens extras em relação ao da receita. Exigir equivalência
                 * estrita aqui faria a seleção correta ser dada como falha.
                 */
                return (
                    medicamentoEquivalente(
                        item.textContent,
                        texto
                    ) ||
                    apresentacaoCompativel(
                        item.textContent,
                        texto
                    )
                );
            }

            return (
                normalizarAutocompleteParaCampo(
                    item.textContent,
                    opcoes
                ) === desejado
            );
        }) || null;
    }

    async function aguardarCandidatoAutocomplete(
        textoOriginal,
        termoPesquisa,
        limiteMs,
        opcoes = {}
    ) {
        const desejado = normalizarAutocompleteParaCampo(
            textoOriginal,
            opcoes
        );
        const inicio = Date.now();

        while (Date.now() - inicio < limiteMs) {
            const candidatos = [
                ...document.querySelectorAll(
                    'div[class*="token-input-dropdown"] li, ' +
                    'ul[class*="token-input-dropdown"] li, ' +
                    '.token-input-dropdown-celk li'
                )
            ].filter(elemento => {
                const estilo = getComputedStyle(elemento);
                return (
                    estilo.display !== "none" &&
                    estilo.visibility !== "hidden" &&
                    (
                        elemento.offsetParent !== null ||
                        elemento.getClientRects().length > 0
                    )
                );
            });

            const exato = opcoes.ehMedicamento
                ? localizarCandidatoMedicamento(
                      candidatos,
                      textoOriginal
                  )
                : candidatos.find(
                      item =>
                          normalizarAutocompleteParaCampo(
                              item.textContent,
                              opcoes
                          ) === desejado
                  );

            if (exato) {
                return exato;
            }

            /*
             * Uma opção só é selecionada quando princípio ativo e
             * concentração coincidem integralmente. Apenas metadados de
             * estoque e a forma farmacêutica final são ignorados.
             */
            await esperar(100);
        }

        return null;
    }

    /*
     * Escolhe a apresentação do medicamento em duas etapas:
     *
     * 1. Coincidência integral, incluindo a forma farmacêutica. É o caso
     *    quando o PDF traz "OMEPRAZOL 20 MG CÁPSULA(S)" por extenso.
     * 2. Coincidência ignorando a forma farmacêutica final, que é o caso
     *    comum ("OMEPRAZOL 20 MG" na receita).
     *
     * Na etapa 2, se sobrar mais de uma apresentação distinta, nada é
     * selecionado: dispensar a forma errada é um erro clínico, então o
     * operador precisa decidir.
     */
    function localizarCandidatoMedicamento(candidatos, textoReceita) {
        const ativos = candidatos.filter(
            item => !produtoEstaInativo(item.textContent)
        );

        const integral = normalizarAutocomplete(
            extrairNomeProdutoDoResultado(textoReceita)
        );

        const exatoComForma = ativos.find(
            item =>
                normalizarAutocomplete(
                    extrairNomeProdutoDoResultado(item.textContent)
                ) === integral
        );

        if (exatoComForma) {
            return exatoComForma;
        }

        let equivalentes = ativos.filter(item =>
            medicamentoEquivalente(
                item.textContent,
                textoReceita
            )
        );

        /*
         * Nenhuma coincidência estrita: o cadastro do CELK provavelmente traz
         * tokens que a receita não tem ("CP", "SUBLINGUAL"). Cai para a
         * compatibilidade por princípio ativo + concentração.
         */
        if (!equivalentes.length) {
            equivalentes = ativos.filter(item =>
                apresentacaoCompativel(
                    item.textContent,
                    textoReceita
                )
            );
        }

        if (!equivalentes.length) {
            return null;
        }

        /*
         * Apresentações zeradas não podem ser dispensadas — costumam ser
         * cadastros antigos mantidos por histórico. Havendo qualquer opção
         * com saldo, ela decide sozinha e o empate desaparece.
         */
        const comSaldo = equivalentes.filter(
            item =>
                !extrairSituacaoEstoqueDoResultado(
                    item.textContent
                ).semEstoque
        );
        const finalistas = comSaldo.length ? comSaldo : equivalentes;

        if (finalistas.length === 1) {
            return finalistas[0];
        }

        /*
         * Ainda empatado: prefere quem consta do catálogo de fornecidos.
         */
        const noCatalogo = finalistas.filter(item =>
            Boolean(
                localizarMedicamentoNoCatalogo(
                    extrairNomeProdutoDoResultado(item.textContent)
                )
            )
        );
        const restantes = noCatalogo.length ? noCatalogo : finalistas;

        if (restantes.length === 1) {
            return restantes[0];
        }

        const apresentacoes = [
            ...new Set(
                restantes.map(item =>
                    normalizarEspacos(
                        extrairNomeProdutoDoResultado(
                            item.textContent
                        )
                    )
                )
            )
        ];

        if (apresentacoes.length > 1) {
            throw new Error(
                `Há mais de uma apresentação com saldo para “${textoReceita}”: ` +
                `${apresentacoes.join(" | ")}. ` +
                "Escolha a apresentação no campo do medicamento " +
                "e refaça o preenchimento."
            );
        }

        return restantes[0];
    }

    function obterApresentacoesVisiveisAutocomplete() {
        return [
            ...document.querySelectorAll(
                'div[class*="token-input-dropdown"] li, ' +
                'ul[class*="token-input-dropdown"] li, ' +
                '.token-input-dropdown-celk li'
            )
        ]
            .filter(elemento => {
                const estilo = getComputedStyle(elemento);

                return (
                    estilo.display !== "none" &&
                    estilo.visibility !== "hidden" &&
                    (
                        elemento.offsetParent !== null ||
                        elemento.getClientRects().length > 0
                    )
                );
            })
            .map(elemento =>
                extrairNomeProdutoDoResultado(
                    elemento.textContent
                )
            )
            .map(normalizarEspacos)
            .filter(Boolean)
            .filter(
                (valor, indice, lista) =>
                    lista.indexOf(valor) === indice
            )
            .slice(0, 8);
    }

    function clicarCandidatoAutocomplete(candidato) {
        for (const tipo of [
            "mousedown",
            "mouseup",
            "click"
        ]) {
            candidato.dispatchEvent(
                new MouseEvent(tipo, {
                    bubbles: true,
                    cancelable: true,
                    view: window
                })
            );
        }
    }

    function normalizarAutocompleteParaCampo(
        valor,
        opcoes = {}
    ) {
        if (opcoes.ehMedicamento) {
            return normalizarMedicamentoParaComparacao(valor);
        }

        /*
         * Unidades e profissionais podem aparecer acompanhados de dados
         * informativos no dropdown:
         *
         * FARMACIA DISTRITAL BOA VISTA
         * Fantasia: MUNICIPIO DE CRICIUMA
         * Cnes: 0531650 | Telefone: ...
         *
         * Para esses campos, somente os metadados posteriores são removidos.
         * O nome principal continua precisando coincidir integralmente.
         */
        let texto = normalizarEspacos(valor);

        texto = texto
            .replace(
                /\s+(?:FANTASIA|CNES|TELEFONE|FONE|CONSELHO|REGISTRO|MATR[IÍ]CULA|ESPECIALIDADE|CRM|CRO|COREN|CRF|CPF|CNS)\s*:.*$/i,
                ""
            )
            .replace(/\s+\|.*$/, "")
            .trim();

        return normalizarAutocomplete(texto);
    }

    function extrairNomeProdutoDoResultado(valor) {
        let texto = normalizarEspacos(valor);

        /*
         * O dropdown do CELK agrega informações que não fazem parte do
         * nome cadastrado do produto:
         *
         * IBUPROFENO 600MG COMPRIMIDO(S)
         * Estoque Disponível: 7742
         * Saldo Farmácia: 7742
         */
        texto = texto
            .replace(
                /\s*(?:\||\n|\r)+\s*(?:ESTOQUE\s+DISPON[IÍ]VEL|SALDO\s+(?:DA\s+)?FARM[AÁ]CIA|ESTOQUE|SALDO)\s*:.*$/i,
                ""
            )
            .replace(
                /\s+(?:ESTOQUE\s+DISPON[IÍ]VEL|SALDO\s+(?:DA\s+)?FARM[AÁ]CIA)\s*:.*$/i,
                ""
            )
            .trim();

        return texto;
    }

    /*
     * Formas farmacêuticas que o cadastro do CELK acrescenta ao fim do nome
     * e que os PDFs de receita normalmente não trazem:
     *
     * receita:  OMEPRAZOL 20 MG
     * cadastro: OMEPRAZOL 20 MG CÁPSULA(S)
     *
     * Já normalizadas (sem acento, sem pontuação, em maiúsculas), com o
     * "(S)" do plural virando um "S" no fim.
     */
    const FORMAS_FARMACEUTICAS_FINAIS = [
        "COMPRIMIDO",
        "COMPRIMIDOREVESTIDO",
        "CAPSULA",
        "DRAGEA",
        "FRASCO",
        "AMPOLA",
        "BISNAGA",
        "TUBO",
        "SACHE",
        "ENVELOPE",
        "SUPOSITORIO",
        "OVULO",
        "ADESIVO",
        "SERINGA",
        "CARPULE",
        "UNIDADE",
        "DOSE",
        "CAIXA"
    ];

    const EXPRESSAO_FORMA_FINAL = new RegExp(
        `(?:${FORMAS_FARMACEUTICAS_FINAIS.join("|")})S?S?$`
    );

    /*
     * Produtos que o cadastro mantém apenas por histórico. Nunca devem ser
     * selecionados automaticamente.
     */
    const EXPRESSAO_PRODUTO_INATIVO =
        /^Z{2,}|INATIVO|EXCLUIDO|DESCONTINUADO|NAOUTILIZAR/;

    function normalizarMedicamentoParaComparacao(valor) {
        const produto = extrairNomeProdutoDoResultado(valor);

        /*
         * Concentração, volume, via e princípio ativo continuam sendo
         * exigidos por inteiro. Só a forma farmacêutica final é dispensada
         * da comparação — e, quando duas apresentações ficam iguais depois
         * disso, o preenchimento para e pede a escolha manual em vez de
         * adivinhar (ver localizarCandidatoMedicamento).
         */
        return normalizarAutocomplete(produto).replace(
            EXPRESSAO_FORMA_FINAL,
            ""
        );
    }

    function produtoEstaInativo(valor) {
        return EXPRESSAO_PRODUTO_INATIVO.test(
            normalizarAutocomplete(
                extrairNomeProdutoDoResultado(valor)
            )
        );
    }

    function medicamentoEquivalente(
        valorResultado,
        valorReceita
    ) {
        return (
            normalizarMedicamentoParaComparacao(
                valorResultado
            ) ===
            normalizarMedicamentoParaComparacao(
                valorReceita
            )
        );
    }

    /*
     * medicamentoEquivalente exige igualdade integral depois de remover UMA
     * forma farmacêutica final. Isso reprova cadastros do CELK que carregam
     * tokens extras no meio ou no fim do nome:
     *
     *   receita:  ONDANSETRONA 4 MG
     *   cadastro: ONDANSETRONA 4MG CP COMPRIMIDO(S)
     *   cadastro: ONDANSETRONA 4 MG COMPRIMIDO COMPRIMIDO(S) SUBLINGUAL
     *
     * Aqui a exigência é outra, e mais direta: princípio ativo idêntico e
     * concentração idêntica. O resto do nome é do cadastro, não da receita.
     *
     * A dose NUNCA é ignorada — se a receita informa a concentração, ela tem
     * de bater. Dispensar 4 MG no lugar de 8 MG seria erro clínico.
     */
    function apresentacaoCompativel(valorResultado, valorReceita) {
        const doResultado = separarPrincipioEDose(
            normalizarNomeMedicamentoCatalogo(
                extrairNomeProdutoDoResultado(valorResultado)
            )
        );
        const daReceita = separarPrincipioEDose(
            normalizarNomeMedicamentoCatalogo(valorReceita)
        );

        if (
            !doResultado.principio ||
            !daReceita.principio ||
            doResultado.principio !== daReceita.principio
        ) {
            return false;
        }

        return daReceita.dose
            ? doResultado.dose === daReceita.dose
            : true;
    }

    /*
     * Apresentações do catálogo de fornecidos compatíveis com o nome da
     * receita, da mais para a menos provável. Alimenta a lista de sugestões
     * do campo de medicamento na janela de revisão.
     */
    function sugerirApresentacoesDoCatalogo(nome) {
        const normalizado = normalizarNomeMedicamentoCatalogo(nome);

        if (!normalizado) {
            return [];
        }

        const alvo = separarPrincipioEDose(normalizado);

        if (!alvo.principio) {
            return [];
        }

        const limite = limiteDeErroDeGrafia(alvo.principio);

        const pontuar = item => {
            const mesmoPrincipio = item.principio === alvo.principio;
            const parecido =
                !mesmoPrincipio &&
                limite > 0 &&
                distanciaDeEdicao(
                    item.principio,
                    alvo.principio,
                    limite
                ) <= limite;

            if (!mesmoPrincipio && !parecido) {
                return -1;
            }

            /* Mesma dose vale mais do que só o mesmo princípio. */
            const mesmaDose = Boolean(alvo.dose) && item.dose === alvo.dose;

            return (mesmoPrincipio ? 2 : 0) + (mesmaDose ? 4 : 0);
        };

        return obterIndiceCatalogo()
            .map(item => ({ item, pontos: pontuar(item) }))
            .filter(entrada => entrada.pontos >= 0)
            .sort(
                (a, b) =>
                    b.pontos - a.pontos ||
                    a.item.nome.localeCompare(b.item.nome)
            )
            .map(entrada => entrada.item.nome);
    }

    function normalizarAutocomplete(valor) {
        return normalizarEspacos(valor)
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(
                /^\s*\(\s*\d+\s*\)\s*/,
                ""
            )
            .replace(/[^A-Z0-9%]+/gi, "")
            .toUpperCase();
    }

    function obterLinhasReais(corpo) {
        return [...corpo.querySelectorAll(":scope > tr")].filter(
            linha =>
                !linha.querySelector(".dataTables_empty") &&
                linha.querySelectorAll("td").length > 1
        );
    }

    async function aguardarNovaLinha(corpoInicial, quantidadeAntes, limiteMs) {
        const inicio = Date.now();

        while (Date.now() - inicio < limiteMs) {
            /*
             * O Wicket pode substituir completamente o tbody ao adicionar
             * o item; por isso o seletor é consultado novamente.
             */
            const corpoAtual =
                document.querySelector(SELETOR_CORPO_ITENS) ||
                corpoInicial;
            const linhas = obterLinhasReais(corpoAtual);

            if (linhas.length > quantidadeAntes) {
                return linhas[linhas.length - 1];
            }

            await esperar(100);
        }

        throw new Error(
            "O CELK não adicionou o medicamento à tabela dentro do tempo esperado."
        );
    }

    function selecionarTipoReceita(
        select,
        texto,
        codigo
    ) {
        let opcao = null;

        if (codigo) {
            opcao = [...select.options].find(
                item => String(item.value) === String(codigo)
            );
        }

        if (!opcao) {
            const desejado = normalizar(texto);
            opcao = [...select.options].find(
                item =>
                    normalizar(item.textContent) === desejado
            );
        }

        if (!opcao) {
            throw new Error(
                `O tipo de receita “${texto}” não existe no formulário.`
            );
        }

        select.value = opcao.value;
        dispararEvento(select, "input");
        dispararEvento(select, "change");
    }

    function definirValorCampo(campo, valor) {
        definirValorNativo(campo, valor);
        dispararEvento(campo, "input");
        dispararEvento(campo, "change");
        dispararEvento(campo, "blur");
    }

    function definirValorNativo(campo, valor) {
        const prototipo =
            campo instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : campo instanceof HTMLSelectElement
                  ? HTMLSelectElement.prototype
                  : HTMLInputElement.prototype;

        const descritor = Object.getOwnPropertyDescriptor(
            prototipo,
            "value"
        );

        if (descritor?.set) {
            descritor.set.call(campo, valor);
        } else {
            campo.value = valor;
        }
    }

    function dispararEvento(elemento, tipo) {
        elemento.dispatchEvent(
            new Event(tipo, {
                bubbles: true,
                cancelable: true
            })
        );
    }

    function dispararTecla(elemento, tecla) {
        for (const tipo of ["keydown", "keypress", "keyup"]) {
            elemento.dispatchEvent(
                new KeyboardEvent(tipo, {
                    key: tecla,
                    code: tecla === " " ? "Space" : tecla,
                    bubbles: true,
                    cancelable: true
                })
            );
        }
    }

    function validarPacienteAntesDePreencher(referencia) {
        const atual = obterPacienteAtual();
        const comparacao = compararPacientes(atual, referencia);

        if (!comparacao.compativel) {
            throw new Error(
                `Paciente divergente. ${comparacao.mensagem}`
            );
        }
    }

    function compararPacientes(atual, referencia) {
        const idAtual = String(atual.id || "").trim();
        const idReferencia = String(referencia.id || "").trim();
        const nomeAtual = normalizar(atual.nome);
        const nomeReferencia = normalizar(referencia.nome);

        if (idAtual && idReferencia) {
            const compativel = idAtual === idReferencia;

            return {
                compativel,
                mensagem: compativel
                    ? `${atual.nome || referencia.nome}`
                    : `atual: ${atual.nome || idAtual}; receita: ${referencia.nome || idReferencia}`
            };
        }

        if (nomeAtual && nomeReferencia) {
            const compativel = nomeAtual === nomeReferencia;

            return {
                compativel,
                mensagem: compativel
                    ? `${atual.nome || referencia.nome}`
                    : `atual: ${atual.nome || "não identificado"}; receita: ${referencia.nome || "não identificado"}`
            };
        }

        return {
            compativel: false,
            mensagem:
                "não foi possível confirmar o paciente selecionado."
        };
    }

    function obterPacienteAtual() {
        const id = document.querySelector(SELETOR_PACIENTE_ID)?.value || "";
        const nomeToken =
            document.querySelector(SELETOR_PACIENTE_TOKEN)?.textContent ||
            "";

        return {
            id: String(id).trim(),
            nome: normalizarEspacos(
                nomeToken.replace(/^\s*\(\d+\)\s*/, "")
            )
        };
    }

    function montarOpcoesTipoReceita(tipoAtual) {
        const atual = normalizar(tipoAtual);

        const vazio = '<option value=""></option>';
        const opcoes = TIPOS_RECEITA.map(item => {
            const selecionado =
                normalizar(item.texto) === atual
                    ? " selected"
                    : "";

            return (
                `<option value="${escapeAtributo(
                    item.valor
                )}"${selecionado}>` +
                `${escapeHtml(item.texto)}</option>`
            );
        }).join("");

        return vazio + opcoes;
    }

    function mostrarStatusEditor(fundo, mensagem, erro) {
        const status = fundo?.querySelector?.("[data-status]");

        if (!status || !fundo?.isConnected) {
            mostrarAvisoPagina(mensagem, erro);
            return;
        }

        status.textContent = mensagem;
        status.classList.toggle("tm-celk-status-erro", Boolean(erro));
    }

    function mostrarAvisoPagina(mensagem, erro) {
        document.getElementById(ID_AVISO)?.remove();

        const aviso = document.createElement("div");
        aviso.id = ID_AVISO;
        aviso.textContent = mensagem;

        Object.assign(aviso.style, {
            position: "fixed",
            right: "16px",
            bottom: "16px",
            zIndex: "2147483647",
            maxWidth: "420px",
            padding: "9px 12px",
            border: `1px solid ${erro ? "#b71c1c" : "#1b5e20"}`,
            borderRadius: "5px",
            background: erro ? "#ffebee" : "#e8f5e9",
            color: erro ? "#b71c1c" : "#1b5e20",
            fontWeight: "bold",
            boxShadow: "0 3px 14px rgba(0,0,0,.28)",
            whiteSpace: "pre-line"
        });

        document.body.appendChild(aviso);
        setTimeout(() => aviso.remove(), 10000);
    }

    function instalarEstilos() {
        if (document.getElementById(ID_ESTILOS)) {
            return;
        }

        const estilo = document.createElement("style");
        estilo.id = ID_ESTILOS;
        estilo.textContent = `
            /* ---------------------------------------------------------- */
            /* Estrutura: cabeçalho fixo, corpo rolável e rodapé de ações  */
            /* ---------------------------------------------------------- */

            .tm-celk-editor-fundo {
                --tm-borda: #dde3ea;
                --tm-borda-forte: #b9c3cf;
                --tm-texto: #1f2a37;
                --tm-texto-fraco: #667085;
                --tm-fundo-suave: #f6f8fb;
                --tm-azul: #1976d2;
                --tm-verde: #2e7d32;
                --tm-verde-escuro: #1b5e20;
                --tm-vermelho: #c62828;
                --tm-vermelho-escuro: #a1201b;

                position: fixed;
                inset: 0;
                z-index: 1000001;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 10px;
                background: rgba(15, 23, 42, .55);
                font-family: "Segoe UI", Roboto, Arial, sans-serif;
            }

            .tm-celk-editor-caixa {
                display: flex;
                flex-direction: column;
                width: min(700px, 96vw);
                max-height: min(92vh, 640px);
                box-sizing: border-box;
                overflow: hidden;
                border: 1px solid var(--tm-borda-forte);
                border-radius: 8px;
                background: #fff;
                color: var(--tm-texto);
                font-size: 9px;
                line-height: 1.28;
                text-align: left;
                box-shadow: 0 14px 40px rgba(15, 23, 42, .34);
            }

            .tm-celk-editor-caixa :focus-visible {
                outline: 2px solid #8ec0f4;
                outline-offset: 1px;
            }

            /*
             * O CELK aplica texto branco com sombra em faixas de cabeçalho.
             * A janela usa <div> em vez de <header>/<footer> justamente para
             * escapar dessas regras por tag; a limpeza abaixo cobre o que
             * ainda venha de seletores mais específicos da página.
             */
            .tm-celk-editor-caixa,
            .tm-celk-editor-caixa * {
                text-shadow: none !important;
            }

            /* Cabeçalho ------------------------------------------------- */

            .tm-celk-cabecalho {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto auto;
                align-items: center;
                gap: 8px;
                padding: 4px 7px;
                border-bottom: 1px solid var(--tm-borda);
                background: linear-gradient(180deg, #fcfdff, #f1f5fa);
            }

            .tm-celk-cabecalho-texto {
                min-width: 0;
            }

            .tm-celk-editor-caixa h2 {
                margin: 0;
                color: var(--tm-texto);
                font-size: 11px;
                font-weight: 700;
                line-height: 1.2;
                text-align: left;
            }

            /*
             * O texto do paciente usa a cor padrão da janela: a situação é
             * indicada pelo ponto colorido e pelo fundo do selo, não pela
             * cor da fonte.
             */
            .tm-celk-paciente,
            .tm-celk-paciente .tm-celk-paciente-rotulo,
            .tm-celk-paciente .tm-celk-paciente-valor {
                color: var(--tm-texto) !important;
            }

            .tm-celk-paciente {
                display: flex;
                align-items: center;
                gap: 5px;
                max-width: 320px;
                min-width: 0;
                padding: 2px 8px;
                border: 1px solid transparent;
                border-radius: 999px;
                font-size: 9px;
            }

            .tm-celk-paciente::before {
                content: "";
                flex: none;
                width: 6px;
                height: 6px;
                border-radius: 50%;
            }

            .tm-celk-paciente-rotulo {
                flex: none;
                font-weight: 700;
            }

            .tm-celk-paciente-valor {
                overflow: hidden;
                white-space: nowrap;
                text-overflow: ellipsis;
            }

            .tm-celk-paciente-ok {
                border-color: #a5d6a7;
                background: #e8f5e9;
            }

            .tm-celk-paciente-ok::before {
                background: var(--tm-verde);
            }

            .tm-celk-paciente-erro {
                border-color: #ef9a9a;
                background: #ffebee;
            }

            .tm-celk-paciente-erro::before {
                background: var(--tm-vermelho);
            }

            .tm-celk-fechar {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 18px;
                height: 18px;
                padding: 0;
                border: 1px solid transparent;
                border-radius: 4px;
                background: transparent;
                color: var(--tm-texto-fraco);
                font-size: 14px;
                line-height: 1;
                cursor: pointer;
            }

            .tm-celk-fechar:hover {
                border-color: var(--tm-borda);
                background: #e8edf4;
                color: var(--tm-texto);
            }

            /* Corpo ----------------------------------------------------- */

            .tm-celk-corpo {
                display: flex;
                flex-direction: column;
                gap: 8px;
                padding: 6px 7px;
                overflow-y: auto;
                overscroll-behavior: contain;
            }

            .tm-celk-secao-barra {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                margin: 0 0 3px;
            }

            .tm-celk-secao-titulo {
                display: flex;
                align-items: center;
                gap: 5px;
                margin: 0;
                color: var(--tm-texto-fraco);
                font-size: 8px;
                font-weight: 700;
                letter-spacing: .6px;
                text-transform: uppercase;
            }

            .tm-celk-contador {
                padding: 0 5px;
                border-radius: 999px;
                background: #e5ecf5;
                color: #35485c !important;
                font-size: 8px;
                font-weight: 700;
                letter-spacing: 0;
            }

            /* Campos ---------------------------------------------------- */

            .tm-celk-editor-grade {
                display: grid;
                grid-template-columns: repeat(6, minmax(0, 1fr));
                gap: 4px 6px;
            }

            .tm-celk-campo-profissional,
            .tm-celk-campo-unidade {
                grid-column: span 3;
            }

            .tm-celk-campo-tipo,
            .tm-celk-campo-data,
            .tm-celk-campo-validador {
                grid-column: span 2;
            }

            .tm-celk-editor-caixa label {
                display: flex;
                flex-direction: column;
                gap: 1px;
                min-width: 0;
                margin: 0;
            }

            /*
             * A cor leva !important porque as regras do CELK que atingem
             * <span> são declaradas com !important e venceriam por prioridade
             * mesmo tendo especificidade menor.
             */
            .tm-celk-editor-caixa label > span {
                color: var(--tm-texto-fraco) !important;
                font-size: 8px;
                font-weight: 700;
                letter-spacing: .3px;
                line-height: 1.2;
                text-transform: uppercase;
            }

            .tm-celk-editor-caixa input,
            .tm-celk-editor-caixa select {
                width: 100%;
                min-height: 20px;
                box-sizing: border-box;
                margin: 0;
                padding: 2px 5px;
                border: 1px solid var(--tm-borda-forte);
                border-radius: 4px;
                background: #fff;
                color: var(--tm-texto);
                font-family: inherit;
                font-size: 9.5px;
            }

            /* Campo numérico com setas de ajuste ------------------------ */

            .tm-celk-numero-campo {
                display: flex;
                align-items: stretch;
                gap: 1px;
                min-width: 0;
            }

            .tm-celk-numero-campo input {
                flex: 1 1 auto;
                min-width: 0;
            }

            .tm-celk-passos {
                display: flex;
                flex: none;
                flex-direction: column;
                width: 11px;
            }

            .tm-celk-passos button {
                display: flex;
                flex: 1 1 50%;
                align-items: center;
                justify-content: center;
                width: 11px;
                min-height: 0;
                padding: 0;
                border: 1px solid var(--tm-borda-forte);
                background: #fff;
                color: var(--tm-texto-fraco);
                font-family: inherit;
                font-size: 5px;
                line-height: 1;
                cursor: pointer;
            }

            .tm-celk-passos button:first-child {
                border-bottom: 0;
                border-radius: 4px 4px 0 0;
            }

            .tm-celk-passos button:last-child {
                border-radius: 0 0 4px 4px;
            }

            .tm-celk-passos button:hover {
                border-color: var(--tm-azul);
                background: #eaf3fd;
                color: var(--tm-azul);
            }

            .tm-celk-editor-caixa input:focus,
            .tm-celk-editor-caixa select:focus {
                border-color: var(--tm-azul);
            }

            .tm-celk-editor-caixa input::placeholder {
                color: #98a2b3;
            }

            /* Medicamentos ---------------------------------------------- */

            .tm-celk-medicamentos-editor {
                display: flex;
                flex-direction: column;
                gap: 3px;
            }

            .tm-celk-medicamento-linha {
                display: grid;
                grid-template-columns: 16px minmax(0, 1fr) auto 20px;
                gap: 3px 6px;
                align-items: end;
                padding: 4px 6px;
                border: 1px solid var(--tm-borda);
                border-left: 3px solid #cbd5e1;
                border-radius: 6px;
                background: var(--tm-fundo-suave);
            }

            .tm-celk-medicamento-linha:focus-within {
                border-left-color: var(--tm-azul);
                background: #fff;
            }

            .tm-celk-linha-bloqueada {
                border-left-color: var(--tm-vermelho);
                background: #fff7f6;
            }

            .tm-celk-numero {
                display: flex;
                align-items: center;
                justify-content: center;
                align-self: center;
                width: 15px;
                height: 15px;
                border-radius: 50%;
                background: #dde5ef;
                color: #35485c;
                font-size: 8px;
                font-weight: 700;
            }

            .tm-celk-linha-bloqueada .tm-celk-numero {
                background: #f7d4d1;
                color: var(--tm-vermelho-escuro);
            }

            .tm-celk-campo-nome input {
                text-overflow: ellipsis;
            }

            .tm-celk-fora-do-catalogo {
                margin: 0 0 8px;
                padding: 6px 9px;
                border: 1px solid #e0c07a;
                border-left: 3px solid #c8901f;
                border-radius: 3px;
                background: #fdf6e6;
                color: #6b4c07;
                font-size: 11px;
                line-height: 1.35;
            }

            .tm-celk-nome-ajustado {
                display: block;
                margin-top: 2px;
                overflow: hidden;
                color: #7a5200;
                font-size: 10px;
                line-height: 1.2;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .tm-celk-uso-compacto {
                display: grid;
                grid-template-columns: 52px 76px 68px;
                gap: 5px;
                align-items: end;
                min-width: 0;
            }

            .tm-celk-campo-frequencia input,
            .tm-celk-campo-total input {
                text-align: center;
                font-weight: 700;
            }

            .tm-celk-remover {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 20px;
                height: 20px;
                padding: 0;
                border: 1px solid #e6c3c1;
                border-radius: 4px;
                background: #fff;
                color: var(--tm-vermelho-escuro);
                font-size: 13px;
                line-height: 1;
                cursor: pointer;
            }

            .tm-celk-remover:hover {
                border-color: var(--tm-vermelho);
                background: #fdecea;
            }

            .tm-celk-limite-ajustado {
                grid-column: 2 / -1;
                margin: 0;
                padding: 2px 6px;
                border: 1px solid #f0d59a;
                border-radius: 4px;
                background: #fdf6e3;
                color: #8a5a00 !important;
                font-size: 8.5px;
                line-height: 1.25;
            }


            .tm-celk-medicamento-bloqueado {
                grid-column: 2 / -1;
                margin: 0;
                padding: 2px 6px;
                border: 1px solid #f2b8b5;
                border-radius: 4px;
                background: #fdecea;
                color: var(--tm-vermelho-escuro);
                font-size: 8.5px;
                line-height: 1.25;
            }

            .tm-celk-liberar-antecipado {
                margin-left: 6px;
                padding: 0 6px !important;
                border: 1px solid var(--tm-vermelho-escuro) !important;
                border-radius: 3px !important;
                background: #fff !important;
                color: var(--tm-vermelho-escuro) !important;
                font-size: 8.5px !important;
                line-height: 1.5 !important;
                cursor: pointer;
            }

            .tm-celk-liberar-antecipado:hover {
                background: var(--tm-vermelho-escuro) !important;
                color: #fff !important;
            }

            .tm-celk-liberado-antecipado {
                grid-column: 2 / -1;
                margin: 0;
                padding: 2px 6px;
                border: 1px solid #f0d59a;
                border-radius: 4px;
                background: #fdf6e3;
                color: #8a5a00 !important;
                font-size: 8.5px;
                line-height: 1.25;
            }

            .tm-celk-busca-med {
                position: fixed;
                z-index: 2147483647;
                max-height: 260px;
                overflow-y: auto;
                border: 1px solid var(--tm-borda-forte);
                border-radius: 4px;
                background: #fff;
                box-shadow: 0 6px 18px rgba(0, 0, 0, .18);
                font-size: 12px;
                color: #1f2933;
            }

            .tm-celk-busca-med[hidden] {
                display: none !important;
            }

            .tm-celk-busca-item {
                display: flex;
                justify-content: space-between;
                gap: 10px;
                padding: 5px 8px;
                cursor: pointer;
                border-bottom: 1px solid #eef1f4;
            }

            .tm-celk-busca-item.tm-celk-busca-ativo,
            .tm-celk-busca-item:hover {
                background: #e8f1fb;
            }

            .tm-celk-busca-nome {
                font-weight: 600;
            }

            .tm-celk-busca-estoque {
                flex: none;
                color: #52606d;
                font-size: 11px;
            }

            .tm-celk-busca-sem .tm-celk-busca-nome,
            .tm-celk-busca-sem .tm-celk-busca-estoque {
                color: #a1201b;
                font-weight: 400;
            }

            .tm-celk-busca-vazia,
            .tm-celk-busca-rodape {
                padding: 6px 8px;
                color: #52606d;
                font-size: 11px;
            }

            .tm-celk-adicionar-medicamento {
                padding: 2px 8px;
                border: 1px solid var(--tm-borda-forte);
                border-radius: 4px;
                background: #fff;
                color: var(--tm-texto);
                font-family: inherit;
                font-size: 8.5px;
                font-weight: 600;
                cursor: pointer;
            }

            .tm-celk-adicionar-medicamento:hover {
                border-color: var(--tm-azul);
                background: #eef5fd;
                color: #10508f;
            }

            .tm-celk-lista-vazia {
                margin: 0;
                padding: 8px;
                border: 1px dashed var(--tm-borda-forte);
                border-radius: 5px;
                color: var(--tm-texto-fraco);
                font-size: 8.5px;
                text-align: center;
            }

            .tm-celk-lista-vazia[hidden] {
                display: none;
            }

            /* Rodapé ---------------------------------------------------- */

            .tm-celk-rodape {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto;
                align-items: center;
                gap: 8px;
                padding: 5px 7px;
                border-top: 1px solid var(--tm-borda);
                background: #f7f9fc;
            }

            .tm-celk-status-editor {
                min-height: 12px;
                color: var(--tm-verde-escuro);
                font-size: 8.5px;
                font-weight: 600;
            }

            .tm-celk-status-erro {
                color: #b71c1c;
            }

            .tm-celk-editor-acoes {
                display: flex;
                align-items: center;
                justify-content: flex-end;
                gap: 6px;
            }

            .tm-celk-editor-acoes button {
                min-height: 22px;
                margin: 0;
                padding: 3px 11px;
                border-radius: 4px;
                font-family: inherit;
                font-size: 9.5px;
                cursor: pointer;
            }

            .tm-celk-cancelar {
                border: 1px solid var(--tm-borda-forte);
                background: #fff;
                color: var(--tm-texto);
            }

            .tm-celk-cancelar:hover {
                background: #eef1f6;
            }

            .tm-celk-dispensar {
                border: 1px solid var(--tm-verde-escuro);
                background: var(--tm-verde);
                color: #fff;
                font-weight: 700;
            }

            .tm-celk-dispensar:hover:not(:disabled) {
                background: #276b2b;
            }

            .tm-celk-dispensar:disabled {
                border-color: #b6bcc4;
                background: #c3c9d1;
                cursor: not-allowed;
            }

            /* Telas estreitas ------------------------------------------- */

            @media (max-width: 760px) {
                .tm-celk-editor-fundo {
                    padding: 6px;
                }

                .tm-celk-editor-caixa {
                    width: 100%;
                    max-height: 94vh;
                }

                .tm-celk-cabecalho {
                    grid-template-columns: minmax(0, 1fr) auto;
                }

                .tm-celk-paciente {
                    grid-row: 2;
                    grid-column: 1 / -1;
                    max-width: 100%;
                }

                .tm-celk-editor-grade {
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                }

                .tm-celk-campo-profissional,
                .tm-celk-campo-unidade {
                    grid-column: span 2;
                }

                .tm-celk-campo-tipo,
                .tm-celk-campo-data,
                .tm-celk-campo-validador {
                    grid-column: span 1;
                }

                .tm-celk-medicamento-linha {
                    grid-template-columns: 16px minmax(0, 1fr) 20px;
                }

                .tm-celk-uso-compacto {
                    grid-column: 2 / 3;
                    grid-template-columns: 52px minmax(0, 1fr) 68px;
                }

                .tm-celk-remover {
                    grid-column: 3;
                    grid-row: 1;
                }

                .tm-celk-rodape {
                    grid-template-columns: 1fr;
                }
            }
        `;

        document.head.appendChild(estilo);
        adotarFolhaDeEstilo(estilo.textContent);
    }

    function limparRegistroProfissional(valor) {
        return normalizarEspacos(
            String(valor || "")
                .replace(
                    /\s+(?:CRM|CREM|CRO|COREN|CRF)[A-Z-]*\s*[:.-]?\s*\d+\b.*$/i,
                    ""
                )
                .replace(/\s*\(\d+\)\s*$/, "")
                .replace(/^[\s:;-]+|[\s:;-]+$/g, "")
        );
    }

    function converterDataBrasileira(valor) {
        const correspondencia = String(valor || "").match(
            /^(\d{2})\/(\d{2})\/(\d{4})$/
        );

        if (!correspondencia) {
            return null;
        }

        return new Date(
            Number(correspondencia[3]),
            Number(correspondencia[2]) - 1,
            Number(correspondencia[1])
        );
    }

    function dataProximaDispensacaoEhFutura(valor) {
        const data = converterDataBrasileira(
            normalizarEspacos(valor)
        );

        if (!data) {
            return false;
        }

        const hoje = new Date();
        hoje.setHours(0, 0, 0, 0);
        data.setHours(0, 0, 0, 0);

        return data > hoje;
    }

    function extrairData(dataHora) {
        return String(dataHora || "").match(
            /\b\d{2}\/\d{2}\/\d{4}\b/
        )?.[0] || "";
    }

    function normalizar(valor) {
        return normalizarEspacos(valor)
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toUpperCase();
    }

    function normalizarEspacos(valor) {
        return String(valor || "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function escapeHtml(valor) {
        return String(valor ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function escapeAtributo(valor) {
        return escapeHtml(valor);
    }

    function clonar(valor) {
        return JSON.parse(JSON.stringify(valor || {}));
    }

    function lerJSONLocalStorage(chave) {
        try {
            const valor = localStorage.getItem(chave);
            return valor ? JSON.parse(valor) : null;
        } catch (erro) {
            return null;
        }
    }

    function esperar(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async function aguardarCondicao(teste, limiteMs) {
        const inicio = Date.now();

        while (Date.now() - inicio < limiteMs) {
            let resultado = null;

            try {
                resultado = teste();
            } catch (erro) {
                resultado = null;
            }

            if (resultado) {
                return resultado;
            }

            await esperar(100);
        }

        return null;
    }
    /*
     * O CSP do Celk barra <style> inserido pela página. Uma folha criada
     * pelo CSSOM (adoptedStyleSheets) não passa por essa regra, então o
     * visual é aplicado pelos dois caminhos: vale o que o navegador aceitar.
     */
    function adotarFolhaDeEstilo(css) {
        try {
            const folha = new CSSStyleSheet();
            folha.replaceSync(String(css || ""));
            document.adoptedStyleSheets = [
                ...document.adoptedStyleSheets,
                folha
            ];
        } catch (erro) {
            console.warn("[CELK TM] Folha de estilo não aplicada:", erro);
        }
    }

})();
