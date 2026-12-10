// ==UserScript==
// @name         CELK — Importar Receitas
// @namespace    celk.receitas.prontuario
// @version      1.9.0
// @description  Consulta o histórico em segundo plano, marca medicamentos já dispensados e fecha o modal automaticamente.
// @match        https://criciuma.celk.com.br/materiais/dispensacao/*
// @match        https://criciuma.celk.com.br/gem/page*
// @run-at       document-start
// @require      https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js
// @grant        none
// @inject-into  page
// ==/UserScript==

(function () {
    "use strict";

    const PREFIXO_JANELA_AUXILIAR = "tm_celk_receitas_iframe_";
    const CHAVE_RESULTADO = "tm_celk_receitas_resultado_v143";
    const CHAVE_ESTADO_AUXILIAR = "tm_celk_receitas_estado_v143";
    const CANAL_RESULTADO = "tm_celk_receitas_canal_v143";

    const SELETOR_BOTAO_PRONTUARIO =
        'input[wicketpath="form_identificacao_btnProntuarioPaciente"]';
    const SELETOR_BOTAO_REGISTRAR_ATENDIMENTO =
        'input[wicketpath="form_identificacao_btnRegistrarAtendimento"]';
    const SELETOR_BOTAO_HISTORICO_DISPENSACOES =
        'input[wicketpath="form_identificacao_btnHistoricoDispensacoes"]';
    const SELETOR_PACIENTE_ID =
        'input[wicketpath="form_identificacao_usuarioCadsusDestino_descricao_textField"]';
    const SELETOR_PACIENTE_TOKEN =
        '[wicketpath="form_identificacao_usuarioCadsusDestino_descricao"] li[class*="token-input-token"] p';

    const ID_BOTAO = "tm-celk-carregar-receitas";
    const ID_PAINEL = "tm-celk-painel-receitas";
    const ID_MODAL = "tm-celk-modal-receita";
    const CLASSE_CONSULTANDO_HISTORICO =
        "tm-celk-consultando-historico";
    const CHAVE_RECEITA_EDICAO = "tm_celk_receita_edicao_v1";
    const EVENTO_EDITAR_RECEITA = "celk:editar-receita";

    const TEMPO_CAPTURA_MS = 5000;
    const TEMPO_RESPOSTA_MS = 45000;
    const TEMPO_ETAPA_AUXILIAR_MS = 7000;

    /*
     * Silêncio máximo do contexto auxiliar. Ele publica progresso a cada
     * etapa; se nada chegar dentro deste prazo, o iframe é considerado
     * travado e a importação é encerrada sem esperar o limite total.
     */
    const TEMPO_INATIVIDADE_IFRAME_MS = 15000;

    /*
     * Depois do clique, apenas a requisição que carrega o prontuário deve
     * ser desviada. Se nenhuma requisição reconhecível aparecer dentro
     * desta janela, a primeira seguinte é aceita como último recurso —
     * assim uma mudança de nomenclatura no CELK não quebra a importação.
     */
    const TEMPO_TOLERANCIA_MARCADOR_MS = 1500;
    const INTERVALO_WATCHDOG_IFRAME_MS = 500;
    const MAX_EXPANSOES = 60;
    const TEMPO_RELATORIO_PDF_MS = 3500;
    const TEMPO_TOTAL_PROCESSO_MS = 45000;
    const MARGEM_FINAL_PROCESSO_MS = 1800;
    const RESERVA_RECEITUARIO_MS = 12000;
    const TEMPO_SELECAO_ANEXO_MS = 5000;
    const TEMPO_CAPTURA_ANEXO_MS = 8000;

    /*
     * CONFIGURAÇÃO DE VALIDADE
     *
     * Edite somente os valores abaixo caso os prazos operacionais mudem.
     * A contagem usa a data da emissão e inclui o dia final.
     */
    const CONFIGURACAO_VALIDADE_RECEITAS = Object.freeze({
        BASICA: Object.freeze({
            rotulo: "Medicamentos básicos",
            quantidade: 8,
            unidade: "meses"
        }),
        TIPO_C: Object.freeze({
            rotulo: "Tipo C — receita especial",
            quantidade: 2,
            unidade: "meses"
        }),
        ANTIBIOTICO: Object.freeze({
            rotulo: "Antibiótico",
            quantidade: 20,
            unidade: "dias"
        }),

        /*
         * Mantém a compatibilidade dos outros tipos já reconhecidos
         * pelo CELK. Eles não alteram as três regras solicitadas acima.
         */
        OUTROS_CONTROLADOS: Object.freeze({
            rotulo: "Outro receituário controlado",
            quantidade: 30,
            unidade: "dias"
        })
    });

    const INTERVALO_PROGRESSO_MS = 1000;
    const INTERVALO_SONDAGEM_CONDICAO_MS = 60;

    /*
     * Vias de administração que o CELK imprime à DIREITA do nome, na mesma
     * linha visual. São o marcador que identifica a linha do medicamento
     * nesse formato — nele a quantidade não fica no fim da linha.
     *
     * IMPORTANTE: precisa ficar aqui, ANTES dos "return" antecipados logo
     * abaixo. Funções sobem por hoisting, "const" não — declarada lá em
     * baixo, junto do parser que a usa, o contexto do iframe auxiliar
     * retornava antes de inicializá-la e todo PDF morria com
     * "Cannot access ... before initialization".
     */
    const VIA_ADMINISTRACAO_NO_FIM =
        /\s+(?:ORAL|SUBLINGUAL|T[OÓ]PIC[OA]|NASAL|OFT[AÁ]LMIC[OA]|OTOL[OÓ]GIC[OA]|AURICULAR|RETAL|VAGINAL|INAL[AÁ]T[OÓ]RI[OA]|INTRAMUSCULAR|INTRAVENOS[OA]|ENDOVENOS[OA]|SUBCUT[AÂ]NE[OA]|INTRADÉRMIC[OA]|INTRADERMIC[OA]|TRANSD[EÉ]RMIC[OA]|IRRIGA[CÇ][AÃ]O)\s*$/i;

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

    /*
     * CLASSES COM VALIDADE CURTA
     *
     * A validade que vale é a do MEDICAMENTO, não a do tipo da receita:
     * muitos médicos usam a receita tipo C também para itens comuns.
     * Antimicrobianos (RDC 20/2011) e controlados (Portaria 344) têm
     * validade curta; os dias seguem a prática da farmácia.
     */
    function regrasDeValidadePorClasse() {
        return {
            antimicrobiano: {
                dias: 11,
                rotulo: "antibiótico",
                principios: [
                    "AMOXICILINA", "AMPICILINA", "AZITROMICINA", "BENZILPENICILINA",
                    "PENICILINA", "CEFALEXINA", "CEFADROXIL", "CEFUROXIMA",
                    "CEFTRIAXONA", "CEFACLOR", "CEFALOTINA", "CIPROFLOXACINO",
                    "LEVOFLOXACINO", "NORFLOXACINO", "MOXIFLOXACINO", "OFLOXACINO",
                    "CLARITROMICINA", "ERITROMICINA", "CLINDAMICINA", "DOXICICLINA",
                    "TETRACICLINA", "MINOCICLINA", "SULFAMETOXAZOL", "TRIMETOPRIMA",
                    "NITROFURANTOINA", "METRONIDAZOL", "SECNIDAZOL", "TINIDAZOL",
                    "FOSFOMICINA", "GENTAMICINA", "LINEZOLIDA"
                ]
            },
            controlado: {
                dias: 35,
                rotulo: "controlado",
                principios: [
                    /* A1, A2, A3 */
                    "MORFINA", "METADONA", "OXICODONA", "FENTANIL", "CODEINA",
                    "TRAMADOL", "METILFENIDATO", "LISDEXANFETAMINA",
                    /* B1 */
                    "CLONAZEPAM", "DIAZEPAM", "ALPRAZOLAM", "LORAZEPAM",
                    "BROMAZEPAM", "MIDAZOLAM", "NITRAZEPAM", "CLOBAZAM",
                    "FLUNITRAZEPAM", "CLORDIAZEPOXIDO", "ZOLPIDEM", "FENOBARBITAL",
                    /* C1 */
                    "AMITRIPTILINA", "NORTRIPTILINA", "IMIPRAMINA", "CLOMIPRAMINA",
                    "FLUOXETINA", "SERTRALINA", "PAROXETINA", "CITALOPRAM",
                    "ESCITALOPRAM", "VENLAFAXINA", "DESVENLAFAXINA", "DULOXETINA",
                    "BUPROPIONA", "TRAZODONA", "MIRTAZAPINA", "AGOMELATINA",
                    "HALOPERIDOL", "CLORPROMAZINA", "LEVOMEPROMAZINA", "RISPERIDONA",
                    "QUETIAPINA", "OLANZAPINA", "ARIPIPRAZOL", "ZIPRASIDONA",
                    "PERICIAZINA", "TIORIDAZINA", "CLOZAPINA", "LITIO", "BIPERIDENO",
                    "TRIEXIFENIDIL", "CARBAMAZEPINA", "OXCARBAZEPINA", "FENITOINA",
                    "VALPROICO", "VALPROATO", "DIVALPROATO", "LAMOTRIGINA",
                    "TOPIRAMATO", "GABAPENTINA", "PREGABALINA", "PRIMIDONA",
                    "VIGABATRINA", "LEVETIRACETAM"
                ]
            }
        };
    }

    /* "antimicrobiano", "controlado" ou null (medicamento comum). */
    function classeDeValidadeDoMedicamento(nome) {
        const normalizado = normalizarNomeMedicamentoCatalogo(nome);

        if (!normalizado) {
            return null;
        }

        /* Uso tópico (pomada, creme, colírio...) não tem a validade curta. */
        if (/\b(?:CREME|POMADA|GEL|COLIRIO|OFTALM\w*|VAGINAL|TOPIC\w*|LOCAO|DERMATOL\w*)\b/.test(normalizado)) {
            return null;
        }

        const palavras = new Set(normalizado.split(/[^A-Z]+/).filter(Boolean));

        for (const [classe, regra] of Object.entries(regrasDeValidadePorClasse())) {
            if (regra.principios.some(principio => palavras.has(principio))) {
                return classe;
            }
        }

        return null;
    }

    /*
     * O princípio ativo é fornecido pelo SUS (em qualquer dose)? É mais
     * tolerante que localizarMedicamentoNoCatalogo de propósito: errar aqui
     * esconde a receita, então na dúvida responde que sim.
     */
    function principioFornecidoPeloSUS(nome) {
        if (localizarMedicamentoNoCatalogo(nome)) {
            return true;
        }

        const { principio } = separarPrincipioEDose(
            normalizarNomeMedicamentoCatalogo(nome)
        );

        if (!principio || principio.length < 4) {
            return true;
        }

        const primeira = principio.split(" ")[0];

        return obterIndiceCatalogo().some(item =>
            item.principio === principio ||
            (primeira.length >= 5 && item.principio.split(" ")[0] === primeira)
        );
    }

    /*
     * Categoria na lista: "principal", "sem_sus", "vencida" ou "inativa".
     * Sem os medicamentos (receita ainda não lida), fica na principal.
     */
    function classificarReceitaDaLista(item, medicamentos) {
        if (!item.ativa) {
            return { categoria: "inativa", motivo: item.situacao || "Fora de Prescrito" };
        }

        const lidos = (medicamentos || []).filter(m => normalizarEspacos(m?.nome));

        if (!lidos.length) {
            return { categoria: "principal", motivo: "" };
        }

        const regras = regrasDeValidadePorClasse();
        const classes = lidos.map(m => classeDeValidadeDoMedicamento(m.nome));
        const data = converterDataReceita(item.dataHora);

        if (data && classes.every(Boolean)) {
            const dias = Math.max(...classes.map(classe => regras[classe].dias));
            const limite = new Date(data);
            limite.setDate(limite.getDate() + dias);
            const hoje = new Date();
            hoje.setHours(0, 0, 0, 0);

            if (hoje > limite) {
                const rotulos = [...new Set(classes.map(c => regras[c].rotulo))].join(" e ");
                return {
                    categoria: "vencida",
                    motivo:
                        `Só ${rotulos} (${dias} dias): vencida em ` +
                        limite.toLocaleDateString("pt-BR")
                };
            }
        }

        if (!lidos.some(m => principioFornecidoPeloSUS(m.nome))) {
            return {
                categoria: "sem_sus",
                motivo: "Nenhum medicamento fornecido pelo SUS"
            };
        }

        return { categoria: "principal", motivo: "" };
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

    let prazoFinalAuxiliar = 0;
    let tempoRelatorioMs = TEMPO_RELATORIO_PDF_MS;
    let ultimoProgressoPublicado = 0;

    /*
     * MEDIÇÃO DE TEMPO
     *
     * Cada etapa cara registra quanto levou e por qual caminho passou. O
     * resultado viaja junto com as receitas e é impresso no console da
     * dispensação — o console do iframe auxiliar é fechado antes de dar
     * para ler. Serve para decidir o que vale otimizar; pode ser removido
     * junto com as chamadas a registrarTempo() sem afetar a importação.
     */
    const DIAGNOSTICO_TEMPOS = [];

    function registrarTempo(etapa, inicioMs, detalhe = "") {
        DIAGNOSTICO_TEMPOS.push({
            etapa,
            ms: Math.round(performance.now() - inicioMs),
            detalhe
        });
    }

    /* Lista rápida: servidor de receitas sob demanda (iframe). */
    const TEMPO_ABRIR_RECEITA_MS = 30000;
    const TEMPO_RELATORIO_SOB_DEMANDA_MS = 15000;
    const MAX_TENTATIVAS_COMANDO = 3;

    const MESES_JANELA_LISTA = 10;
    const TEMPO_NAVEGACAO_MS = 15000;
    let comandoEmExecucao = null;
    let proximoComando = null;

    if (ehGuiaAuxiliarDoProntuario()) {
        iniciarGuiaAuxiliar();
        return;
    }

    if (!location.pathname.includes("/materiais/dispensacao/")) {
        return;
    }

    iniciarModuloDispensacao();

    function ehGuiaAuxiliarDoProntuario() {
        return (
            location.pathname.startsWith("/gem/page") &&
            window.name.startsWith(PREFIXO_JANELA_AUXILIAR)
        );
    }

    /* ------------------------------------------------------------------ */
    /* DISPENSAÇÃO                                                        */
    /* ------------------------------------------------------------------ */

    function iniciarModuloDispensacao() {
        const XMLHttpRequestOriginal = window.XMLHttpRequest;
        const xhrOpenOriginal = XMLHttpRequestOriginal.prototype.open;
        const xhrSendOriginal = XMLHttpRequestOriginal.prototype.send;
        const xhrSetHeaderOriginal =
            XMLHttpRequestOriginal.prototype.setRequestHeader;

        const fetchOriginal =
            typeof window.fetch === "function"
                ? window.fetch.bind(window)
                : null;

        const dadosXHR = new WeakMap();
        const xhrInternos = new WeakSet();

        let capturaAtual = null;
        let solicitacaoPendenteId = null;
        let timeoutCaptura = null;
        let timeoutResposta = null;
        let observerInterface = null;
        let observerCarregando = null;
        let intervaloCarregando = null;
        let canal = null;
        let ultimoProgressoIframe = 0;
        let limiteAbsolutoIframe = 0;

        instalarInterceptacaoXHR();
        instalarInterceptacaoFetch();
        instalarRecebedorDeResultados();
        quandoDOMPronto(iniciarInterface);

        function instalarInterceptacaoXHR() {
            XMLHttpRequestOriginal.prototype.open = function (
                metodo,
                url,
                assincrono = true,
                usuario,
                senha
            ) {
                dadosXHR.set(this, {
                    metodo: String(metodo || "GET").toUpperCase(),
                    url: new URL(String(url), location.href).href,
                    assincrono,
                    usuario,
                    senha,
                    cabecalhos: []
                });

                return xhrOpenOriginal.apply(this, arguments);
            };

            XMLHttpRequestOriginal.prototype.setRequestHeader = function (
                nome,
                valor
            ) {
                const dados = dadosXHR.get(this);

                if (dados) {
                    dados.cabecalhos.push([String(nome), String(valor)]);
                }

                return xhrSetHeaderOriginal.apply(this, arguments);
            };

            XMLHttpRequestOriginal.prototype.send = function (corpo) {
                if (xhrInternos.has(this) || !capturaAtual?.ativa) {
                    return xhrSendOriginal.call(this, corpo);
                }

                const dados = dadosXHR.get(this);

                if (!dados) {
                    return xhrSendOriginal.call(this, corpo);
                }

                /*
                 * Requisições de fundo do Wicket (relógio, validações, etc.)
                 * seguem intactas. Desviar uma delas perderia a navegação do
                 * prontuário e devolveria uma resposta vazia à página.
                 */
                if (
                    !requisicaoEhDoProntuario(
                        capturaAtual,
                        dados.url,
                        corpo
                    )
                ) {
                    return xhrSendOriginal.call(this, corpo);
                }

                const captura = capturaAtual;
                captura.ativa = false;
                limparTimeoutCaptura();


                enviarCopiaXHR(dados, corpo, captura, {
                    withCredentials: this.withCredentials,
                    timeout: this.timeout
                });

                /*
                 * Em vez de abortar o XHR original, ele é reutilizado para
                 * receber uma resposta AJAX vazia e válida. Assim o Wicket
                 * encerra sua fila interna normalmente e o botão pode ser
                 * usado novamente sem recarregar a dispensação.
                 */
                responderXHROriginalComAjaxVazio(this);
                liberarTelaDispensacao();

                return undefined;
            };
        }

        function responderXHROriginalComAjaxVazio(xhr) {
            const xml =
                '<?xml version="1.0" encoding="UTF-8"?>' +
                "<ajax-response></ajax-response>";
            const blob = new Blob([xml], {
                type: "text/xml;charset=UTF-8"
            });
            const urlBlob = URL.createObjectURL(blob);

            const revogar = () => {
                setTimeout(() => URL.revokeObjectURL(urlBlob), 0);
            };

            try {
                xhr.addEventListener("loadend", revogar, { once: true });
                xhrOpenOriginal.call(xhr, "GET", urlBlob, true);
                xhrSendOriginal.call(xhr, null);
            } catch (erro) {
                revogar();
                console.error(
                    "[CELK TM] Falha ao concluir o XHR original:",
                    erro
                );
                liberarTelaDispensacao();
            }
        }

        function enviarCopiaXHR(dados, corpo, captura, opcoes) {
            const xhr = new XMLHttpRequestOriginal();
            xhrInternos.add(xhr);

            xhrOpenOriginal.call(
                xhr,
                dados.metodo,
                dados.url,
                true,
                dados.usuario,
                dados.senha
            );

            try {
                xhr.withCredentials = Boolean(opcoes.withCredentials);

                if (opcoes.timeout) {
                    xhr.timeout = opcoes.timeout;
                }
            } catch (erro) {
                console.warn("[CELK TM] Opções de XHR ignoradas:", erro);
            }

            for (const [nome, valor] of dados.cabecalhos) {
                try {
                    xhrSetHeaderOriginal.call(xhr, nome, valor);
                } catch (erro) {
                    console.warn(
                        `[CELK TM] Cabeçalho ignorado: ${nome}`,
                        erro
                    );
                }
            }

            xhr.addEventListener("load", () => {
                tratarRespostaDoProntuario(
                    {
                        status: xhr.status,
                        urlFinal: xhr.responseURL,
                        texto: obterTextoXHR(xhr),
                        ajaxLocation: xhr.getResponseHeader("Ajax-Location")
                    },
                    captura
                );
            });

            xhr.addEventListener("error", () => {
                finalizarComErro(
                    "Erro de rede ao consultar o prontuário.",
                    captura
                );
            });

            xhr.addEventListener("timeout", () => {
                finalizarComErro(
                    "A consulta ao prontuário excedeu o tempo limite.",
                    captura
                );
            });

            try {
                xhrSendOriginal.call(xhr, corpo);
            } catch (erro) {
                finalizarComErro(
                    `Erro ao enviar a requisição: ${erro.message}`,
                    captura
                );
            }
        }

        function obterTextoXHR(xhr) {
            try {
                if (!xhr.responseType || xhr.responseType === "text") {
                    return xhr.responseText || "";
                }

                if (typeof xhr.response === "string") {
                    return xhr.response;
                }
            } catch (erro) {
                console.warn("[CELK TM] Resposta XHR ilegível:", erro);
            }

            return "";
        }

        /*
         * O Wicket codifica o caminho do componente na URL de callback e no
         * corpo do POST. O separador varia entre versões (":", "-" ou "_"),
         * mas o nome final do botão é preservado em todas elas.
         */
        function obterMarcadoresDoBotao(botao) {
            const caminho = botao.getAttribute("wicketpath") || "";

            return [
                ...new Set(
                    [
                        caminho.split("_").pop() || "",
                        caminho,
                        caminho.replace(/_/g, ":"),
                        caminho.replace(/_/g, "-"),
                        botao.id || "",
                        botao.name || ""
                    ]
                        .map(valor => String(valor).trim())
                        /*
                         * Ids curtos gerados pelo Wicket ("id1a") casariam
                         * por acaso com outras requisições.
                         */
                        .filter(valor => valor.length >= 6)
                )
            ];
        }

        function requisicaoEhDoProntuario(captura, url, corpo) {
            const marcadores = captura?.marcadores || [];

            if (!marcadores.length) {
                return true;
            }

            const alvo = `${url || ""} ${textoDaRequisicao(corpo)}`;

            if (marcadores.some(marcador => alvo.includes(marcador))) {
                return true;
            }

            const espera = Date.now() - (captura.iniciadaEm || 0);

            if (espera >= TEMPO_TOLERANCIA_MARCADOR_MS) {
                console.warn(
                    "[CELK TM] Nenhuma requisição reconhecida do prontuário " +
                    `em ${TEMPO_TOLERANCIA_MARCADOR_MS} ms. Capturando a atual:`,
                    url
                );
                return true;
            }

            return false;
        }

        function textoDaRequisicao(corpo) {
            if (typeof corpo === "string") {
                return corpo;
            }

            if (corpo instanceof URLSearchParams) {
                return corpo.toString();
            }

            if (
                typeof FormData !== "undefined" &&
                corpo instanceof FormData
            ) {
                try {
                    return [...corpo.keys()].join(" ");
                } catch (erro) {
                    return "";
                }
            }

            return "";
        }

        function instalarInterceptacaoFetch() {
            if (!fetchOriginal) {
                return;
            }

            window.fetch = function (entrada, configuracao) {
                if (!capturaAtual?.ativa) {
                    return fetchOriginal(entrada, configuracao);
                }

                const endereco =
                    typeof entrada === "string"
                        ? entrada
                        : entrada?.url || String(entrada || "");

                if (
                    !requisicaoEhDoProntuario(
                        capturaAtual,
                        endereco,
                        configuracao?.body
                    )
                ) {
                    return fetchOriginal(entrada, configuracao);
                }

                const captura = capturaAtual;
                captura.ativa = false;
                limparTimeoutCaptura();

                mostrarStatus(
                    "Requisição capturada. Consultando prontuário...",
                    false
                );

                fetchOriginal(entrada, configuracao)
                    .then(async resposta => {
                        const copia = resposta.clone();
                        const texto = await copia.text();

                        tratarRespostaDoProntuario(
                            {
                                status: resposta.status,
                                urlFinal: resposta.url,
                                texto,
                                ajaxLocation:
                                    resposta.headers.get("Ajax-Location")
                            },
                            captura
                        );
                    })
                    .catch(erro => {
                        finalizarComErro(
                            `Erro ao consultar o prontuário: ${erro.message}`,
                            captura
                        );
                    });

                liberarTelaDispensacao();

                return Promise.resolve(
                    new Response("<ajax-response></ajax-response>", {
                        status: 200,
                        headers: {
                            "Content-Type": "text/xml; charset=UTF-8"
                        }
                    })
                );
            };
        }

        function iniciarInterface() {
            adicionarEstilos();
            adicionarBotao();

            document.addEventListener("keydown", evento => {
                if (
                    evento.ctrlKey &&
                    evento.altKey &&
                    evento.key.toLowerCase() === "u"
                ) {
                    evento.preventDefault();
                    liberarTelaDispensacao();
                    mostrarStatus("Tela desbloqueada manualmente.", false);
                }
            });

            observerInterface = new MutationObserver(() => {
                adicionarBotao();
                vigiarPacienteDaLista();
            });

            /* também sem mudanças no DOM, para o prazo do paciente vazio */
            setInterval(vigiarPacienteDaLista, 1000);

            observerInterface.observe(document.documentElement, {
                childList: true,
                subtree: true
            });
        }

        function adicionarBotao() {
            const referencia =
                document.querySelector(
                    SELETOR_BOTAO_REGISTRAR_ATENDIMENTO
                ) ||
                document.querySelector(SELETOR_BOTAO_PRONTUARIO);

            if (!referencia) {
                return;
            }

            const existente = document.getElementById(ID_BOTAO);

            if (existente) {
                /*
                 * Componentes Wicket podem ser recriados. Se o botão de
                 * referência mudou, reposiciona o importador ao lado dele.
                 */
                if (existente.previousElementSibling !== referencia) {
                    referencia.insertAdjacentElement(
                        "afterend",
                        existente
                    );
                }
                return;
            }

            document
                .querySelectorAll(
                    "#tm-carregar-receitas, " +
                    "#tm-status-prontuario, " +
                    "#tm-carregar-receitas-v04, " +
                    "#tm-status-prontuario-v04"
                )
                .forEach(elemento => elemento.remove());

            const botao = document.createElement("input");
            botao.type = "button";
            botao.id = ID_BOTAO;
            botao.value = "Importar Receitas";
            botao.dataset.estado = "pronto";

            Object.assign(botao.style, {
                background: "#1976d2",
                color: "#ffffff",
                marginLeft: "5px",
                cursor: "pointer",
                borderRadius: "4px",
                border: "1px solid #115293",
                padding: "5px 15px",
                fontWeight: "bold"
            });

            botao.addEventListener("click", () => prepararCaptura());
            referencia.insertAdjacentElement("afterend", botao);
        }

        function definirEstadoBotao(estado, mensagem = "") {
            const botao = document.getElementById(ID_BOTAO);

            if (!botao) {
                return;
            }

            botao.dataset.estado = estado;
            botao.title = mensagem || "";

            if (estado === "importando") {
                botao.value = "Importando";
                botao.disabled = true;
                botao.style.background = "#757575";
                botao.style.borderColor = "#555";
                botao.style.cursor = "wait";
                return;
            }

            if (estado === "importado") {
                botao.value = "Importado";
                botao.disabled = false;
                botao.style.background = "#2e7d32";
                botao.style.borderColor = "#1b5e20";
                botao.style.cursor = "pointer";
                return;
            }

            if (estado === "erro") {
                botao.value = "Erro ao importar";
                botao.disabled = false;
                botao.style.background = "#b71c1c";
                botao.style.borderColor = "#7f0000";
                botao.style.cursor = "pointer";

                setTimeout(() => {
                    if (botao.dataset.estado === "erro") {
                        definirEstadoBotao("pronto");
                    }
                }, 4500);
                return;
            }

            botao.value = "Importar Receitas";
            botao.disabled = false;
            botao.style.background = "#1976d2";
            botao.style.borderColor = "#115293";
            botao.style.cursor = "pointer";
        }

        /*
         * manterLista: religa o prontuário oculto por baixo de uma lista
         * restaurada depois de atualizar a página, sem apagar a lista.
         */
        function prepararCaptura(opcoes = {}) {
            const botaoOriginal = document.querySelector(
                SELETOR_BOTAO_PRONTUARIO
            );

            if (!botaoOriginal) {
                mostrarStatus("Botão do prontuário não encontrado.", true);
                return;
            }

            const paciente = obterPacienteAtual();

            if (!paciente.id) {
                mostrarStatus("Selecione um paciente primeiro.", true);
                return;
            }

            if (!opcoes.manterLista) {
                encerrarSessaoReceitas();
            }

            encerrarCapturaAnterior();
            definirEstadoBotao(
                opcoes.manterLista ? "importado" : "importando"
            );

            const idSolicitacao =
                Date.now() + "_" + Math.random().toString(36).slice(2, 9);
            const nomeFrame = PREFIXO_JANELA_AUXILIAR + idSolicitacao;
            const iframe = criarIframeAuxiliar(nomeFrame, idSolicitacao);

            if (!iframe) {
                mostrarStatus(
                    "Não foi possível criar o carregamento interno.",
                    true
                );
                return;
            }

            const iniciadaEm = Date.now();

            capturaAtual = {
                id: idSolicitacao,
                ativa: true,
                iframe,
                paciente,
                iniciadaEm,
                marcadores: obterMarcadoresDoBotao(botaoOriginal)
            };
            solicitacaoPendenteId = idSolicitacao;

            /*
             * Continua zerado de propósito: a regra de inatividade só passa
             * a valer depois da primeira notícia do contexto auxiliar. Até
             * lá, quem protege o fluxo é o limite total.
             */
            ultimoProgressoIframe = 0;
            limiteAbsolutoIframe = iniciadaEm + TEMPO_TOTAL_PROCESSO_MS;

            localStorage.setItem(
                `tm_celk_receitas_solicitacao_${idSolicitacao}`,
                JSON.stringify({
                    id: idSolicitacao,
                    /*
                     * Lista rápida: o prontuário só lista as receitas e fica
                     * aberto para abrir cada uma sob demanda.
                     */
                    modo: "lista",
                    paciente,
                    criadaEm: iniciadaEm,
                    prazoFinal: limiteAbsolutoIframe
                })
            );

            botaoOriginal.click();

            timeoutCaptura = setTimeout(() => {
                if (!capturaAtual?.ativa) {
                    return;
                }

                capturaAtual.ativa = false;
                finalizarComErro(
                    "Nenhuma requisição foi capturada após o clique.",
                    capturaAtual
                );
            }, TEMPO_CAPTURA_MS);

            timeoutResposta = setTimeout(() => {
                finalizarComErro(
                    "O servidor não respondeu dentro do limite de 45 segundos.",
                    capturaAtual
                );
            }, TEMPO_RESPOSTA_MS);
        }

        function obterPacienteAtual() {
            const id = document.querySelector(SELETOR_PACIENTE_ID)?.value || "";
            const nomeVisivel =
                document.querySelector(SELETOR_PACIENTE_TOKEN)?.textContent ||
                "";
            const nome = normalizarEspacos(
                nomeVisivel.replace(/^\s*\(\d+\)\s*/, "")
            );

            return {
                id: String(id).trim(),
                nome
            };
        }

        function criarIframeAuxiliar(nomeFrame, idSolicitacao) {
            const iframe = document.createElement("iframe");
            iframe.id = `tm-celk-iframe-receitas-${idSolicitacao}`;
            iframe.name = nomeFrame;
            iframe.title = "Carregamento interno do prontuário";
            iframe.dataset.tmCelkSolicitacao = idSolicitacao;
            iframe.setAttribute("aria-hidden", "true");
            iframe.tabIndex = -1;

            /*
             * Não usamos display:none porque alguns componentes antigos
             * dependem de dimensões de layout. O iframe fica totalmente
             * fora da área visível, sem receber cliques ou foco.
             */
            Object.assign(iframe.style, {
                position: "fixed",
                left: "-12000px",
                top: "-12000px",
                width: "1280px",
                height: "900px",
                border: "0",
                opacity: "0",
                pointerEvents: "none",
                zIndex: "-2147483648"
            });

            iframe.src = "about:blank";
            document.body.appendChild(iframe);
            return iframe;
        }

        function removerIframeAuxiliar(iframeOuId) {
            let iframe = iframeOuId;

            if (typeof iframeOuId === "string") {
                iframe = document.getElementById(
                    `tm-celk-iframe-receitas-${iframeOuId}`
                );
            }

            try {
                iframe?.remove();
            } catch (erro) {
                console.warn(
                    "[CELK TM] Não foi possível remover o iframe auxiliar:",
                    erro
                );
            }
        }

        function tratarRespostaDoProntuario(resposta, captura) {
            limparTimeoutResposta();
            liberarTelaDispensacao();

            const endereco = localizarEnderecoProntuario(resposta);

            if (!endereco) {
                finalizarComErro(
                    "A resposta foi recebida, mas o endereço do prontuário não foi encontrado.",
                    captura
                );
                return;
            }

            let urlFinal;

            try {
                urlFinal = new URL(
                    endereco,
                    resposta.urlFinal || location.href
                ).href;
            } catch (erro) {
                finalizarComErro(`Endereço inválido: ${endereco}`, captura);
                return;
            }

            if (!urlFinal.includes("/gem/page")) {
                finalizarComErro(
                    `O endereço recebido não é o prontuário: ${urlFinal}`,
                    captura
                );
                return;
            }

            if (!captura.iframe || !captura.iframe.isConnected) {
                finalizarComErro(
                    "O carregamento interno do prontuário foi encerrado.",
                    captura
                );
                return;
            }

            const janelaInterna = captura.iframe.contentWindow;

            if (!janelaInterna) {
                finalizarComErro(
                    "Não foi possível acessar o iframe do prontuário.",
                    captura
                );
                return;
            }


            try {
                janelaInterna.location.replace(urlFinal);
            } catch (erro) {
                finalizarComErro(
                    `Não foi possível carregar o prontuário no iframe: ${erro.message}`,
                    captura
                );
                return;
            }

            /*
             * Limite rígido: todo o fluxo, inclusive relatórios, deve terminar
             * em no máximo 45 segundos contados desde o clique do usuário.
             */
            limiteAbsolutoIframe =
                captura.iniciadaEm + TEMPO_TOTAL_PROCESSO_MS;
            armarWatchdogIframe(captura.id);

            capturaAtual = null;
        }

        function armarWatchdogIframe(idSolicitacao) {
            limparTimeoutResposta();

            const encerrarPorTempo = mensagem => {
                removerIframeAuxiliar(idSolicitacao);
                mostrarStatus(mensagem, true);
                liberarTelaDispensacao();
                solicitacaoPendenteId = null;
                ultimoProgressoIframe = 0;
                limiteAbsolutoIframe = 0;
            };

            const verificar = () => {
                if (solicitacaoPendenteId !== idSolicitacao) {
                    return;
                }

                const agora = Date.now();

                if (limiteAbsolutoIframe && agora >= limiteAbsolutoIframe) {
                    encerrarPorTempo(
                        "A importação atingiu o limite de 45 segundos."
                    );
                    return;
                }

                /*
                 * O contexto auxiliar publica progresso a cada etapa. Um
                 * silêncio longo significa que ele travou ou navegou para
                 * fora do prontuário; nesse caso não vale esperar os 45s.
                 */
                if (
                    ultimoProgressoIframe &&
                    agora - ultimoProgressoIframe >=
                        TEMPO_INATIVIDADE_IFRAME_MS
                ) {
                    encerrarPorTempo(
                        "O carregamento interno parou de responder por " +
                        `${Math.round(TEMPO_INATIVIDADE_IFRAME_MS / 1000)} ` +
                        "segundos."
                    );
                    return;
                }

                timeoutResposta = setTimeout(
                    verificar,
                    INTERVALO_WATCHDOG_IFRAME_MS
                );
            };

            timeoutResposta = setTimeout(
                verificar,
                INTERVALO_WATCHDOG_IFRAME_MS
            );
        }

        function localizarEnderecoProntuario(resposta) {
            if (
                resposta.ajaxLocation &&
                resposta.ajaxLocation.includes("/gem/page")
            ) {
                return resposta.ajaxLocation;
            }

            if (
                resposta.urlFinal &&
                resposta.urlFinal.includes("/gem/page")
            ) {
                return resposta.urlFinal;
            }

            const texto = String(resposta.texto || "");

            try {
                const xml = new DOMParser().parseFromString(texto, "text/xml");
                const endereco = xml.querySelector("redirect")?.textContent?.trim();

                if (endereco && endereco.includes("/gem/page")) {
                    return endereco;
                }
            } catch (erro) {
                console.warn("[CELK TM] Resposta XML inválida:", erro);
            }

            const decodificado = texto
                .replace(/&amp;/g, "&")
                .replace(/&#38;/g, "&");
            const padroes = [
                /https?:\/\/[^"'<> ]+\/gem\/page\?[^"'<> \r\n]+/i,
                /\/gem\/page\?[^"'<> \r\n]+/i,
                /(?:\.\.\/)+gem\/page\?[^"'<> \r\n]+/i
            ];

            for (const padrao of padroes) {
                const correspondencia = decodificado.match(padrao);

                if (correspondencia?.[0]) {
                    return correspondencia[0];
                }
            }

            return null;
        }

        function instalarRecebedorDeResultados() {
            instalarRecebedorDoProntuario();

            window.addEventListener("storage", evento => {
                if (evento.key !== CHAVE_RESULTADO || !evento.newValue) {
                    return;
                }

                processarResultadoSeguro(evento.newValue);
            });

            try {
                canal = new BroadcastChannel(CANAL_RESULTADO);
                canal.addEventListener("message", evento => {
                    processarResultado(evento.data);
                });
            } catch (erro) {
                console.warn("[CELK TM] BroadcastChannel indisponível:", erro);
            }
        }

        function processarResultadoSeguro(texto) {
            try {
                processarResultado(JSON.parse(texto));
            } catch (erro) {
                console.error("[CELK TM] Resultado inválido:", erro);
            }
        }

        function processarResultado(resultado) {
            if (!resultado || resultado.id !== solicitacaoPendenteId) {
                return;
            }

            if (resultado.tipo === "progresso") {
                ultimoProgressoIframe = Date.now();
                armarWatchdogIframe(resultado.id);
                return;
            }

            if (resultado.tipo === "lista" && resultado.sucesso) {
                tratarListaRecebida(resultado);
                return;
            }

            removerIframeAuxiliar(resultado.id);
            limparTemporizadores();
            liberarTelaDispensacao();
            solicitacaoPendenteId = null;
            ultimoProgressoIframe = 0;
            limiteAbsolutoIframe = 0;

            if (!resultado.sucesso) {
                mostrarStatus(
                    resultado.erro || "Falha ao importar as receitas.",
                    true
                );
                return;
            }

            const pacienteAtual = obterPacienteAtual();

            if (
                resultado.paciente?.id &&
                pacienteAtual.id &&
                resultado.paciente.id !== pacienteAtual.id
            ) {
                mostrarStatus(
                    "As receitas recebidas pertencem ao paciente anterior.",
                    true
                );
                return;
            }

            registrarDiagnosticoNoConsole(resultado.diagnostico);

            const receitas = Array.isArray(resultado.receitas)
                ? resultado.receitas
                : [];
            const pacienteResultado =
                resultado.paciente || pacienteAtual;

            for (const receita of receitas) {
                receita.profissional =
                    limparNomeProfissional(
                        receita.profissional
                    );
            }

            renderizarReceitas(
                receitas,
                pacienteResultado
            );
            definirEstadoBotao("importado");

            enriquecerReceitasComHistoricoDispensacoes(
                receitas
            )
                .then(atualizou => {
                    if (!atualizou) {
                        return;
                    }

                    const pacienteDepois =
                        obterPacienteAtual();

                    if (
                        pacienteResultado?.id &&
                        pacienteDepois.id &&
                        pacienteResultado.id !==
                            pacienteDepois.id
                    ) {
                        return;
                    }

                    renderizarReceitas(
                        receitas,
                        pacienteResultado
                    );
                })
                .catch(() => {
                    /* Histórico complementar; falhas são ignoradas. */
                });

            localStorage.removeItem(CHAVE_RESULTADO);
            localStorage.removeItem(
                `tm_celk_receitas_solicitacao_${resultado.id}`
            );
        }

        /*
         * O iframe auxiliar é fechado logo após publicar o resultado, então
         * o console dele some antes de dar para ler. As medições chegam aqui
         * pelo mesmo canal das receitas e são impressas na dispensação.
         */
        function registrarDiagnosticoNoConsole(diagnostico) {
            if (!diagnostico?.etapas?.length) {
                return;
            }

            const somaPor = prefixo =>
                diagnostico.etapas
                    .filter(item => item.etapa.startsWith(prefixo))
                    .reduce((total, item) => total + item.ms, 0);

            const capturas = somaPor("anexo:captura") +
                somaPor("receituario:captura");
            const leituras = somaPor("anexo:leitura_pdf") +
                somaPor("receituario:leitura_pdf");

            console.groupCollapsed(
                `[CELK TM] Importação em ${diagnostico.totalMs} ms — ` +
                `${diagnostico.receitasImportadas} receita(s) — ` +
                `rede/captura ${capturas} ms, leitura de PDF ${leituras} ms`
            );
            console.table(diagnostico.etapas);
            console.groupEnd();
        }

        async function enriquecerReceitasComHistoricoDispensacoes(
            receitas
        ) {
            if (!Array.isArray(receitas) || !receitas.length) {
                return false;
            }

            const registros = await obterHistoricoDispensacoesMemo();

            if (!registros.length) {
                return false;
            }

            const porMedicamento =
                construirIndiceHistoricoDispensacoes(registros);
            const hoje = new Date();
            hoje.setHours(0, 0, 0, 0);
            let atualizou = false;

            for (const receita of receitas) {
                const datasFuturas = [];

                for (const medicamento of receita.medicamentos || []) {
                    const chave = normalizarMedicamentoHistorico(
                        medicamento.nome
                    );
                    const registro = porMedicamento.get(chave);

                    if (!registro) {
                        continue;
                    }

                    const dataProxima = converterDataReceita(
                        registro.proximaDispensacao
                    );

                    if (!dataProxima) {
                        continue;
                    }

                    dataProxima.setHours(0, 0, 0, 0);

                    if (dataProxima <= hoje) {
                        continue;
                    }

                    medicamento.proximaDispensacao =
                        registro.proximaDispensacao;
                    medicamento.dataUltimaDispensacao =
                        registro.dataDispensacao;
                    datasFuturas.push(registro.proximaDispensacao);
                    atualizou = true;
                }

                const datasUnicas = [...new Set(datasFuturas)].sort(
                    (a, b) =>
                        (converterDataReceita(a)?.getTime() || 0) -
                        (converterDataReceita(b)?.getTime() || 0)
                );

                receita.proximasDispensacoes = datasUnicas;
                receita.proximaDispensacao = datasUnicas[0] || "";
            }

            return atualizou;
        }

        async function obterHistoricoDispensacoes() {
            const botao = document.querySelector(
                SELETOR_BOTAO_HISTORICO_DISPENSACOES
            );

            if (!botao || botao.disabled) {
                return [];
            }

            document.documentElement.classList.add(
                CLASSE_CONSULTANDO_HISTORICO
            );

            let modal = localizarModalCelkPorTitulo(
                "Histórico de Dispensações"
            );

            try {
                if (!modal) {
                    botao.click();

                    modal = await esperarCondicao(() => {
                        const atual = localizarModalCelkPorTitulo(
                            "Histórico de Dispensações"
                        );

                        if (!atual) {
                            return null;
                        }

                        ocultarModalComplementar(atual);
                        return atual;
                    }, 6000);
                }

                if (!modal) {
                    return [];
                }

                ocultarModalComplementar(modal);

                const corpo = await esperarCondicao(() => {
                    const atual =
                        localizarModalCelkPorTitulo(
                            "Histórico de Dispensações"
                        ) || modal;

                    ocultarModalComplementar(atual);

                    const tabela = atual.querySelector(
                        'tbody[wicketpath$="_content_form_tblDispensacoes_table_body"]'
                    );

                    return tabela?.querySelector(":scope > tr")
                        ? tabela
                        : null;
                }, 6000);

                if (!corpo) {
                    return [];
                }

                const modalAtual =
                    localizarModalCelkPorTitulo(
                        "Histórico de Dispensações"
                    ) || modal;

                return extrairRegistrosHistoricoDispensacoes(
                    modalAtual
                );
            } finally {
                const modalRestante =
                    localizarModalCelkPorTitulo(
                        "Histórico de Dispensações"
                    ) || modal;

                if (modalRestante) {
                    await fecharModalHistoricoDispensacoes(
                        modalRestante
                    );
                }

                document.documentElement.classList.remove(
                    CLASSE_CONSULTANDO_HISTORICO
                );
            }
        }

        function localizarModalCelkPorTitulo(titulo) {
            const desejado = normalizarParaComparacao(titulo);

            return [...document.querySelectorAll(".w_right")].find(
                modal =>
                    normalizarParaComparacao(
                        modal.querySelector(".w_captionText")?.textContent || ""
                    ) === desejado
            ) || null;
        }

        function ocultarModalComplementar(modal) {
            modal.style.setProperty(
                "visibility",
                "hidden",
                "important"
            );
            modal.style.setProperty(
                "opacity",
                "0",
                "important"
            );
            modal.style.setProperty(
                "pointer-events",
                "none",
                "important"
            );
            modal.setAttribute(
                "aria-hidden",
                "true"
            );
        }

        function extrairRegistrosHistoricoDispensacoes(modal) {
            const corpo = modal.querySelector(
                'tbody[wicketpath$="_content_form_tblDispensacoes_table_body"]'
            );

            if (!corpo) {
                return [];
            }

            const registros = [];

            for (const linha of corpo.querySelectorAll(":scope > tr")) {
                const produto = obterTextoCelulaGenerica(linha, 2);
                const dataDispensacao = obterTextoCelulaGenerica(linha, 1);
                const proximaDispensacao = obterTextoCelulaGenerica(linha, 7);

                if (!produto || !proximaDispensacao) {
                    continue;
                }

                registros.push({
                    produto,
                    dataDispensacao,
                    proximaDispensacao
                });
            }

            return registros;
        }

        function obterTextoCelulaGenerica(linha, numero) {
            const celula =
                linha.querySelector(`td[wicketpath$="_cells_${numero}"]`) ||
                linha.querySelector(`td:nth-child(${numero})`);

            return normalizarEspacos(celula?.textContent || "");
        }

        function construirIndiceHistoricoDispensacoes(registros) {
            const indice = new Map();
            const ordenados = [...registros].sort(
                (a, b) =>
                    (converterDataReceita(b.dataDispensacao)?.getTime() || 0) -
                    (converterDataReceita(a.dataDispensacao)?.getTime() || 0)
            );

            for (const registro of ordenados) {
                const chave = normalizarMedicamentoHistorico(
                    registro.produto
                );

                if (chave && !indice.has(chave)) {
                    indice.set(chave, registro);
                }
            }

            return indice;
        }

        function normalizarMedicamentoHistorico(valor) {
            return normalizarParaComparacao(
                String(valor || "")
                    .replace(/\([^)]*\)/g, " ")
                    .replace(
                        /(\d)\s+(MG|MCG|G|ML|UI|MUI|MEQ)\b/gi,
                        "$1$2"
                    )
                    .replace(/\s*\/\s*/g, "/")
                    .replace(/[^A-ZÀ-Ý0-9%/+.-]+/gi, " ")
            )
                .replace(/\s+/g, " ")
                .trim();
        }

        async function fecharModalHistoricoDispensacoes(modal) {
            let atual =
                localizarModalCelkPorTitulo(
                    "Histórico de Dispensações"
                ) || modal;

            if (!atual?.isConnected) {
                return;
            }

            ocultarModalComplementar(atual);

            const botaoFechar = atual.querySelector(
                'input[wicketpath$="_content_form_btnFechar"]'
            );

            if (botaoFechar) {
                clicarElementoCompleto(botaoFechar);

                const fechou = await esperarCondicao(
                    () =>
                        !localizarModalCelkPorTitulo(
                            "Histórico de Dispensações"
                        ),
                    2500
                );

                if (fechou) {
                    return;
                }
            }

            atual =
                localizarModalCelkPorTitulo(
                    "Histórico de Dispensações"
                ) || atual;

            const fecharCabecalho =
                atual.querySelector("a.w_close");

            if (fecharCabecalho) {
                clicarElementoCompleto(
                    fecharCabecalho
                );

                await esperarCondicao(
                    () =>
                        !localizarModalCelkPorTitulo(
                            "Histórico de Dispensações"
                        ),
                    2500
                );
            }
        }

        /* -------------------------------------------------------------- */
        /* LISTA RÁPIDA E PAINEL DA RECEITA (dispensação)                 */
        /* -------------------------------------------------------------- */

        const ID_PAINEL_RECEITA = "tm-celk-painel-receita";
        const TEMPO_ESPERA_RECEITA_MS = 40000;
        const INTERVALO_REENVIO_PEDIDO_MS = 1500;

        let sessaoReceitas = null;
        let pedidoReceita = null;
        let historicoDispensacoesPromessa = null;

        /* O histórico de dispensações é consultado uma vez por lista. */
        function obterHistoricoDispensacoesMemo() {
            if (!historicoDispensacoesPromessa) {
                historicoDispensacoesPromessa =
                    obterHistoricoDispensacoes().catch(() => []);
            }

            return historicoDispensacoesPromessa;
        }

        function encerrarSessaoReceitas() {
            cancelarPedidoReceita();
            document.getElementById(ID_PAINEL_RECEITA)?.remove();

            if (sessaoReceitas) {
                localStorage.removeItem(
                    `tm_celk_receitas_solicitacao_${sessaoReceitas.id}`
                );
            }

            sessaoReceitas = null;
            historicoDispensacoesPromessa = null;
            apagarListaSalva();
        }

        /* -------------------------------------------------------------- */
        /* LISTA SALVA NA ABA (sobrevive a atualizar a página)            */
        /* -------------------------------------------------------------- */

        /*
         * sessionStorage: vale só para esta aba e some ao fechá-la. A lista
         * é apagada quando o paciente sai do campo ou é trocado. Os PDFs
         * não são guardados (são grandes); voltam do prontuário ao abrir.
         */
        const CHAVE_LISTA_SALVA = "tm_celk_lista_receitas_v1";
        const PRAZO_PACIENTE_VAZIO_MS = 1500;
        const PRAZO_PACIENTE_NA_CARGA_MS = 10000;
        const paginaCarregadaEm = Date.now();

        let listaSalva = lerListaSalva();
        let pacienteVazioDesde = 0;

        function lerListaSalva() {
            try {
                const dados = JSON.parse(
                    sessionStorage.getItem(CHAVE_LISTA_SALVA) || "null"
                );

                return dados?.paciente?.id && Array.isArray(dados.receitas)
                    ? dados
                    : null;
            } catch (_) {
                return null;
            }
        }

        function apagarListaSalva() {
            listaSalva = null;

            try {
                sessionStorage.removeItem(CHAVE_LISTA_SALVA);
            } catch (_) {
                /* armazenamento indisponível */
            }
        }

        function salvarListaReceitas() {
            if (!sessaoReceitas?.paciente?.id) {
                return;
            }

            const base = {
                paciente: sessaoReceitas.paciente,
                receitas: sessaoReceitas.receitas,
                avisos: sessaoReceitas.avisos || [],
                falhas: [...(sessaoReceitas.falhas || [])],
                gruposAbertos: [...(sessaoReceitas.gruposAbertos || [])],
                salvoEm: Date.now()
            };
            const cache = [...sessaoReceitas.cache].map(([chave, aberta]) => [
                chave,
                {
                    receita: aberta.receita,
                    textoRelatorio: String(aberta.textoRelatorio || "").slice(0, 20000)
                }
            ]);

            for (const tentativa of [{ ...base, cache }, base]) {
                try {
                    sessionStorage.setItem(
                        CHAVE_LISTA_SALVA,
                        JSON.stringify(tentativa)
                    );
                    return;
                } catch (_) {
                    /* cheio: tenta de novo sem as receitas lidas */
                }
            }
        }

        function restaurarListaSalva(dados) {
            sessaoReceitas = {
                id: `restaurada_${Date.now()}`,
                paciente: dados.paciente,
                receitas: dados.receitas,
                avisos: dados.avisos || [],
                parcial: false,
                restaurada: true,
                cache: new Map(
                    (dados.cache || []).map(([chave, aberta]) => [
                        chave,
                        {
                            receita: aberta.receita,
                            pdf: null,
                            textoRelatorio: aberta.textoRelatorio || "",
                            restaurada: true
                        }
                    ])
                ),
                falhas: new Set(dados.falhas || []),
                gruposAbertos: new Set(dados.gruposAbertos || [])
            };

            renderizarListaReceitas();
            definirEstadoBotao("importado");
            obterHistoricoDispensacoesMemo();
            console.info(
                "[CELK TM] Lista de receitas restaurada após atualizar a página."
            );
        }

        function descartarListaDoPaciente() {
            const id = sessaoReceitas?.id;

            encerrarSessaoReceitas();

            if (id) {
                removerIframeAuxiliar(id);
            }

            document.getElementById(ID_PAINEL)?.remove();
            definirEstadoBotao("pronto");
        }

        function vigiarPacienteDaLista() {
            const atual = obterPacienteAtual();

            if (sessaoReceitas) {
                if (!atual.id) {
                    /*
                     * O Wicket às vezes recria o campo do paciente por um
                     * instante; só conta como removido se durar.
                     */
                    if (!pacienteVazioDesde) {
                        pacienteVazioDesde = Date.now();
                    } else if (
                        Date.now() - pacienteVazioDesde >=
                        PRAZO_PACIENTE_VAZIO_MS
                    ) {
                        pacienteVazioDesde = 0;
                        descartarListaDoPaciente();
                    }
                    return;
                }

                pacienteVazioDesde = 0;

                if (
                    sessaoReceitas.paciente?.id &&
                    atual.id !== sessaoReceitas.paciente.id
                ) {
                    descartarListaDoPaciente();
                }
                return;
            }

            if (!listaSalva) {
                return;
            }

            if (!atual.id) {
                if (
                    document.readyState === "complete" &&
                    Date.now() - paginaCarregadaEm > PRAZO_PACIENTE_NA_CARGA_MS
                ) {
                    apagarListaSalva();
                }
                return;
            }

            if (atual.id !== listaSalva.paciente.id) {
                apagarListaSalva();
                return;
            }

            if (
                !document.querySelector('fieldset[wicketpath="form_dadosReceita"]') ||
                capturaAtual?.ativa
            ) {
                return;
            }

            const dados = listaSalva;
            listaSalva = null;
            restaurarListaSalva(dados);
        }

        /*
         * Lista restaurada não tem o prontuário oculto: ele é religado na
         * primeira vez que uma receita precisa dele.
         */
        function religarServidorDeReceitas(item) {
            sessaoReceitas.abrirAoConectar = item.chave;

            if (sessaoReceitas.religando) {
                return;
            }

            sessaoReceitas.religando = true;
            prepararCaptura({ manterLista: true });

            setTimeout(() => {
                if (
                    sessaoReceitas?.restaurada &&
                    sessaoReceitas.abrirAoConectar === item.chave
                ) {
                    sessaoReceitas.religando = false;
                    sessaoReceitas.abrirAoConectar = null;

                    if (painelDaReceita(item.chave)) {
                        mostrarErroNoPainel(
                            item,
                            "O prontuário não abriu a tempo.",
                            true
                        );
                    }
                }
            }, 60000);
        }

        function iframeDaSessao() {
            return sessaoReceitas
                ? document.getElementById(
                    `tm-celk-iframe-receitas-${sessaoReceitas.id}`
                )
                : null;
        }

        function tratarListaRecebida(resultado) {
            const mesmoId = sessaoReceitas?.id === resultado.id;
            /* Prontuário religado por baixo de uma lista restaurada. */
            const herdada =
                !mesmoId &&
                Boolean(sessaoReceitas?.restaurada) &&
                Boolean(sessaoReceitas.paciente?.id) &&
                sessaoReceitas.paciente.id ===
                    (resultado.paciente?.id || obterPacienteAtual().id);
            const mesmaSessao = mesmoId || herdada;
            const abrirAoConectar = mesmaSessao
                ? sessaoReceitas.abrirAoConectar
                : null;

            /* Cópia atrasada da lista parcial depois da completa: ignora. */
            if (resultado.parcial && mesmoId && !sessaoReceitas.parcial) {
                return;
            }

            liberarTelaDispensacao();

            if (resultado.parcial) {
                /*
                 * Receituário já na tela; os anexos ainda vêm. O watchdog
                 * continua valendo para essa segunda parte.
                 */
                ultimoProgressoIframe = Date.now();
                armarWatchdogIframe(resultado.id);
            } else {
                limparTemporizadores();
                solicitacaoPendenteId = null;
                ultimoProgressoIframe = 0;
                limiteAbsolutoIframe = 0;
                localStorage.removeItem(CHAVE_RESULTADO);
            }

            const pacienteAtual = obterPacienteAtual();

            if (
                resultado.paciente?.id &&
                pacienteAtual.id &&
                resultado.paciente.id !== pacienteAtual.id
            ) {
                removerIframeAuxiliar(resultado.id);
                mostrarStatus(
                    "As receitas recebidas pertencem ao paciente anterior.",
                    true
                );
                return;
            }

            registrarDiagnosticoNoConsole(resultado.diagnostico);

            for (const aviso of resultado.avisos || []) {
                console.warn("[CELK TM]", aviso);
            }

            sessaoReceitas = {
                id: resultado.id,
                paciente: resultado.paciente || pacienteAtual,
                receitas: Array.isArray(resultado.receitas)
                    ? resultado.receitas
                    : [],
                avisos: resultado.avisos || [],
                parcial: Boolean(resultado.parcial),
                /* Receitas já abertas/pré-carregadas continuam valendo. */
                cache: mesmaSessao ? sessaoReceitas.cache : new Map(),
                falhas: mesmaSessao ? sessaoReceitas.falhas : new Set(),
                gruposAbertos: mesmaSessao ? sessaoReceitas.gruposAbertos : new Set()
            };

            renderizarListaReceitas();
            salvarListaReceitas();

            /* Receita clicada enquanto o prontuário era religado. */
            if (abrirAoConectar) {
                const item = sessaoReceitas.receitas.find(
                    receita => receita.chave === abrirAoConectar
                );

                if (item) {
                    if (painelDaReceita(item.chave)) {
                        abrirReceitaDaLista(item);
                    }
                } else if (resultado.parcial) {
                    sessaoReceitas.abrirAoConectar = abrirAoConectar;
                }
            }

            if (!resultado.parcial) {
                definirEstadoBotao("importado");
            }

            /* Em segundo plano: marca a próxima dispensação dos itens. */
            obterHistoricoDispensacoesMemo();
        }

        function receitaVisivelNaLista(item) {
            return item.ativa;
        }

        function renderizarListaReceitas() {
            document.getElementById(ID_PAINEL)?.remove();

            const referencia = document.querySelector(
                'fieldset[wicketpath="form_dadosReceita"]'
            );

            if (!referencia || !sessaoReceitas) {
                return;
            }

            const { receitas, paciente, avisos } = sessaoReceitas;
            const painel = document.createElement("section");
            painel.id = ID_PAINEL;

            const titulo = document.createElement("div");
            titulo.className = "tm-celk-receitas-titulo";
            titulo.textContent = paciente?.nome
                ? `Receitas — ${paciente.nome}`
                : "Receitas";
            painel.appendChild(titulo);

            if (avisos.length) {
                const aviso = document.createElement("div");
                aviso.className = "tm-celk-lr-aviso";
                aviso.textContent =
                    "Parte do prontuário não carregou: " + avisos.join(" · ");
                painel.appendChild(aviso);
            }

            const grupos = { principal: [], sem_sus: [], vencida: [], inativa: [] };

            for (const item of receitas) {
                const lida = sessaoReceitas.cache.get(item.chave);
                const classificacao = classificarReceitaDaLista(
                    item,
                    lida?.receita?.medicamentos
                );
                item.motivoCategoria = classificacao.motivo;
                grupos[classificacao.categoria].push(item);
            }

            const principais = grupos.principal;
            const lista = document.createElement("div");
            lista.className = "tm-celk-lr-lista";

            if (!principais.length && !sessaoReceitas.parcial) {
                const vazio = document.createElement("div");
                vazio.className = "tm-celk-lr-vazio";
                vazio.textContent = "Nenhuma receita válida encontrada.";
                lista.appendChild(vazio);
            }

            principais.forEach(item => lista.appendChild(montarItemLista(item)));
            painel.appendChild(lista);

            if (sessaoReceitas.parcial) {
                const carregando = document.createElement("div");
                carregando.className = "tm-celk-lr-aviso";
                carregando.textContent = "Buscando também as receitas da Tele Saúde…";
                painel.appendChild(carregando);
            }

            /*
             * As receitas ativas são lidas em segundo plano depois que a
             * lista aparece; conforme chegam, mudam de grupo.
             */
            const pendentes = receitas.filter(
                item =>
                    item.ativa &&
                    !sessaoReceitas.cache.has(item.chave) &&
                    !sessaoReceitas.falhas?.has(item.chave)
            ).length;
            const ativas = receitas.filter(item => item.ativa).length;

            if (pendentes && !sessaoReceitas.parcial) {
                const organizando = document.createElement("div");
                organizando.className = "tm-celk-lr-progresso";
                organizando.textContent =
                    `Organizando: ${ativas - pendentes} de ${ativas} receitas lidas…`;
                painel.appendChild(organizando);
            }

            const titulos = {
                sem_sus: "sem medicamento fornecido pelo SUS",
                vencida: "vencidas (só antibiótico ou controlado)",
                inativa: "fora de Prescrito (canceladas, dispensadas…)"
            };

            sessaoReceitas.gruposAbertos = sessaoReceitas.gruposAbertos || new Set();

            for (const nome of ["sem_sus", "vencida", "inativa"]) {
                const itens = grupos[nome];

                if (!itens.length) {
                    continue;
                }

                const alternador = document.createElement("button");
                alternador.type = "button";
                alternador.className = "tm-celk-sem-item-botao";

                const listaGrupo = document.createElement("div");
                listaGrupo.className = "tm-celk-lr-lista tm-celk-lr-lista-grupo";
                listaGrupo.hidden = !sessaoReceitas.gruposAbertos.has(nome);
                itens.forEach(item => listaGrupo.appendChild(montarItemLista(item)));

                const rotular = () => {
                    alternador.textContent =
                        `${listaGrupo.hidden ? "▸" : "▾"} ${itens.length} ${titulos[nome]}`;
                };

                alternador.addEventListener("click", () => {
                    listaGrupo.hidden = !listaGrupo.hidden;

                    if (listaGrupo.hidden) {
                        sessaoReceitas.gruposAbertos.delete(nome);
                    } else {
                        sessaoReceitas.gruposAbertos.add(nome);
                    }

                    salvarListaReceitas();
                    rotular();
                });

                rotular();
                painel.append(alternador, listaGrupo);
            }

            referencia.parentNode.insertBefore(painel, referencia);
        }

        function montarItemLista(item) {
            const botao = document.createElement("button");
            botao.type = "button";
            botao.className = "tm-celk-lr-item";
            botao.dataset.chave = item.chave;

            if (sessaoReceitas?.cache.has(item.chave)) {
                botao.classList.add("tm-celk-lr-aberta");
            }

            /*
             * Só data e tipo, um embaixo do outro. Profissional, origem e
             * validade ficam na dica (passar o mouse) e no painel.
             */
            const partes = [
                ["tm-celk-lr-data", item.dataHora ? item.dataHora.slice(0, 10) : "Sem data"],
                [
                    "tm-celk-lr-tipo",
                    item.tipoReceita ||
                        (item.origemReceita === "tele_saude" ? "Tele Saúde" : "Tipo não informado")
                ]
            ];

            for (const [classe, texto] of partes) {
                const span = document.createElement("span");
                span.className = classe;
                span.textContent = texto;
                botao.appendChild(span);
            }

            botao.title = [
                item.dataHora,
                item.tipoReceita,
                item.origemReceita === "tele_saude" ? "Tele Saúde" : item.profissional,
                item.descricao,
                item.motivoCategoria ||
                    (item.estadoValidade === "vencida"
                        ? `Vencida em ${item.validadeAte}`
                        : item.rotuloValidade)
            ].filter(Boolean).join(" — ");

            botao.addEventListener("click", () => abrirReceitaDaLista(item));
            return botao;
        }

        /* ---------- pedido ao prontuário escondido ---------- */

        function cancelarPedidoReceita() {
            if (!pedidoReceita) {
                return;
            }

            clearTimeout(pedidoReceita.timeout);
            clearInterval(pedidoReceita.reenvio);
            pedidoReceita = null;
        }

        function enviarPedidoReceita() {
            const iframe = iframeDaSessao();

            if (!pedidoReceita || !iframe?.contentWindow) {
                return;
            }

            try {
                iframe.contentWindow.postMessage(
                    {
                        tipo: "tm-celk-abrir-receita",
                        idComando: pedidoReceita.idComando,
                        chave: pedidoReceita.chave
                    },
                    location.origin
                );
            } catch (erro) {
                console.warn("[CELK TM] Pedido não enviado:", erro);
            }
        }

        function abrirReceitaDaLista(item) {
            if (!sessaoReceitas) {
                return;
            }

            const pacienteAtual = obterPacienteAtual();

            abrirPainelReceita(item);

            if (
                sessaoReceitas.paciente?.id &&
                pacienteAtual.id &&
                sessaoReceitas.paciente.id !== pacienteAtual.id
            ) {
                mostrarErroNoPainel(
                    item,
                    "O paciente da tela mudou. Clique em Importar Receitas de novo.",
                    false
                );
                return;
            }

            const pronta = sessaoReceitas.cache.get(item.chave);

            if (pronta && !pronta.restaurada) {
                preencherPainelReceita(pronta);
                return;
            }

            if (pronta) {
                /* Itens já lidos aparecem na hora; o PDF vem em seguida. */
                preencherPainelReceita(pronta);
                const documento = painelDaReceita(item.chave)
                    ?.querySelector(".tm-celk-pr-documento");

                if (documento) {
                    documento.textContent = "Carregando o PDF da receita…";
                }
            }

            if (!iframeDaSessao() && sessaoReceitas.restaurada) {
                religarServidorDeReceitas(item);
                return;
            }

            if (!iframeDaSessao()) {
                mostrarErroNoPainel(
                    item,
                    "O prontuário foi fechado. Clique em Importar Receitas de novo.",
                    false
                );
                return;
            }

            cancelarPedidoReceita();

            pedidoReceita = {
                idComando:
                    Date.now() + "_" + Math.random().toString(36).slice(2, 8),
                chave: item.chave,
                item,
                recebido: false,
                inicio: performance.now()
            };

            pedidoReceita.timeout = setTimeout(() => {
                const pedido = pedidoReceita;
                cancelarPedidoReceita();
                mostrarErroNoPainel(
                    pedido.item,
                    "A receita não abriu em 40 segundos.",
                    true
                );
            }, TEMPO_ESPERA_RECEITA_MS);

            /*
             * O prontuário pode estar no meio de uma recarga e perder a
             * mensagem: reenvia até ele confirmar o recebimento.
             */
            pedidoReceita.reenvio = setInterval(() => {
                if (pedidoReceita?.recebido) {
                    clearInterval(pedidoReceita.reenvio);
                    return;
                }

                enviarPedidoReceita();
            }, INTERVALO_REENVIO_PEDIDO_MS);

            enviarPedidoReceita();
        }

        /*
         * Segurança extra: se algo dentro do prontuário oculto (o próprio
         * Wicket, por exemplo) pegar o foco, devolve à dispensação.
         */
        function protegerFocoDaDispensacao() {
            let ultimoFoco = null;

            document.addEventListener("focusin", evento => {
                if (!evento.target?.closest?.("iframe[data-tm-celk-solicitacao]")) {
                    ultimoFoco = evento.target;
                }
            }, true);

            window.addEventListener("blur", () => {
                setTimeout(() => {
                    const ativo = document.activeElement;

                    if (!ativo?.matches?.("iframe[data-tm-celk-solicitacao]")) {
                        return;
                    }

                    if (ultimoFoco?.isConnected) {
                        ultimoFoco.focus({ preventScroll: true });
                    } else {
                        ativo.blur();
                    }
                }, 0);
            });
        }

        function instalarRecebedorDoProntuario() {
            protegerFocoDaDispensacao();
            window.addEventListener("message", evento => {
                const dados = evento.data;

                if (
                    evento.origin !== location.origin ||
                    typeof dados?.tipo !== "string" ||
                    !dados.tipo.startsWith("tm-celk-")
                ) {
                    return;
                }

                const iframe = iframeDaSessao();

                if (!iframe || evento.source !== iframe.contentWindow) {
                    return;
                }

                if (dados.tipo === "tm-celk-servidor-pronto") {
                    if (pedidoReceita && !pedidoReceita.recebido) {
                        enviarPedidoReceita();
                    }
                    return;
                }

                if (dados.tipo === "tm-celk-receita-recebida") {
                    if (pedidoReceita?.idComando === dados.idComando) {
                        pedidoReceita.recebido = true;
                    }
                    return;
                }

                if (dados.tipo === "tm-celk-receita") {
                    receberReceitaAberta(dados);
                }
            });
        }

        function receberReceitaAberta(dados) {
            /*
             * Chega tanto a resposta de um clique quanto a da pré-carga. Casa
             * pela chave: se a receita pedida estava sendo pré-carregada, é
             * essa resposta que abre o painel.
             */
            const doPedido =
                pedidoReceita &&
                (dados.idComando === pedidoReceita.idComando ||
                    dados.chave === pedidoReceita.chave);
            const item = doPedido
                ? pedidoReceita.item
                : sessaoReceitas?.receitas.find(
                      receita => receita.chave === dados.chave
                  );

            if (!item) {
                return;
            }

            const inicio = doPedido ? pedidoReceita.inicio : null;

            if (doPedido) {
                cancelarPedidoReceita();
            }

            console.info(
                `[CELK TM] Receita ${item.dataHora} ` +
                (dados.preCarga ? "pré-carregada" : "aberta") +
                (inicio !== null
                    ? ` — na tela em ${Math.round(performance.now() - inicio)} ms`
                    : ""),
                dados.diagnostico?.etapas || ""
            );

            if (!dados.sucesso) {
                if (sessaoReceitas) {
                    sessaoReceitas.falhas = sessaoReceitas.falhas || new Set();
                    sessaoReceitas.falhas.add(item.chave);
                    salvarListaReceitas();
                    renderizarListaReceitas();
                }

                if (doPedido) {
                    mostrarErroNoPainel(item, dados.erro || "Falha ao abrir.", true);
                }
                return;
            }

            const lida = dados.receita || {};
            const receita = aplicarValidade({
                ...item,
                ...lida,
                dataHora: lida.dataHora || item.dataHora,
                tipoReceita: lida.tipoReceita || item.tipoReceita,
                profissional: limparNomeProfissional(
                    lida.profissional || item.profissional || ""
                ),
                situacao: item.situacao,
                medicamentos: Array.isArray(lida.medicamentos)
                    ? lida.medicamentos
                    : []
            });

            const aberta = {
                receita,
                pdf: dados.pdf || null,
                textoRelatorio: dados.textoRelatorio || ""
            };

            sessaoReceitas?.cache.set(item.chave, aberta);
            sessaoReceitas?.falhas?.delete(item.chave);
            salvarListaReceitas();

            /* A receita lida pode mudar de grupo (sem SUS, vencida). */
            renderizarListaReceitas();

            if (doPedido) {
                preencherPainelReceita(aberta);
            }

            /* Próxima dispensação dos itens, quando o histórico chegar. */
            enriquecerReceitasComHistoricoDispensacoes([receita])
                .then(atualizou => {
                    if (atualizou) {
                        atualizarTabelaDoPainel(aberta);
                    }
                })
                .catch(() => {});
        }

        /* ---------- painel ---------- */

        function painelDaReceita(chave) {
            const painel = document.getElementById(ID_PAINEL_RECEITA);
            return painel?.dataset.chave === chave ? painel : null;
        }

        function abrirPainelReceita(item) {
            document.getElementById(ID_PAINEL_RECEITA)?.remove();

            const fundo = document.createElement("div");
            fundo.id = ID_PAINEL_RECEITA;
            fundo.className = "tm-celk-pr-fundo";
            fundo.dataset.chave = item.chave;
            fundo.innerHTML = `
                <div class="tm-celk-pr-caixa" role="dialog" aria-modal="true">
                    <div class="tm-celk-pr-cabecalho">
                        <strong class="tm-celk-pr-titulo"></strong>
                        <button type="button" class="tm-celk-pr-x" data-acao="fechar" title="Fechar">×</button>
                    </div>
                    <div class="tm-celk-pr-corpo">
                        <div class="tm-celk-pr-documento">
                            <div class="tm-celk-pr-carregando">Abrindo a receita…</div>
                        </div>
                        <div class="tm-celk-pr-lado">
                            <div class="tm-celk-modal-dados"></div>
                            <div class="tm-celk-pr-mensagem" hidden></div>
                            <div class="tm-celk-tabela-wrap"></div>
                        </div>
                    </div>
                    <div class="tm-celk-pr-rodape">
                        <button type="button" data-acao="tentar" hidden>Tentar novamente</button>
                        <button type="button" data-acao="gerar" class="tm-celk-botao-editar" disabled>Gerar dispensação</button>
                        <button type="button" data-acao="fechar">Fechar</button>
                    </div>
                </div>
            `;

            fundo.querySelector(".tm-celk-pr-titulo").textContent =
                `Receita de ${item.dataHora || "data não informada"}` +
                (item.tipoReceita ? ` — ${item.tipoReceita}` : "");

            preencherDadosDoPainel(fundo, item);

            const fechar = () => {
                if (pedidoReceita?.chave === item.chave) {
                    cancelarPedidoReceita();
                }
                fundo.remove();
                document.removeEventListener("keydown", aoTeclar, true);
            };

            const aoTeclar = evento => {
                if (evento.key === "Escape" && fundo.isConnected) {
                    evento.stopPropagation();
                    fechar();
                }
            };

            document.addEventListener("keydown", aoTeclar, true);

            fundo.addEventListener("click", evento => {
                const acao = evento.target.closest("[data-acao]")?.dataset.acao;

                if (evento.target === fundo || acao === "fechar") {
                    fechar();
                    return;
                }

                if (acao === "tentar") {
                    abrirReceitaDaLista(item);
                    return;
                }

                if (acao === "gerar") {
                    const aberta = sessaoReceitas?.cache.get(item.chave);
                    publicarReceitaParaEdicao(
                        aberta?.receita || { ...item, medicamentos: [] },
                        sessaoReceitas?.paciente
                    );
                    fechar();
                }
            });

            document.body.appendChild(fundo);
            return fundo;
        }

        function preencherDadosDoPainel(painel, receita) {
            const dados = [
                ["Data", receita.dataHora],
                ["Tipo", receita.tipoReceita],
                ["Origem", receita.origemReceita === "tele_saude" ? "Tele Saúde (anexo)" : "Receituário"],
                ["Unidade", receita.unidade],
                ["Profissional", receita.profissional],
                ["Validade", receita.validadeAte
                    ? `${receita.rotuloValidade} — até ${receita.validadeAte}` +
                      (receita.estadoValidade === "vencida" ? " (VENCIDA)" : "")
                    : "Tipo não reconhecido: confira a validade"],
                ["Código validador", receita.codigoValidador]
            ].filter(([, valor]) => valor);

            const area = painel.querySelector(".tm-celk-modal-dados");
            area.textContent = "";

            for (const [rotulo, valor] of dados) {
                const linha = document.createElement("div");
                const forte = document.createElement("strong");
                forte.textContent = `${rotulo}: `;
                linha.append(forte, document.createTextNode(valor));
                area.appendChild(linha);
            }
        }

        function mostrarMensagemNoPainel(painel, texto, erro) {
            const caixa = painel.querySelector(".tm-celk-pr-mensagem");
            caixa.hidden = !texto;
            caixa.textContent = texto || "";
            caixa.classList.toggle("tm-celk-pr-erro", Boolean(erro));
        }

        function mostrarErroNoPainel(item, mensagem, podeTentar) {
            const painel = painelDaReceita(item.chave);

            if (!painel) {
                return;
            }

            painel.querySelector(".tm-celk-pr-documento").textContent = "";
            mostrarMensagemNoPainel(painel, mensagem, true);
            painel.querySelector('[data-acao="tentar"]').hidden = !podeTentar;

            /* Sem o PDF, ainda dá para dispensar digitando os itens. */
            painel.querySelector('[data-acao="gerar"]').disabled = !podeTentar;
        }

        function preencherPainelReceita(aberta) {
            const painel = painelDaReceita(aberta.receita.chave);

            if (!painel) {
                return;
            }

            const { receita } = aberta;
            preencherDadosDoPainel(painel, receita);
            painel.querySelector('[data-acao="tentar"]').hidden = true;
            painel.querySelector('[data-acao="gerar"]').disabled = false;

            const mensagens = [];

            if (!receita.medicamentos.length) {
                mensagens.push(
                    "Nenhum medicamento foi lido desta receita. Confira o PDF " +
                    "e adicione os itens no próximo passo."
                );
            }

            if (receita.erroRelatorio) {
                mensagens.push(`Relatório: ${receita.erroRelatorio}`);
            }

            mostrarMensagemNoPainel(painel, mensagens.join(" "), false);
            atualizarTabelaDoPainel(aberta);

            const documento = painel.querySelector(".tm-celk-pr-documento");
            documento.textContent = "";

            if (aberta.pdf) {
                renderizarPdfNoPainel(documento, aberta.pdf).catch(erro => {
                    documento.textContent =
                        "Não foi possível exibir o PDF: " +
                        (erro?.message || String(erro));
                });
            } else if (aberta.textoRelatorio) {
                const pre = document.createElement("pre");
                pre.className = "tm-celk-pr-texto";
                pre.textContent = montarLinhasDoRelatorioTexto(
                    aberta.textoRelatorio
                ).join("\n");
                documento.appendChild(pre);
            } else {
                documento.textContent =
                    "O documento da receita não foi obtido. Os itens vieram do Receituário.";
            }
        }

        function atualizarTabelaDoPainel(aberta) {
            const painel = painelDaReceita(aberta.receita.chave);

            if (!painel) {
                return;
            }

            const area = painel.querySelector(".tm-celk-tabela-wrap");
            area.textContent = "";

            const tabela = document.createElement("table");
            tabela.className = "tm-celk-tabela-medicamentos";
            const cabecalho = tabela.createTHead().insertRow();

            for (const titulo of ["Medicamento", "Posologia", "Qtd.", "Situação", "Próx. dispensação"]) {
                const th = document.createElement("th");
                th.textContent = titulo;
                cabecalho.appendChild(th);
            }

            const corpo = tabela.createTBody();

            for (const medicamento of aberta.receita.medicamentos) {
                const linha = corpo.insertRow();

                if (normalizar(medicamento.situacao) === "CANCELADO") {
                    linha.className = "tm-celk-item-cancelado";
                }

                for (const valor of [
                    medicamento.nome,
                    medicamento.posologia,
                    [medicamento.quantidade, medicamento.unidade].filter(Boolean).join(" "),
                    medicamento.situacao,
                    medicamento.proximaDispensacao
                ]) {
                    linha.insertCell().textContent = valor || "";
                }
            }

            if (!aberta.receita.medicamentos.length) {
                const celula = corpo.insertRow().insertCell();
                celula.colSpan = 5;
                celula.textContent = "Nenhum medicamento lido.";
            }

            area.appendChild(tabela);
        }

        /*
         * Desenha o PDF em <canvas>, página por página, na largura do painel.
         * Uma cópia dos bytes vai para o PDF.js, que consome o buffer: o
         * original fica no cache para reabrir a receita sem nova consulta.
         */
        async function renderizarPdfNoPainel(container, bytes) {
            const biblioteca = window.pdfjsLib;

            if (!biblioteca?.getDocument) {
                throw new Error("a biblioteca de PDF não foi carregada");
            }

            const pdf = await biblioteca.getDocument({
                data: new Uint8Array(bytes.slice(0))
            }).promise;

            try {
                const largura = Math.max(320, container.clientWidth - 24);
                const escalaTela = window.devicePixelRatio || 1;

                for (let numero = 1; numero <= pdf.numPages; numero += 1) {
                    if (!container.isConnected) {
                        return;
                    }

                    const pagina = await pdf.getPage(numero);
                    const base = pagina.getViewport({ scale: 1 });
                    const viewport = pagina.getViewport({
                        scale: largura / base.width
                    });
                    const folha = document.createElement("div");
                    folha.className = "tm-celk-pr-folha";
                    folha.style.width = `${Math.floor(viewport.width)}px`;
                    folha.style.height = `${Math.floor(viewport.height)}px`;

                    const canvas = document.createElement("canvas");
                    canvas.className = "tm-celk-pr-pagina";
                    canvas.width = Math.floor(viewport.width * escalaTela);
                    canvas.height = Math.floor(viewport.height * escalaTela);
                    canvas.style.width = `${Math.floor(viewport.width)}px`;
                    canvas.style.height = `${Math.floor(viewport.height)}px`;
                    folha.appendChild(canvas);
                    container.appendChild(folha);

                    await pagina.render({
                        canvasContext: canvas.getContext("2d"),
                        viewport,
                        transform: escalaTela !== 1
                            ? [escalaTela, 0, 0, escalaTela, 0, 0]
                            : null
                    }).promise;

                    await adicionarCamadaDeTexto(biblioteca, pagina, viewport, folha);
                }
            } finally {
                pdf.destroy().catch(() => {});
            }
        }

        /*
         * Texto selecionável: a camada de texto do PDF.js fica transparente
         * por cima da imagem, nas mesmas posições. Vem depois do desenho e
         * leva poucos milissegundos; se falhar, a página continua visível.
         */
        async function adicionarCamadaDeTexto(biblioteca, pagina, viewport, folha) {
            if (typeof biblioteca.renderTextLayer !== "function") {
                return;
            }

            try {
                const camada = document.createElement("div");
                camada.className = "tm-celk-pr-camada-texto";
                camada.style.setProperty("--scale-factor", String(viewport.scale));
                folha.appendChild(camada);

                await biblioteca.renderTextLayer({
                    textContentSource: await pagina.getTextContent(),
                    container: camada,
                    viewport,
                    textDivs: []
                }).promise;

                /*
                 * Como no visualizador do PDF.js: um bloco no fim da camada
                 * que, enquanto o botão do mouse está apertado, cobre os
                 * espaços vazios. Sem ele, arrastar por um espaço entre
                 * linhas selecionava a página inteira de uma vez.
                 */
                const fim = document.createElement("div");
                fim.className = "tm-celk-pr-fim-texto";
                camada.appendChild(fim);
                camada.addEventListener("mousedown", () => {
                    fim.classList.add("tm-celk-ativo");
                });
                document.addEventListener("mouseup", () => {
                    fim.classList.remove("tm-celk-ativo");
                });
            } catch (erro) {
                console.warn("[CELK TM] Camada de texto do PDF indisponível:", erro);
            }
        }

        function renderizarReceitas(receitas, paciente) {
            document.getElementById(ID_PAINEL)?.remove();

            const referencia = document.querySelector(
                'fieldset[wicketpath="form_dadosReceita"]'
            );

            if (!referencia) {
                return;
            }

            const painel = document.createElement("section");
            painel.id = ID_PAINEL;

            const receitasPrescritas = receitas.filter(
                receita => normalizar(receita.situacao) === "PRESCRITO"
            );

            const titulo = document.createElement("div");
            titulo.className = "tm-celk-receitas-titulo";
            titulo.textContent = paciente?.nome
                ? `Receitas encontradas — ${paciente.nome}`
                : "Receitas encontradas";
            painel.appendChild(titulo);

            const lista = document.createElement("div");
            lista.className = "tm-celk-receitas-lista";

            if (!receitasPrescritas.length) {
                const vazio = document.createElement("div");
                vazio.textContent = "Nenhuma receita com situação Prescrito foi encontrada.";
                lista.appendChild(vazio);
            }

            /*
             * Receitas sem nenhum item do catálogo saem da lista principal,
             * mas continuam importadas e a um clique de distância. O catálogo
             * cobre só o que teve movimento no período do relatório, então
             * descartá-las de vez poderia esconder uma receita legítima.
             */
            const comItemFornecido = [];
            const semItemFornecido = [];

            for (const receita of receitasPrescritas) {
                receita.itensFornecidos = contarItensFornecidos(
                    receita.medicamentos
                );

                (receita.itensFornecidos.length
                    ? comItemFornecido
                    : semItemFornecido
                ).push(receita);
            }

            for (const receita of comItemFornecido) {
                lista.appendChild(montarCartaoReceita(receita, paciente));
            }

            painel.appendChild(lista);

            if (semItemFornecido.length) {
                painel.appendChild(
                    montarAlternadorSemItemFornecido(
                        semItemFornecido,
                        paciente
                    )
                );
            }

            referencia.parentNode.insertBefore(painel, referencia);
        }

        /*
         * Linha "N receita(s) sem item fornecido — mostrar". As receitas são
         * montadas só quando reveladas, e a lista some ao ser recolhida.
         */
        function montarAlternadorSemItemFornecido(receitas, paciente) {
            const area = document.createElement("div");
            area.className = "tm-celk-sem-item";

            const alternador = document.createElement("button");
            alternador.type = "button";
            alternador.className = "tm-celk-sem-item-botao";

            const lista = document.createElement("div");
            lista.className = "tm-celk-receitas-lista";
            lista.hidden = true;

            const rotular = () => {
                const plural = receitas.length > 1 ? "s" : "";
                alternador.textContent =
                    `${receitas.length} receita${plural} sem item fornecido — ` +
                    (lista.hidden ? "mostrar" : "ocultar");
            };

            alternador.addEventListener("click", () => {
                if (lista.hidden && !lista.childElementCount) {
                    for (const receita of receitas) {
                        lista.appendChild(
                            montarCartaoReceita(receita, paciente)
                        );
                    }
                }

                lista.hidden = !lista.hidden;
                rotular();
            });

            rotular();
            area.appendChild(alternador);
            area.appendChild(lista);
            return area;
        }

        function montarCartaoReceita(receita, paciente) {
            const botao = document.createElement("button");
            botao.type = "button";
            botao.className = "tm-celk-receita-card";

            const profissionalCompleto =
                receita.profissional ||
                "Profissional não informado";
            const profissionalCard =
                simplificarProfissionalDoCard(
                    profissionalCompleto
                );

            const medicamentosBloqueados =
                (receita.medicamentos || [])
                    .filter(item =>
                        Boolean(
                            item.proximaDispensacao
                        )
                    )
                    .map(item =>
                        `${item.nome}: ${item.proximaDispensacao}`
                    );

            const fornecidos = receita.itensFornecidos || [];

            botao.innerHTML = `
                <strong class="tm-celk-card-data">${escapeHtml(receita.dataHora || "Sem data")}</strong>
                <span class="tm-celk-card-tipo">${escapeHtml(receita.tipoReceita || "Tipo não informado")}</span>
                <small
                    class="tm-celk-card-profissional"
                    title="${escapeHtml(profissionalCompleto)}"
                >${escapeHtml(profissionalCard)}</small>
                ${
                    fornecidos.length
                        ? `<small
                              class="tm-celk-card-fornecidos"
                              title="${escapeHtml(fornecidos.join(" | "))}"
                          >${fornecidos.length} no estoque</small>`
                        : ""
                }
                ${
                    receita.proximaDispensacao
                        ? `<small
                              class="tm-celk-card-proxima"
                              title="${escapeHtml(medicamentosBloqueados.join(" | "))}"
                          >Próx. dispensação: ${escapeHtml(receita.proximaDispensacao)}${
                              (receita.proximasDispensacoes || []).length > 1
                                  ? ` (+${receita.proximasDispensacoes.length - 1})`
                                  : ""
                          }</small>`
                        : ""
                }
                ${
                    receita.codigoValidador
                        ? `<small class="tm-celk-card-codigo">Código: ${escapeHtml(receita.codigoValidador)}</small>`
                        : ""
                }
            `;

            botao.addEventListener("click", () => {
                abrirModalReceita(receita, paciente);
            });

            return botao;
        }

        function simplificarProfissionalDoCard(
            valor
        ) {
            return normalizarEspacos(
                String(valor || "")
                    .replace(
                        /\s+(?:CRM(?:[A-Z]{2})?|CREMERS?|CRO(?:[A-Z]{2})?|COREN(?:-[A-Z]{2})?|CRF(?:-[A-Z]{2})?)\s*[-:]?\s*\d+\b.*$/i,
                        ""
                    )
                    .replace(
                        /\s*\(\d+\)\s*$/,
                        ""
                    )
            ) || "Profissional não informado";
        }

        function abrirModalReceita(receita, paciente) {
            document.getElementById(ID_MODAL)?.remove();

            const fundo = document.createElement("div");
            fundo.id = ID_MODAL;
            fundo.className = "tm-celk-modal-fundo";

            const medicamentos = receita.medicamentos
                .map(item => {
                    const cancelado = normalizar(item.situacao) === "CANCELADO";

                    return `
                        <tr class="${cancelado ? "tm-celk-item-cancelado" : ""}">
                            <td>${escapeHtml(item.nome)}</td>
                            <td>${escapeHtml(item.posologia)}</td>
                            <td>${escapeHtml(item.quantidade)}</td>
                            <td>${escapeHtml(item.situacao)}</td>
                            <td>${escapeHtml(item.proximaDispensacao || "")}</td>
                        </tr>
                    `;
                })
                .join("");

            fundo.innerHTML = `
                <div class="tm-celk-modal-caixa" role="dialog" aria-modal="true">
                    <h2>Detalhes da receita</h2>
                    <div class="tm-celk-modal-dados">
                        <div><strong>Data:</strong> ${escapeHtml(receita.dataHora)}</div>
                        <div><strong>Tipo:</strong> ${escapeHtml(receita.tipoReceita)}</div>
                        <div><strong>Unidade:</strong> ${escapeHtml(
                            receita.unidade || "Não identificada"
                        )}</div>
                        <div><strong>Profissional:</strong> ${escapeHtml(limparNomeProfissional(receita.profissional))}</div>
                        ${
                            receita.proximaDispensacao
                                ? `<div><strong>Próxima dispensação:</strong> ${escapeHtml(receita.proximaDispensacao)}</div>`
                                : ""
                        }
                        ${
                            receita.validadeAte
                                ? `<div><strong>Validade:</strong> ${escapeHtml(receita.rotuloValidade || "")} — até ${escapeHtml(receita.validadeAte)}</div>`
                                : ""
                        }
                        ${
                            receita.codigoValidador
                                ? `<div><strong>Código validador:</strong> ${escapeHtml(receita.codigoValidador)}</div>`
                                : ""
                        }
                        ${
                            receita.erroUnidade
                                ? `<div><strong>Falha na unidade:</strong> ${escapeHtml(receita.erroUnidade)}</div>`
                                : ""
                        }
                        ${
                            receita.erroRelatorio
                                ? `<div><strong>Falha no relatório:</strong> ${escapeHtml(receita.erroRelatorio)}</div>`
                                : ""
                        }
                    </div>
                    <div class="tm-celk-tabela-wrap">
                        <table class="tm-celk-tabela-medicamentos">
                            <thead>
                                <tr>
                                    <th>Medicamento</th>
                                    <th>Posologia</th>
                                    <th>Prescrito</th>
                                    <th>Situação</th>
                                    <th>Próx. dispensação</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${medicamentos || '<tr><td colspan="5">Nenhum medicamento carregado.</td></tr>'}
                            </tbody>
                        </table>
                    </div>
                    <div class="tm-celk-modal-acoes">
                        <button type="button" data-acao="editar" class="tm-celk-botao-editar">
                            Editar
                        </button>
                        <button type="button" data-acao="fechar">Fechar</button>
                    </div>
                </div>
            `;

            fundo.addEventListener("click", evento => {
                const botaoEditar = evento.target.closest(
                    '[data-acao="editar"]'
                );

                if (botaoEditar) {
                    publicarReceitaParaEdicao(receita, paciente);
                    fundo.remove();
                    return;
                }

                if (
                    evento.target === fundo ||
                    evento.target.closest('[data-acao="fechar"]')
                ) {
                    fundo.remove();
                }
            });

            document.body.appendChild(fundo);
        }

        function publicarReceitaParaEdicao(receita, pacientePainel) {
            const pacienteAtual = obterPacienteAtual();
            const pacienteReferencia = {
                /*
                 * Estes dados servem somente para comparação.
                 * O módulo de preenchimento nunca altera o paciente.
                 */
                id: String(
                    pacientePainel?.id || pacienteAtual.id || ""
                ).trim(),
                nome: normalizarEspacos(
                    pacientePainel?.nome || pacienteAtual.nome || ""
                )
            };

            const payload = {
                versao: 1,
                origem: "celk-carregar-receitas",
                publicadoEm: Date.now(),
                pacienteReferencia,
                receita: {
                    dataHora: receita.dataHora || "",
                    tipoReceita: receita.tipoReceita || "",
                    unidade: receita.unidade || "",
                    profissional:
                        limparNomeProfissional(
                            receita.profissional
                        ),
                    codigoValidador:
                        receita.codigoValidador || "",
                    categoriaValidade:
                        receita.categoriaValidade || "",
                    rotuloValidade:
                        receita.rotuloValidade || "",
                    validadeAte:
                        receita.validadeAte || "",
                    medicamentos: Array.isArray(receita.medicamentos)
                        ? receita.medicamentos.map(item => ({
                              nome: item.nome || "",
                              posologia: item.posologia || "",
                              quantidade: item.quantidade || "",
                              unidade: item.unidade || "",
                              situacao: item.situacao || "",
                              proximaDispensacao:
                                  item.proximaDispensacao || "",
                              dataUltimaDispensacao:
                                  item.dataUltimaDispensacao || ""
                          }))
                        : []
                }
            };

            window.__CELK_RECEITA_PARA_EDICAO__ = payload;

            try {
                localStorage.setItem(
                    CHAVE_RECEITA_EDICAO,
                    JSON.stringify(payload)
                );
            } catch (erro) {
                console.warn(
                    "[CELK TM] Não foi possível salvar a receita para edição:",
                    erro
                );
            }

            window.dispatchEvent(
                new CustomEvent(EVENTO_EDITAR_RECEITA, {
                    detail: payload
                })
            );

            mostrarStatus(
                "Receita enviada para o módulo de preenchimento.",
                false
            );
        }

        function adicionarEstilos() {
            if (document.getElementById("tm-celk-estilos-receitas")) {
                return;
            }

            const estilo = document.createElement("style");
            estilo.id = "tm-celk-estilos-receitas";
            estilo.textContent = `
                html.${CLASSE_CONSULTANDO_HISTORICO} [id^="_wicket_window_"],
                html.${CLASSE_CONSULTANDO_HISTORICO} .w_right,
                html.${CLASSE_CONSULTANDO_HISTORICO} .w_left,
                html.${CLASSE_CONSULTANDO_HISTORICO} .w_top,
                html.${CLASSE_CONSULTANDO_HISTORICO} .w_bottom {
                    visibility: hidden !important;
                    opacity: 0 !important;
                    pointer-events: none !important;
                }
                #${ID_PAINEL} {
                    margin: 10px 0;
                    padding: 10px;
                    border: 1px solid #9e9e9e;
                    border-radius: 5px;
                    background: #f5f5f5;
                }
                .tm-celk-receitas-titulo {
                    font-size: 14px;
                    font-weight: bold;
                    margin-bottom: 4px;
                }
                .tm-celk-receitas-lista {
                    display: grid;
                    grid-template-columns: repeat(auto-fill, 205px);
                    grid-auto-rows: 100px;
                    gap: 5px;
                    max-height: 272px;
                    overflow-y: auto;
                    align-content: start;
                    padding-right: 4px;
                }
                .tm-celk-receita-card {
                    display: flex;
                    flex-direction: column;
                    width: 205px;
                    height: 100px;
                    box-sizing: border-box;
                    overflow: hidden;
                    padding: 5px 7px;
                    border: 1px solid #777;
                    border-radius: 4px;
                    background: #fff;
                    cursor: pointer;
                    text-align: left;
                    font-size: 10px;
                    line-height: 1.15;
                }
                .tm-celk-receita-card:hover {
                    background: #e8f0fe;
                    border-color: #3367d6;
                }
                .tm-celk-receita-card strong,
                .tm-celk-receita-card span,
                .tm-celk-receita-card small {
                    display: block;
                    min-width: 0;
                    margin: 0 0 2px;
                    overflow: hidden;
                }
                .tm-celk-card-data {
                    font-size: 10.5px;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                }
                .tm-celk-card-tipo {
                    font-size: 10px;
                    font-weight: 600;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                }
                .tm-celk-card-profissional {
                    display: -webkit-box !important;
                    min-height: 23px;
                    font-size: 9.5px;
                    line-height: 1.15;
                    -webkit-line-clamp: 2;
                    -webkit-box-orient: vertical;
                }
                .tm-celk-card-proxima {
                    font-size: 9px;
                    color: #a04700;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                }
                .tm-celk-card-fornecidos {
                    font-size: 9px;
                    font-weight: bold;
                    color: #1b5e20;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                }
                .tm-celk-card-codigo {
                    margin-top: auto !important;
                    font-size: 9px;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                }
                .tm-celk-sem-item {
                    margin-top: 6px;
                    border-top: 1px dashed #b0b0b0;
                    padding-top: 6px;
                }
                .tm-celk-sem-item-botao {
                    padding: 2px 8px;
                    border: 1px solid #9e9e9e;
                    border-radius: 3px;
                    background: #eee;
                    color: #444;
                    cursor: pointer;
                    font-size: 10px;
                }
                .tm-celk-sem-item-botao:hover {
                    background: #e0e0e0;
                }
                .tm-celk-sem-item .tm-celk-receitas-lista {
                    margin-top: 6px;
                    max-height: 210px;
                }
                .tm-celk-modal-fundo {
                    position: fixed;
                    inset: 0;
                    z-index: 999999;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    padding: 20px;
                    background: rgba(0, 0, 0, 0.55);
                }
                .tm-celk-modal-caixa {
                    width: min(950px, 96vw);
                    max-height: 90vh;
                    overflow: auto;
                    padding: 18px;
                    border-radius: 6px;
                    background: #fff;
                    color: #222;
                }
                .tm-celk-modal-caixa h2 {
                    margin: 0 0 12px;
                }
                .tm-celk-modal-dados {
                    display: grid;
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                    gap: 6px 14px;
                    margin-bottom: 14px;
                }
                .tm-celk-tabela-wrap {
                    overflow-x: auto;
                }
                .tm-celk-tabela-medicamentos {
                    width: 100%;
                    border-collapse: collapse;
                }
                .tm-celk-tabela-medicamentos th,
                .tm-celk-tabela-medicamentos td {
                    padding: 7px;
                    border: 1px solid #bbb;
                    vertical-align: top;
                }
                .tm-celk-item-cancelado {
                    background: rgba(211, 47, 47, 0.12);
                    text-decoration: line-through;
                }
                .tm-celk-modal-acoes {
                    margin-top: 14px;
                    text-align: right;
                }
                .tm-celk-modal-acoes button {
                    margin-left: 7px;
                    padding: 6px 16px;
                    cursor: pointer;
                }
                .tm-celk-modal-acoes .tm-celk-botao-editar {
                    border: 1px solid #1557a0;
                    border-radius: 4px;
                    background: #1976d2;
                    color: #fff;
                    font-weight: bold;
                }
                .tm-celk-modal-acoes .tm-celk-botao-editar:hover {
                    background: #125ea8;
                }
                @media (max-width: 700px) {
                    .tm-celk-modal-dados {
                        grid-template-columns: 1fr;
                    }
                }

                /* Lista rápida */
                .tm-celk-lr-aviso {
                    margin: 4px 0 6px;
                    color: #8d4b00;
                    font-size: 12px;
                }
                .tm-celk-lr-lista[hidden] { display: none !important; }
                .tm-celk-lr-lista {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 6px;
                    margin: 6px 0;
                }
                .tm-celk-lr-vazio {
                    color: #666;
                    font-size: 12px;
                }
                /*
                 * !important: o CSS do CELK dá altura fixa e line-height a
                 * <button>, e o tipo da receita vazava para fora do cartão.
                 */
                .tm-celk-lr-item {
                    display: inline-flex !important;
                    flex-direction: column !important;
                    align-items: flex-start !important;
                    justify-content: center !important;
                    gap: 2px !important;
                    width: auto !important;
                    min-width: 112px !important;
                    height: auto !important;
                    min-height: 0 !important;
                    margin: 0 !important;
                    padding: 6px 10px !important;
                    border: 1px solid #90caf9 !important;
                    border-radius: 6px !important;
                    background: #fff !important;
                    background-image: none !important;
                    box-shadow: none !important;
                    color: #0d47a1 !important;
                    font: 12px/1.3 "Segoe UI", Tahoma, sans-serif !important;
                    text-shadow: none !important;
                    text-align: left !important;
                    white-space: nowrap !important;
                    overflow: visible !important;
                    cursor: pointer;
                }
                .tm-celk-lr-item > span {
                    display: block !important;
                    line-height: 1.3 !important;
                }
                .tm-celk-lr-progresso {
                    margin: 2px 0 6px;
                    color: #546e7a;
                    font-size: 11px;
                }
                .tm-celk-lr-lista-grupo {
                    opacity: 0.8;
                }
                .tm-celk-lr-item:hover {
                    background: #e3f2fd !important;
                }
                .tm-celk-lr-data {
                    font-weight: bold;
                    text-decoration: underline;
                }
                .tm-celk-lr-tipo {
                    color: #333;
                    white-space: nowrap;
                }
                .tm-celk-lr-prof {
                    color: #555;
                    max-width: 220px;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .tm-celk-lr-selo {
                    padding: 1px 7px;
                    border-radius: 10px;
                    background: #e8f5e9;
                    color: #1b5e20;
                    font-size: 11px;
                    white-space: nowrap;
                }
                .tm-celk-lr-selo-off {
                    background: #ffebee;
                    color: #b71c1c;
                }
                .tm-celk-lr-selo-conferir {
                    background: #fff8e1;
                    color: #8d4b00;
                }

                /* Painel da receita */
                .tm-celk-pr-fundo {
                    position: fixed;
                    inset: 0;
                    z-index: 2147483000;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: rgba(0, 0, 0, 0.45);
                }
                .tm-celk-pr-caixa {
                    display: flex;
                    flex-direction: column;
                    width: min(1280px, 96vw);
                    height: 92vh;
                    border-radius: 8px;
                    background: #fff;
                    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.35);
                    font: 13px "Segoe UI", Tahoma, sans-serif;
                    color: #222;
                }
                .tm-celk-pr-cabecalho,
                .tm-celk-pr-rodape {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    padding: 10px 14px;
                    border-bottom: 1px solid #ddd;
                }
                .tm-celk-pr-rodape {
                    justify-content: flex-end;
                    border-top: 1px solid #ddd;
                    border-bottom: 0;
                }
                .tm-celk-pr-titulo {
                    flex: 1;
                    font-size: 15px;
                }
                .tm-celk-pr-x {
                    border: 0;
                    background: none;
                    font-size: 22px;
                    line-height: 1;
                    cursor: pointer;
                }
                .tm-celk-pr-corpo {
                    display: grid;
                    grid-template-columns: minmax(0, 3fr) minmax(320px, 2fr);
                    flex: 1;
                    min-height: 0;
                }
                .tm-celk-pr-documento {
                    overflow: auto;
                    padding: 12px;
                    background: #525659;
                    color: #fff;
                }
                .tm-celk-pr-pagina {
                    display: block;
                    margin: 0;
                    background: #fff;
                }
                .tm-celk-pr-texto {
                    margin: 0;
                    padding: 12px;
                    background: #fff;
                    color: #222;
                    white-space: pre-wrap;
                    font-size: 12px;
                }
                .tm-celk-pr-carregando {
                    padding: 30px;
                    text-align: center;
                }
                .tm-celk-pr-lado {
                    overflow: auto;
                    padding: 12px 14px;
                }
                .tm-celk-pr-lado .tm-celk-modal-dados {
                    display: block;
                }
                .tm-celk-pr-lado .tm-celk-modal-dados > div {
                    margin-bottom: 3px;
                }
                .tm-celk-pr-mensagem {
                    margin: 10px 0;
                    padding: 8px 10px;
                    border-radius: 4px;
                    background: #fff8e1;
                    color: #6d4c00;
                }
                .tm-celk-pr-mensagem.tm-celk-pr-erro {
                    background: #ffebee;
                    color: #b71c1c;
                }
                /*
                 * Cores com !important: o CSS do CELK estiliza <button> e
                 * deixava fundo e letra quase da mesma cor.
                 */
                .tm-celk-pr-folha {
                    position: relative;
                    flex: none;
                    margin: 0 auto 12px;
                    background: #fff;
                    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
                }
                .tm-celk-pr-folha canvas {
                    display: block;
                }
                .tm-celk-pr-camada-texto {
                    position: absolute;
                    inset: 0;
                    overflow: hidden;
                    line-height: 1;
                    text-align: initial;
                    -webkit-text-size-adjust: none;
                    forced-color-adjust: none;
                    transform-origin: 0 0;
                    z-index: 2;
                }
                .tm-celk-pr-camada-texto span,
                .tm-celk-pr-camada-texto br {
                    color: transparent;
                    position: absolute;
                    white-space: pre;
                    cursor: text;
                    transform-origin: 0% 0%;
                }
                .tm-celk-pr-camada-texto ::selection {
                    background: rgba(21, 101, 192, 0.3);
                    color: transparent;
                }
                .tm-celk-pr-fim-texto {
                    display: block;
                    position: absolute;
                    inset: 100% 0 0;
                    z-index: -1;
                    cursor: default;
                    user-select: none;
                }
                .tm-celk-pr-fim-texto.tm-celk-ativo {
                    top: 0;
                }
                .tm-celk-pr-camada-texto br::selection {
                    background: transparent;
                }
                /*
                 * Receitas de duas vias vêm com a página girada (/Rotate 90).
                 * A camada de texto é montada sem o giro e girada aqui, como
                 * no visualizador do PDF.js; sem isso a seleção saía em
                 * barras verticais fora do lugar.
                 */
                .tm-celk-pr-camada-texto[data-main-rotation="90"] {
                    transform: rotate(90deg) translateY(-100%);
                }
                .tm-celk-pr-camada-texto[data-main-rotation="180"] {
                    transform: rotate(180deg) translate(-100%, -100%);
                }
                .tm-celk-pr-camada-texto[data-main-rotation="270"] {
                    transform: rotate(270deg) translateX(-100%);
                }
                .tm-celk-pr-fundo [hidden] {
                    display: none !important;
                }
                .tm-celk-pr-rodape button {
                    padding: 7px 14px !important;
                    border-radius: 4px !important;
                    border: 1px solid #546e7a !important;
                    background: #fff !important;
                    background-image: none !important;
                    color: #263238 !important;
                    font: 600 13px "Segoe UI", Tahoma, sans-serif !important;
                    text-shadow: none !important;
                    opacity: 1 !important;
                    cursor: pointer;
                }
                .tm-celk-pr-rodape button:hover {
                    background: #eceff1 !important;
                }
                .tm-celk-pr-rodape button[data-acao="tentar"] {
                    border-color: #1565c0 !important;
                    color: #1565c0 !important;
                }
                .tm-celk-pr-rodape button.tm-celk-botao-editar {
                    border-color: #1b5e20 !important;
                    background: #2e7d32 !important;
                    color: #fff !important;
                    font-weight: bold !important;
                }
                .tm-celk-pr-rodape button.tm-celk-botao-editar:hover {
                    background: #1b5e20 !important;
                }
                .tm-celk-pr-rodape button:disabled {
                    opacity: 0.5 !important;
                    cursor: default;
                }
            `;
            document.head.appendChild(estilo);
            adotarFolhaDeEstilo(estilo.textContent);
        }

        function liberarTelaDispensacao() {
            iniciarSupressaoDoCarregando();
            document.documentElement.style.removeProperty("cursor");
            document.documentElement.style.removeProperty("pointer-events");

            if (document.body) {
                document.body.style.removeProperty("cursor");
                document.body.style.removeProperty("pointer-events");
            }
        }

        function iniciarSupressaoDoCarregando() {
            pararSupressaoDoCarregando();
            ocultarCarregando();

            observerCarregando = new MutationObserver(ocultarCarregando);
            observerCarregando.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["style", "class"]
            });

            let repeticoes = 0;
            intervaloCarregando = setInterval(() => {
                ocultarCarregando();
                repeticoes += 1;

                if (repeticoes >= 50) {
                    pararSupressaoDoCarregando();
                }
            }, 100);
        }

        function ocultarCarregando() {
            const elementos = [
                document.getElementById("carregando"),
                document.getElementById("carregando-modal")
            ].filter(Boolean);

            for (const elemento of elementos) {
                elemento.style.setProperty("display", "none", "important");
                elemento.style.setProperty("visibility", "hidden", "important");
                elemento.style.setProperty("opacity", "0", "important");
                elemento.style.setProperty("pointer-events", "none", "important");
                elemento.style.setProperty("z-index", "-1", "important");
                elemento.setAttribute("aria-hidden", "true");
            }

            document
                .querySelectorAll(
                    '.ui-widget-overlay#carregando-modal, ' +
                    '.ui-widget-overlay[id^="carregando-modal"]'
                )
                .forEach(elemento => {
                    elemento.style.setProperty("display", "none", "important");
                    elemento.style.setProperty("pointer-events", "none", "important");
                    elemento.style.setProperty("z-index", "-1", "important");
                });
        }

        function pararSupressaoDoCarregando() {
            observerCarregando?.disconnect();
            observerCarregando = null;

            if (intervaloCarregando) {
                clearInterval(intervaloCarregando);
                intervaloCarregando = null;
            }
        }

        function finalizarComErro(mensagem, captura) {
            limparTemporizadores();
            liberarTelaDispensacao();
            mostrarStatus(mensagem, true);

            removerIframeAuxiliar(captura?.iframe || captura?.id);
            capturaAtual = null;
            solicitacaoPendenteId = null;
            ultimoProgressoIframe = 0;
            limiteAbsolutoIframe = 0;
        }

        function encerrarCapturaAnterior() {
            limparTemporizadores();
            pararSupressaoDoCarregando();

            removerIframeAuxiliar(capturaAtual?.iframe || capturaAtual?.id);

            document
                .querySelectorAll(
                    'iframe[id^="tm-celk-iframe-receitas-"]'
                )
                .forEach(iframe => removerIframeAuxiliar(iframe));

            capturaAtual = null;
            solicitacaoPendenteId = null;
            ultimoProgressoIframe = 0;
            limiteAbsolutoIframe = 0;
        }

        function limparTimeoutCaptura() {
            if (timeoutCaptura) {
                clearTimeout(timeoutCaptura);
                timeoutCaptura = null;
            }
        }

        function limparTimeoutResposta() {
            if (timeoutResposta) {
                clearTimeout(timeoutResposta);
                timeoutResposta = null;
            }
        }

        function limparTemporizadores() {
            limparTimeoutCaptura();
            limparTimeoutResposta();
        }

        /*
         * O próprio botão é o indicador de status. Erros mudam sua cor e
         * rótulo; mensagens informativas ficam na dica de contexto e no
         * console, em vez de serem descartadas em silêncio.
         */
        function mostrarStatus(mensagem, erro) {
            if (erro) {
                console.warn("[CELK TM]", mensagem);
                definirEstadoBotao("erro", mensagem);
                return;
            }

            console.info("[CELK TM]", mensagem);

            const botao = document.getElementById(ID_BOTAO);

            if (botao && botao.dataset.estado !== "erro") {
                botao.title = mensagem || "";
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* CONTEXTO AUXILIAR DO PRONTUÁRIO (IFRAME OCULTO)                  */
    /* ------------------------------------------------------------------ */

    function iniciarGuiaAuxiliar() {
        quandoDOMPronto(() => {
            executarFluxoAuxiliar().catch(erro => {
                publicarResultadoAuxiliar({
                    sucesso: false,
                    erro: erro?.message || String(erro)
                });
                mostrarErroNaGuia(erro?.message || String(erro));
                fecharGuiaDepois(5000);
            });
        });
    }

    async function executarFluxoAuxiliar() {
        const idSolicitacao = window.name.slice(
            PREFIXO_JANELA_AUXILIAR.length
        );
        const solicitacao = lerJSON(
            localStorage.getItem(
                `tm_celk_receitas_solicitacao_${idSolicitacao}`
            )
        ) || {
            id: idSolicitacao,
            paciente: null,
            criadaEm: Date.now()
        };

        /*
         * Lista rápida: retoma também depois do prazo da listagem, quando o
         * prontuário fica aberto só para abrir receitas sob demanda.
         */
        if (solicitacao.modo === "lista") {
            await executarFluxoLista(solicitacao, idSolicitacao);
            return;
        }

        prazoFinalAuxiliar = Number(
            solicitacao.prazoFinal ||
            (solicitacao.criadaEm || Date.now()) +
                TEMPO_TOTAL_PROCESSO_MS
        );

        garantirTempoAuxiliar("iniciar o prontuário");

        let estado =
            lerJSON(
                sessionStorage.getItem(
                    CHAVE_ESTADO_AUXILIAR
                )
            ) || {
                id: idSolicitacao,
                etapa: "tele_saude",
                receitasTeleSaude: [],
                anexosProcessados: [],
                expansoes: 0,
                filtroTentativas: 0,
                paginaTentativas: 0
            };

        if (estado.id !== idSolicitacao) {
            estado = {
                id: idSolicitacao,
                etapa: "tele_saude",
                receitasTeleSaude: [],
                anexosProcessados: [],
                expansoes: 0,
                filtroTentativas: 0,
                paginaTentativas: 0
            };
        }

        estado.etapa =
            estado.etapa || "tele_saude";
        estado.receitasTeleSaude =
            Array.isArray(estado.receitasTeleSaude)
                ? estado.receitasTeleSaude
                : [];
        estado.anexosProcessados =
            Array.isArray(estado.anexosProcessados)
                ? estado.anexosProcessados
                : [];

        salvarEstadoAuxiliar(estado);

        /*
         * A origem Tele Saúde é executada primeiro. Na versão anterior ela
         * ficava depois de todos os PDFs do Receituário e frequentemente era
         * ignorada porque já restavam menos de 4,2 segundos.
         *
         * A etapa é salva antes de cada navegação. Se Histórico Clínico,
         * Anexos ou Receituário recarregarem a página, o script continua no
         * mesmo ponto após o reload do iframe.
         */
        if (estado.etapa === "tele_saude") {
            const inicioTeleSaude = performance.now();

            try {
                const receitasTeleSaude =
                    await extrairReceitasTeleSaudeDosAnexos(
                        estado
                    );

                estado.receitasTeleSaude =
                    mesclarReceitasSemDuplicar(
                        estado.receitasTeleSaude,
                        receitasTeleSaude
                    );
            } catch (erro) {
                estado.erroTeleSaude =
                    erro?.message || String(erro);
            }

            registrarTempo("FASE tele_saude (anexos)", inicioTeleSaude);
            estado.etapa = "receituario";
            salvarEstadoAuxiliar(estado);
        }

        let receitasReceituario = [];

        if (estado.etapa === "receituario") {
            const inicioReceituario = performance.now();

            try {
                receitasReceituario =
                    await extrairReceitasDoModuloReceituario(
                        estado
                    );
            } catch (erro) {
                estado.erroReceituario =
                    erro?.message || String(erro);

                if (!estado.receitasTeleSaude.length) {
                    throw erro;
                }
            }

            registrarTempo(
                "FASE receituario",
                inicioReceituario
            );
        }

        const receitasEncontradas =
            mesclarReceitasSemDuplicar(
                receitasReceituario,
                estado.receitasTeleSaude
            );

        const receitas =
            filtrarReceitasValidas(
                receitasEncontradas
            );

        removerMetadadosInternosDasReceitas(receitas);

        publicarResultadoAuxiliar({
            sucesso: true,
            id: idSolicitacao,
            paciente: solicitacao.paciente,
            receitas,
            coletadoEm: Date.now(),
            diagnostico: {
                totalMs: Math.round(
                    Date.now() -
                    (solicitacao.criadaEm || Date.now())
                ),
                receitasImportadas: receitas.length,
                etapas: DIAGNOSTICO_TEMPOS
            }
        });

        sessionStorage.removeItem(
            CHAVE_ESTADO_AUXILIAR
        );

        if (!window.frameElement) {
            try {
                window.opener?.focus();
            } catch (erro) {
                /* sem ação */
            }
        }

        fecharGuiaDepois(300);
    }

    /* ------------------------------------------------------------------ */
    /* LISTA RÁPIDA E ABERTURA SOB DEMANDA (prontuário escondido)         */
    /* ------------------------------------------------------------------ */

    /*
     * Modo "lista": o prontuário escondido só lê as tabelas (anexos da Tele
     * Saúde e Receituário), sem abrir nenhum PDF, e publica a lista. Depois
     * fica aberto atendendo a dispensação: a cada receita clicada, captura
     * o PDF daquela receita e devolve PDF e medicamentos.
     *
     * Cada clique em módulo do prontuário pode recarregar a página. Por isso
     * o estado (etapa, lista, pedido em andamento) vive no sessionStorage e
     * o fluxo retoma do ponto em que estava a cada recarga.
     */
    /* Constantes e estado deste módulo ficam no topo do arquivo. */

    function lerEstadoLista(idSolicitacao) {
        const estado = lerJSON(
            sessionStorage.getItem(CHAVE_ESTADO_AUXILIAR)
        );

        if (estado?.id === idSolicitacao && estado.modo === "lista") {
            return estado;
        }

        return {
            id: idSolicitacao,
            modo: "lista",
            etapa: "lista_receituario",
            receituario: [],
            anexos: [],
            lista: [],
            preCarregadas: [],
            expansoes: 0,
            filtroTentativas: 0,
            paginaTentativas: 0
        };
    }

    async function executarFluxoLista(solicitacao, idSolicitacao) {
        let estado = lerEstadoLista(idSolicitacao);
        salvarEstadoAuxiliar(estado);
        instalarServidorDeReceitas(idSolicitacao);

        if (estado.etapa !== "servidor") {
            prazoFinalAuxiliar = Number(
                solicitacao.prazoFinal ||
                (solicitacao.criadaEm || Date.now()) +
                    TEMPO_TOTAL_PROCESSO_MS
            );

            /*
             * O Receituário vem primeiro e já é publicado sozinho: é a fonte
             * principal e aparece na tela sem esperar pelos anexos.
             */
            if (estado.etapa === "lista_receituario") {
                const inicioReceituario = performance.now();

                try {
                    await prepararReceituario(estado);
                    estado.receituario = extrairReceitasDoHistorico();

                    const total = totalDeItensDoHistorico();

                    if (total && total > estado.receituario.length) {
                        estado.erroReceituario =
                            `a tabela mostra ${estado.receituario.length} ` +
                            `de ${total} receitas (paginação).`;
                    }
                } catch (erro) {
                    estado.receituario = [];
                    estado.erroReceituario = erro?.message || String(erro);
                }

                registrarTempo("lista:receituario", inicioReceituario);
                estado.etapa = "lista_anexos";
                estado.lista = montarListaDeReceitas(estado.receituario, []);
                salvarEstadoAuxiliar(estado);
                publicarLista(solicitacao, idSolicitacao, estado, true);
            }

            if (estado.etapa === "lista_anexos") {
                const inicio = performance.now();

                try {
                    const corpo =
                        await abrirAbaAnexosDoHistoricoClinico(estado);
                    estado.anexos = corpo
                        ? listarAnexosDeReceita(corpo)
                        : [];
                } catch (erro) {
                    estado.erroAnexos = erro?.message || String(erro);
                }

                registrarTempo("lista:anexos", inicio);
            }

            estado.lista = montarListaDeReceitas(
                estado.receituario || [],
                estado.anexos || []
            );
            estado.etapa = "servidor";
            salvarEstadoAuxiliar(estado);
            publicarLista(solicitacao, idSolicitacao, estado, false);
        }

        avisarDispensacao({ tipo: "tm-celk-servidor-pronto" });

        /* Pedido interrompido por uma recarga do prontuário: retoma. */
        estado = lerEstadoLista(idSolicitacao);

        if (estado.comandoPendente) {
            receberComando(estado.comandoPendente, idSolicitacao);
        } else {
            agendarPreCarga(idSolicitacao);
        }
    }

    function publicarLista(solicitacao, idSolicitacao, estado, parcial) {
        const avisos = [];

        if (estado.erroReceituario) {
            avisos.push(`Receituário: ${estado.erroReceituario}`);
        }

        if (!parcial && estado.erroAnexos) {
            avisos.push(`Tele Saúde: ${estado.erroAnexos}`);
        }

        publicarResultadoAuxiliar({
            tipo: "lista",
            sucesso: true,
            parcial,
            id: idSolicitacao,
            paciente: solicitacao.paciente,
            receitas: (estado.lista || []).map(item => {
                const copia = { ...item };
                delete copia._interno;
                return copia;
            }),
            avisos,
            diagnostico: {
                totalMs: Math.round(
                    Date.now() - (solicitacao.criadaEm || Date.now())
                ),
                receitasImportadas: (estado.lista || []).length,
                etapas: DIAGNOSTICO_TEMPOS.slice()
            }
        });
    }

    /*
     * Pré-carga: com a lista na tela, o prontuário já vai abrindo as receitas
     * válidas, uma por vez, e mandando o resultado para a dispensação. Quando
     * o usuário clica, normalmente a receita já está pronta. Um clique passa
     * na frente da fila: espera no máximo a receita que está sendo aberta.
     * Primeiro as do módulo em que o prontuário já está, para trocar de
     * módulo (e recarregar a página) uma vez só.
     */
    function agendarPreCarga(idSolicitacao) {
        setTimeout(() => {
            if (comandoEmExecucao || proximoComando) {
                return;
            }

            const item = proximaPreCarga(idSolicitacao);

            if (item) {
                receberComando(
                    {
                        idComando: `pre_${Date.now()}_${item.chave}`,
                        chave: item.chave,
                        preCarga: true
                    },
                    idSolicitacao
                );
            }
        }, 50);
    }

    function proximaPreCarga(idSolicitacao) {
        const estado = lerEstadoLista(idSolicitacao);
        const feitas = new Set(estado.preCarregadas || []);
        const pendentes = (estado.lista || []).filter(
            item => item.ativa && !feitas.has(item.chave)
        );

        if (!pendentes.length) {
            return null;
        }

        const noReceituario = Boolean(
            document.querySelector(
                'select[wicketpath="panelContainer_nodePanel_form_containerHistorico_filtroHistorico"]'
            )
        );

        return (
            pendentes.find(
                item => (item.origemReceita === "tele_saude") !== noReceituario
            ) || pendentes[0]
        );
    }

    /*
     * Anexos do tipo "Receita médica", de qualquer origem e com ou sem
     * código validador: na lista o usuário vê o PDF, então não há por que
     * esconder um anexo só porque o código não foi reconhecido.
     */
    function listarAnexosDeReceita(corpoTabela) {
        const anexos = [];

        for (const linha of corpoTabela.querySelectorAll(":scope > tr")) {
            const tipo = obterTextoCelula(linha, 1);
            const origem = obterTextoCelula(linha, 2);
            const dataHora =
                obterTextoCelula(linha, 3) || obterTextoCelula(linha, 5);
            const descricao = obterTextoCelula(linha, 4);

            if (normalizarParaComparacao(tipo) !== "RECEITA MEDICA") {
                continue;
            }

            if (!dataDentroDaJanelaDaLista(dataHora)) {
                continue;
            }

            anexos.push({
                dataHora,
                descricao,
                origem,
                codigoValidador:
                    extrairCodigoValidador(
                        `${descricao} ${linha.textContent || ""}`
                    ) || extrairCodigoDoAnexoPaciente(descricao),
                tipoReceitaPrevisto:
                    inferirTipoReceitaDoTituloAnexo(descricao),
                wicketpath: linha.getAttribute("wicketpath") || ""
            });
        }

        return anexos;
    }

    /*
     * Receitas com a mesma data, hora, tipo e profissional existem (o médico
     * emite duas no mesmo minuto). A chave leva o número da ocorrência, na
     * ordem da tabela, para cada uma ter seu link e abrir o próprio PDF.
     */
    function chaveReceituarioComTipo(receita) {
        return [
            chaveReceitaDoHistorico(receita),
            normalizarParaComparacao(receita.tipoReceita)
        ].join("::");
    }

    function numerarOcorrencias(lista) {
        const contagem = new Map();

        for (const item of lista) {
            const n = (contagem.get(item.chave) || 0) + 1;
            contagem.set(item.chave, n);
            item.ordem = n;

            if (n > 1) {
                item.chave += `#${n}`;
            }
        }

        return lista;
    }

    function receitaDoHistoricoPorOrdem(item) {
        const base = chaveReceituarioComTipo(item);
        const iguais = extrairReceitasDoHistorico().filter(
            receita => chaveReceituarioComTipo(receita) === base
        );

        return iguais[(item.ordem || 1) - 1] || null;
    }

    function montarListaDeReceitas(receitasReceituario, anexos) {
        const lista = [];

        for (const receita of receitasReceituario) {
            if (!dataDentroDaJanelaDaLista(receita.dataHora)) {
                continue;
            }

            lista.push({
                chave: "R:" + chaveReceituarioComTipo(receita),
                origemReceita: "receituario",
                dataHora: receita.dataHora,
                tipoReceita: receita.tipoReceita,
                profissional: receita.profissional,
                situacao: receita.situacao,
                _interno: {
                    linhaWicketpath: receita._linhaWicketpath,
                    botaoImprimirWicketpath:
                        receita._botaoImprimirWicketpath,
                    medicamentos: receita.medicamentos
                }
            });
        }

        numerarOcorrencias(lista);
        const anexosDaLista = [];

        for (const anexo of anexos) {
            anexosDaLista.push({
                chave: "T:" + obterChaveCandidatoTeleSaude(anexo),
                origemReceita: "tele_saude",
                dataHora: normalizarDataHoraAnexo(anexo.dataHora) ||
                    anexo.dataHora,
                tipoReceita: anexo.tipoReceitaPrevisto,
                profissional: "",
                situacao: "Prescrito",
                codigoValidador: anexo.codigoValidador,
                descricao: anexo.descricao,
                origemAnexo: anexo.origem,
                _interno: { candidato: anexo }
            });
        }

        lista.push(...numerarOcorrencias(anexosDaLista));

        for (const item of lista) {
            aplicarValidade(item);
        }

        return lista.sort(
            (a, b) =>
                (converterDataReceita(b.dataHora)?.getTime() || 0) -
                (converterDataReceita(a.dataHora)?.getTime() || 0)
        );
    }

    function mesclarListaSemDuplicar(lista) {
        const vistas = new Set();

        return lista.filter(item => {
            if (vistas.has(item.chave)) {
                return false;
            }

            vistas.add(item.chave);
            return true;
        });
    }

    /*
     * Situação de validade para a lista. Tipo não reconhecido não descarta
     * a receita (antes ela sumia): fica marcada para o usuário conferir.
     */
    function aplicarValidade(item) {
        const categoria = identificarCategoriaValidade(item.tipoReceita);
        const emissao = converterDataReceita(item.dataHora);

        item.categoriaValidade = categoria || "";
        item.rotuloValidade = "";
        item.validadeAte = "";

        if (categoria && emissao) {
            const configuracao = CONFIGURACAO_VALIDADE_RECEITAS[categoria];
            item.rotuloValidade = configuracao.rotulo;
            item.validadeAte = formatarDataReceita(
                calcularDataFinalValidade(emissao, configuracao)
            );
            item.estadoValidade = estaDentroDaValidade(
                item.dataHora,
                categoria
            )
                ? "valida"
                : "vencida";
        } else {
            item.estadoValidade = "desconhecida";
        }

        const situacao = normalizarParaComparacao(item.situacao);
        item.ativa = !situacao || situacao === "PRESCRITO";
        return item;
    }

    function avisarDispensacao(mensagem) {
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage(mensagem, location.origin);
            }
        } catch (erro) {
            console.warn("[CELK TM] Falha ao avisar a dispensação:", erro);
        }
    }

    function instalarServidorDeReceitas(idSolicitacao) {
        window.addEventListener("message", evento => {
            if (
                evento.source !== window.parent ||
                evento.origin !== location.origin ||
                evento.data?.tipo !== "tm-celk-abrir-receita"
            ) {
                return;
            }

            receberComando(evento.data, idSolicitacao);
        });
    }

    /*
     * Um pedido por vez. Se outro chegar enquanto um roda, só o mais recente
     * espera: o usuário já trocou de receita e o anterior não interessa.
     */
    function receberComando(comando, idSolicitacao) {
        if (!comando?.idComando) {
            return;
        }

        avisarDispensacao({
            tipo: "tm-celk-receita-recebida",
            idComando: comando.idComando
        });

        const estado = lerEstadoLista(idSolicitacao);

        if (estado.etapa !== "servidor") {
            estado.comandoPendente = comando;
            salvarEstadoAuxiliar(estado);
            return;
        }

        if (comandoEmExecucao) {
            /*
             * A receita pedida já está sendo aberta (pela pré-carga): a
             * resposta dela serve, e a dispensação casa pela chave.
             */
            if (
                comandoEmExecucao.idComando !== comando.idComando &&
                comandoEmExecucao.chave !== comando.chave
            ) {
                proximoComando = comando;
            }
            return;
        }

        comandoEmExecucao = comando;

        executarComando(comando, idSolicitacao).finally(() => {
            comandoEmExecucao = null;

            if (proximoComando) {
                const seguinte = proximoComando;
                proximoComando = null;
                receberComando(seguinte, idSolicitacao);
                return;
            }

            agendarPreCarga(idSolicitacao);
        });
    }

    async function executarComando(comando, idSolicitacao) {
        let estado = lerEstadoLista(idSolicitacao);
        const tentativas =
            estado.comandoPendente?.idComando === comando.idComando
                ? Number(estado.comandoPendente.tentativas || 0) + 1
                : 1;

        estado.comandoPendente = { ...comando, tentativas };
        salvarEstadoAuxiliar(estado);

        const responder = resposta => {
            avisarDispensacao({
                tipo: "tm-celk-receita",
                idComando: comando.idComando,
                chave: comando.chave,
                preCarga: Boolean(comando.preCarga),
                ...resposta
            });

            const atual = lerEstadoLista(idSolicitacao);
            atual.preCarregadas = [
                ...new Set([...(atual.preCarregadas || []), comando.chave])
            ];
            salvarEstadoAuxiliar(atual);
        };

        if (tentativas > MAX_TENTATIVAS_COMANDO) {
            delete estado.comandoPendente;
            salvarEstadoAuxiliar(estado);
            responder({
                sucesso: false,
                erro: "O prontuário recarregou várias vezes sem abrir a receita."
            });
            return;
        }

        const item = (estado.lista || []).find(
            receita => receita.chave === comando.chave
        );

        prazoFinalAuxiliar = Date.now() + TEMPO_ABRIR_RECEITA_MS;
        tempoRelatorioMs = TEMPO_RELATORIO_SOB_DEMANDA_MS;
        DIAGNOSTICO_TEMPOS.length = 0;
        const inicio = performance.now();

        try {
            if (!item) {
                throw new Error("A receita não está mais na lista.");
            }

            const resultado = item.origemReceita === "tele_saude"
                ? await abrirReceitaDoAnexo(item, estado)
                : await abrirReceitaDoReceituario(item, estado);

            registrarTempo("abrir:receita", inicio);
            responder({
                sucesso: true,
                ...resultado,
                diagnostico: { etapas: DIAGNOSTICO_TEMPOS.slice() }
            });
        } catch (erro) {
            responder({
                sucesso: false,
                erro: erro?.message || String(erro)
            });
        } finally {
            estado = lerEstadoLista(idSolicitacao);

            if (estado.comandoPendente?.idComando === comando.idComando) {
                delete estado.comandoPendente;
                salvarEstadoAuxiliar(estado);
            }

            fecharJanelasWicketDeConsulta();
        }
    }

    function documentoDoRelatorio(relatorio) {
        /*
         * Cópia: a leitura do texto passa o buffer ao PDF.js, que pode
         * esvaziá-lo, e o PDF ainda precisa ir inteiro para a dispensação.
         */
        if (relatorio.tipo === "pdf" && relatorio.bytes) {
            return { pdf: relatorio.bytes.slice(0) };
        }

        /* Sem scripts e estilos; e só se parecer mesmo uma receita. */
        const texto = String(relatorio.texto || "")
            .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
            .replace(/<style\b[\s\S]*?<\/style>/gi, " ");

        return pareceConteudoDeReceita(texto)
            ? { textoRelatorio: texto }
            : {};
    }

    async function abrirReceitaDoReceituario(item, estado) {
        if (
            !document.querySelector(
                '[wicketpath="panelContainer_nodePanel_form_containerHistorico_tblHistorico_table"]'
            )
        ) {
            await prepararReceituario(estado);
        }

        const localizarBotao = () => {
            const naTabela = receitaDoHistoricoPorOrdem(item);

            return naTabela?._botaoImprimirWicketpath
                ? document.querySelector(
                      `[wicketpath="${escapeCss(naTabela._botaoImprimirWicketpath)}"]`
                  )
                : null;
        };

        let documento = {};
        let dados = null;
        let erroRelatorio = "";

        try {
            let botao = localizarBotao();

            if (!botao) {
                /*
                 * Ao voltar ao Receituário o CELK pode ter restaurado o
                 * filtro padrão (3 meses) e escondido receitas mais antigas.
                 */
                estado.filtroTentativas = 0;
                estado.paginaTentativas = 0;
                await prepararReceituario(estado);
                botao = localizarBotao();
            }

            if (!botao) {
                throw new Error(
                    "A receita não aparece no Receituário (último ano)."
                );
            }

            const inicioCaptura = performance.now();
            const relatorio = await capturarRelatorioDoBotaoImprimir(botao);
            registrarTempo("abrir:captura", inicioCaptura, relatorio.tipo);

            documento = documentoDoRelatorio(relatorio);

            const inicioLeitura = performance.now();
            dados = await extrairDadosDoRelatorio(relatorio);
            registrarTempo("abrir:leitura_pdf", inicioLeitura);
        } catch (erro) {
            erroRelatorio = erro?.message || String(erro);
        }

        let medicamentos = dados?.medicamentos || [];
        let fonteMedicamentos = "relatorio_pdf";

        /*
         * PDF sem itens reconhecidos: os medicamentos vêm das linhas da
         * própria receita no Receituário, expandindo só esta receita.
         */
        if (!medicamentos.length) {
            const inicioExpansao = performance.now();
            medicamentos = await medicamentosDaReceitaExpandida(item);
            fonteMedicamentos = "historico";
            registrarTempo("abrir:expansao", inicioExpansao);
        }

        if (!documento.pdf && !documento.textoRelatorio && !medicamentos.length) {
            throw new Error(
                erroRelatorio || "Não foi possível abrir esta receita."
            );
        }

        return {
            ...documento,
            receita: {
                unidade: dados?.unidade || "",
                tipoReceita: item.tipoReceita || dados?.tipoReceita || "",
                profissional:
                    item.profissional || dados?.profissional || "",
                codigoValidador: dados?.codigoValidador || "",
                medicamentos,
                fonteMedicamentos,
                erroRelatorio
            }
        };
    }

    async function medicamentosDaReceitaExpandida(item) {
        const daTabela = () => receitaDoHistoricoPorOrdem(item);

        const atual = daTabela();

        if ((atual?.medicamentos || []).length) {
            return atual.medicamentos;
        }

        /*
         * A numeração das linhas muda com filtro e expansões: a linha é
         * achada de novo pela chave (data + profissional) na tabela atual.
         */
        const caminhoAtual = atual?._linhaWicketpath || "";
        const linha = caminhoAtual
            ? document.querySelector(`[wicketpath="${escapeCss(caminhoAtual)}"]`)
            : null;
        const expansor = linha?.querySelector("a.tree-junction-collapsed");

        if (!expansor) {
            return [];
        }

        expansor.click();

        await esperarCondicao(
            () => (daTabela()?.medicamentos || []).length > 0,
            Math.min(5000, tempoRestanteAuxiliarSeguro())
        );

        return daTabela()?.medicamentos || [];
    }

    async function abrirReceitaDoAnexo(item, estado) {
        await abrirAbaAnexosDoHistoricoClinico(estado);

        const candidato = item._interno?.candidato || item;
        const inicioCaptura = performance.now();
        const relatorio = await capturarPDFDoAnexoPaciente(candidato);
        registrarTempo("abrir:captura_anexo", inicioCaptura, relatorio.tipo);

        const documento = documentoDoRelatorio(relatorio);
        let dados = null;
        let erroRelatorio = "";

        try {
            dados = await extrairDadosDoRelatorio(relatorio);
        } catch (erro) {
            erroRelatorio = erro?.message || String(erro);
        }

        return {
            ...documento,
            receita: {
                dataHora: dados?.dataHora || "",
                unidade: "TELE SAUDE",
                tipoReceita: dados?.tipoReceita || item.tipoReceita || "",
                profissional: limparNomeProfissional(
                    dados?.profissional || ""
                ),
                codigoValidador:
                    item.codigoValidador || dados?.codigoValidador || "",
                medicamentos: dados?.medicamentos || [],
                fonteMedicamentos: "anexo_pdf",
                erroRelatorio
            }
        };
    }

    /*
     * Abre o Receituário e deixa a tabela no período "Último Ano" com 50
     * por página. Separado da leitura para servir também à lista rápida.
     */
    async function prepararReceituario(estado) {
        garantirTempoAuxiliar("abrir o Receituário");

        const inicioPreparo = performance.now();

        let filtro = document.querySelector(
            'select[wicketpath="panelContainer_nodePanel_form_containerHistorico_filtroHistorico"]'
        );

        if (!filtro) {
            const botaoReceituario =
                await esperarElemento(
                    'a[wicketpath="nodes_4_btnNode"]',
                    Math.min(
                        TEMPO_ETAPA_AUXILIAR_MS,
                        tempoRestanteAuxiliarSeguro()
                    )
                );

            if (!botaoReceituario) {
                throw new Error(
                    'O botão "Receituário" não foi encontrado.'
                );
            }

            /*
             * estado.etapa já é "receituario". Se este clique navegar ou
             * recarregar a página, executarFluxoAuxiliar continuará daqui.
             */
            salvarEstadoAuxiliar(estado);

            filtro = await clicarAteAparecer(
                () => document.querySelector('a[wicketpath="nodes_4_btnNode"]'),
                () => document.querySelector(
                    'select[wicketpath="panelContainer_nodePanel_form_containerHistorico_filtroHistorico"]'
                ),
                Math.min(TEMPO_NAVEGACAO_MS, tempoRestanteAuxiliarSeguro())
            );

            if (!filtro) {
                throw new Error(
                    "O Receituário não terminou de carregar."
                );
            }
        }

        const expansorHistorico =
            document.querySelector(
                'fieldset[wicketpath="panelContainer_nodePanel_form_containerHistorico"] h2 a.expand:not(.opened)'
            );

        if (expansorHistorico) {
            expansorHistorico.click();

            /*
             * Espera o fieldset realmente abrir em vez de dormir um valor
             * fixo. O teto continua sendo o antigo 400 ms, então o pior caso
             * não piora — mas o caso comum custa o tempo real da animação.
             */
            await esperarCondicao(
                () =>
                    expansorHistorico.classList.contains("opened") ||
                    !expansorHistorico.isConnected,
                400
            );
        }

        filtro = document.querySelector(
            'select[wicketpath="panelContainer_nodePanel_form_containerHistorico_filtroHistorico"]'
        );

        const valorFiltro = filtro ? valorDoFiltroUltimoAno(filtro) : "";

        if (filtro && valorFiltro && filtro.value !== valorFiltro) {
            estado.filtroTentativas += 1;
            salvarEstadoAuxiliar(estado);

            if (estado.filtroTentativas > 3) {
                throw new Error(
                    'Não foi possível alterar o histórico para "Último Ano".'
                );
            }

            await alterarSelectEAguardarTabela(
                filtro,
                valorFiltro
            );
        }

        const seletorQuantidade = localizarSeletorQuantidadeHistorico();
        const maiorQuantidade = seletorQuantidade
            ? maiorOpcaoNumerica(seletorQuantidade)
            : "";

        if (
            seletorQuantidade &&
            maiorQuantidade &&
            seletorQuantidade.value !== maiorQuantidade
        ) {
            estado.paginaTentativas += 1;
            salvarEstadoAuxiliar(estado);

            if (estado.paginaTentativas <= 2) {
                await alterarSelectEAguardarTabela(
                    seletorQuantidade,
                    maiorQuantidade
                );
            }
        }

        registrarTempo(
            "receituario:preparo (navegação + filtros)",
            inicioPreparo
        );
    }

    /*
     * O valor das opções do filtro não é garantido: procura pelo texto
     * ("Último ano", "12 meses"); sem isso, a opção de maior período.
     */
    function valorDoFiltroUltimoAno(select) {
        const opcoes = [...select.options];
        const porTexto = opcoes.find(opcao => {
            const texto = normalizarParaComparacao(opcao.textContent);
            return /\bANO\b/.test(texto) || /\b12\s*MESES\b/.test(texto);
        });

        if (porTexto) {
            return porTexto.value;
        }

        if (opcoes.some(opcao => opcao.value === "12")) {
            return "12";
        }

        return maiorOpcaoNumerica(select);
    }

    function maiorOpcaoNumerica(select) {
        let melhor = null;

        for (const opcao of select.options) {
            const numero = Number(
                String(opcao.value || opcao.textContent).replace(/\D/g, "")
            );

            if (numero && (!melhor || numero > melhor.numero)) {
                melhor = { numero, valor: opcao.value };
            }
        }

        return melhor ? melhor.valor : "";
    }

    function localizarSeletorQuantidadeHistorico() {
        const area = document.querySelector(
            'fieldset[wicketpath="panelContainer_nodePanel_form_containerHistorico"]'
        ) || document;
        const direto = area.querySelector(
            'select[wicketpath$="_navigator_cbxResults"]'
        );

        if (direto) {
            return direto;
        }

        /* Qualquer outro select só de números (10, 20, 50...) no histórico. */
        return [...area.querySelectorAll("select")].find(
            select =>
                !String(select.getAttribute("wicketpath") || "").endsWith(
                    "_filtroHistorico"
                ) &&
                select.options.length > 1 &&
                [...select.options].every(opcao =>
                    /^\s*\d+\s*$/.test(opcao.textContent)
                )
        ) || null;
    }

    /* "Total de Itens: 14" do paginador, quando aparece. */
    function totalDeItensDoHistorico() {
        const area = document.querySelector(
            'fieldset[wicketpath="panelContainer_nodePanel_form_containerHistorico"]'
        );
        const texto = normalizarParaComparacao(area?.textContent || "");
        const achado = texto.match(/TOTAL DE ITENS:?\s*(\d+)/);

        return achado ? Number(achado[1]) : null;
    }

    async function extrairReceitasDoModuloReceituario(
        estado
    ) {
        await prepararReceituario(estado);

        garantirTempoAuxiliar("ler as receitas");

        /*
         * A tabela deliberadamente NÃO é expandida aqui. Data, tipo,
         * profissional e situação já estão na própria linha da receita —
         * só os medicamentos ficam nas linhas filhas. E, logo abaixo,
         * complementarReceitasComPDF sobrescreve os medicamentos pelos do
         * PDF sempre que consegue lê-lo. Expandir tudo de antemão custava
         * um ida-e-volta ao servidor por receita para produzir um dado
         * descartado em seguida na maioria dos casos. A expansão virou
         * rede de segurança, paga só por quem realmente precisa dela.
         */
        const receitasEncontradas =
            extrairReceitasDoHistorico();

        /*
         * Data, tipo e situação já existem na tabela do Receituário.
         * Receitas vencidas ou fora da situação Prescrito são descartadas
         * antes de abrir a impressão/PDF.
         *
         * Tipos desconhecidos continuam sendo consultados para que o PDF
         * possa fornecer a classificação correta.
         */
        const receitasParaConsulta =
            filtrarReceitasAntesDoPDF(
                receitasEncontradas
            );

        await complementarReceitasComPDF(
            receitasParaConsulta
        );

        await completarMedicamentosPeloHistorico(
            receitasParaConsulta,
            estado
        );

        return receitasParaConsulta;
    }

    /*
     * Rede de segurança para as receitas cujo PDF não rendeu medicamentos.
     * É o único ponto que expande a tabela do histórico, e o custo — um
     * ida-e-volta ao servidor por receita expandida — passa a ser pago
     * apenas quando o PDF falhou, e não por todas as receitas.
     *
     * Uma falha aqui é engolida de propósito: a esta altura os PDFs já
     * foram lidos com sucesso, e deixar a exceção subir descartaria todas
     * as receitas do Receituário por causa de um complemento opcional.
     */
    async function completarMedicamentosPeloHistorico(receitas, estado) {
        const pendentes = receitas.filter(
            receita =>
                receita._botaoImprimirWicketpath &&
                !(receita.medicamentos || []).length
        );

        if (!pendentes.length) {
            return;
        }

        const inicio = performance.now();

        try {
            await expandirTodasAsReceitas(estado);
            await esperar(60);

            const porChave = new Map();

            for (const receita of extrairReceitasDoHistorico()) {
                porChave.set(
                    chaveReceitaDoHistorico(receita),
                    receita
                );
            }

            for (const receita of pendentes) {
                const equivalente = porChave.get(
                    chaveReceitaDoHistorico(receita)
                );

                if (!(equivalente?.medicamentos || []).length) {
                    continue;
                }

                receita.medicamentos = equivalente.medicamentos;
                receita.fonteMedicamentos = "historico";
                delete receita.erroRelatorio;
            }

            registrarTempo(
                "receituario:expansao_fallback",
                inicio,
                `${pendentes.length} receita(s)`
            );
        } catch (erro) {
            registrarTempo(
                "receituario:expansao_fallback_falhou",
                inicio,
                erro?.message || String(erro)
            );
        }
    }

    function chaveReceitaDoHistorico(receita) {
        return [
            normalizarDataHoraAnexo(receita.dataHora),
            normalizarParaComparacao(receita.profissional)
        ].join("::");
    }

    async function expandirTodasAsReceitas(estado) {
        while (true) {
            garantirTempoAuxiliar("expandir as receitas");

            const botaoExpandir = document.querySelector(
                '[wicketpath="panelContainer_nodePanel_form_containerHistorico_tblHistorico"] a.tree-junction-collapsed'
            );

            if (!botaoExpandir) {
                return;
            }

            estado.expansoes += 1;
            salvarEstadoAuxiliar(estado);

            if (estado.expansoes > MAX_EXPANSOES) {
                throw new Error("Limite de expansão das receitas excedido.");
            }


            const hrefAnterior = botaoExpandir.href;
            botaoExpandir.click();

            const alterou = await esperarCondicao(
                () =>
                    !document.contains(botaoExpandir) ||
                    !botaoExpandir.classList.contains(
                        "tree-junction-collapsed"
                    ),
                Math.min(2500, tempoRestanteAuxiliarSeguro())
            );

            if (!alterou && hrefAnterior) {
                location.href = hrefAnterior;
                return;
            }

            /*
             * Respiro para o Wicket assentar o DOM antes da próxima expansão.
             * Como o laço roda uma vez por receita do histórico, o valor é
             * mantido curto: esperarCondicao acima já confirmou a expansão.
             */
            await esperar(40);
        }
    }

    function extrairReceitasDoHistorico() {
        const tabela = document.querySelector(
            '[wicketpath="panelContainer_nodePanel_form_containerHistorico_tblHistorico_table"]'
        );

        if (!tabela) {
            throw new Error("A tabela do histórico de receitas não foi encontrada.");
        }

        const linhas = tabela.querySelectorAll(
            'tbody[wicketpath*="containerHistorico_tblHistorico_table_body"] > tr'
        );
        const receitas = [];
        let receitaAtual = null;

        for (const linha of linhas) {
            const dataHora = obterTextoCelula(linha, 3);
            const ehReceita =
                Boolean(linha.querySelector('a[title="Imprimir"]')) &&
                /^\d{2}\/\d{2}\/\d{4}/.test(dataHora);

            if (ehReceita) {
                const botaoImprimir = linha.querySelector('a[title="Imprimir"]');

                receitaAtual = {
                    dataHora,
                    tipoReceita: obterTextoCelula(linha, 4),
                    /*
                     * CID e tipo de atendimento não são necessários para
                     * o preenchimento. A unidade vem do PDF da receita.
                     */
                    unidade: "",
                    fonteUnidade: "",
                    profissional:
                        limparNomeProfissional(
                            obterTextoCelula(
                                linha,
                                7
                            )
                        ),
                    /*
                     * Mantido apenas internamente para que o painel continue
                     * excluindo receitas que não estejam como Prescrito.
                     */
                    situacao: obterTextoCelula(linha, 8),
                    medicamentos: [],
                    fonteMedicamentos: "historico",
                    _linhaWicketpath: linha.getAttribute("wicketpath") || "",
                    _botaoImprimirWicketpath:
                        botaoImprimir?.getAttribute("wicketpath") || ""
                };
                receitas.push(receitaAtual);
                continue;
            }

            const celulaMedicamento = linha.querySelector(
                'td[wicketpath$="_cells_3"] .table-texto-tab'
            );
            const nomeMedicamento = obterTextoCelula(linha, 3);

            if (receitaAtual && celulaMedicamento && nomeMedicamento) {
                receitaAtual.medicamentos.push({
                    nome: nomeMedicamento,
                    posologia: obterTextoCelula(linha, 4),
                    quantidade: obterTextoCelula(linha, 5),
                    situacao: obterTextoCelula(linha, 6),
                    fonte: "historico"
                });
            }
        }

        return receitas;
    }

    async function extrairReceitasTeleSaudeDosAnexos(
        estado
    ) {
        garantirTempoAuxiliar(
            "abrir o Histórico Clínico"
        );

        const corpoTabela =
            await abrirAbaAnexosDoHistoricoClinico(
                estado
            );

        if (!corpoTabela) {
            return estado.receitasTeleSaude || [];
        }

        const candidatos =
            extrairCandidatosReceitaMedica(
                corpoTabela
            ).filter(
                candidato =>
                    candidatoEstaValidoAntesDoPDF(
                        candidato
                    )
            );
        const receitas = mesclarReceitasSemDuplicar(
            estado.receitasTeleSaude || []
        );
        const processados = new Set(
            estado.anexosProcessados || []
        );

        for (
            let indice = 0;
            indice < candidatos.length;
            indice += 1
        ) {
            /*
             * Reserva tempo para o Receituário normal. As receitas anexadas
             * são ordenadas pela própria tabela, normalmente da mais recente
             * para a mais antiga.
             */
            if (
                tempoRestanteAuxiliar() <=
                RESERVA_RECEITUARIO_MS
            ) {
                break;
            }

            const candidato = candidatos[indice];
            const chave =
                obterChaveCandidatoTeleSaude(
                    candidato
                );

            if (processados.has(chave)) {
                continue;
            }

            const inicioAnexo = performance.now();

            try {
                const inicioCaptura = performance.now();
                const relatorio =
                    await capturarPDFDoAnexoPaciente(
                        candidato
                    );
                registrarTempo(
                    "anexo:captura",
                    inicioCaptura,
                    relatorio.tipo || "?"
                );

                const inicioLeitura = performance.now();
                const dados =
                    await extrairDadosDoRelatorio(
                        relatorio
                    );
                registrarTempo("anexo:leitura_pdf", inicioLeitura);

                if (dados.medicamentos.length) {
                    receitas.push({
                        dataHora:
                            dados.dataHora ||
                            normalizarDataHoraAnexo(
                                candidato.dataHora
                            ),
                        tipoReceita:
                            dados.tipoReceita ||
                            candidato.tipoReceitaPrevisto ||
                            inferirTipoReceitaDasLinhas(
                                dados.linhas || []
                            ) ||
                            "Branca ( C )",
                        unidade: "TELE SAUDE",
                        profissional:
                            limparNomeProfissional(
                                dados.profissional ||
                                "Não identificado"
                            ),
                        situacao: "Prescrito",
                        codigoValidador:
                            candidato.codigoValidador ||
                            dados.codigoValidador ||
                            "",
                        medicamentos:
                            dados.medicamentos,
                        fonteMedicamentos:
                            "anexo_pdf",
                        origemReceita:
                            "tele_saude"
                    });

                    estado.receitasTeleSaude =
                        mesclarReceitasSemDuplicar(
                            receitas
                        );
                }

                processados.add(chave);
                estado.anexosProcessados = [
                    ...processados
                ];
                salvarEstadoAuxiliar(estado);
            } catch (erro) {
                /*
                 * Não marca o candidato como processado em caso de falha.
                 * Assim ele pode ser tentado novamente se houver uma recarga
                 * intermediária do Wicket.
                 */
                registrarTempo(
                    "anexo:falha",
                    inicioAnexo,
                    erro?.message || String(erro)
                );
            }

            registrarTempo("anexo:completo", inicioAnexo);
            fecharJanelasWicketDeConsulta();
            await esperar(25);
        }

        return mesclarReceitasSemDuplicar(
            receitas
        );
    }

    function obterChaveCandidatoTeleSaude(
        candidato
    ) {
        const codigo = String(
            candidato.codigoValidador || ""
        ).replace(/\D/g, "");

        if (codigo) {
            return `CODIGO:${codigo}`;
        }

        return [
            normalizarDataHoraAnexo(
                candidato.dataHora
            ),
            normalizarParaComparacao(
                candidato.descricao
            )
        ].join("::");
    }

    async function abrirAbaAnexosDoHistoricoClinico(
        estado
    ) {
        const seletorCorpo =
            'tbody[wicketpath="panelContainer_nodePanel_wizard_form_panel_tblAnexoPaciente_table_body"]';

        let corpo =
            document.querySelector(
                seletorCorpo
            );

        if (corpo) {
            return corpo;
        }

        let abaAnexos =
            localizarAbaHistoricoPorTexto(
                "Anexos"
            );

        if (!abaAnexos) {
            const botaoHistorico =
                await esperarElemento(
                    'a[wicketpath="nodes_1_btnNode"]',
                    Math.min(
                        TEMPO_ETAPA_AUXILIAR_MS,
                        tempoRestanteAuxiliarSeguro()
                    )
                );

            if (!botaoHistorico) {
                throw new Error(
                    'O botão "Histórico Clínico" não foi encontrado.'
                );
            }

            if (estado.modo !== "lista") {
                estado.etapa = "tele_saude";
            }
            salvarEstadoAuxiliar(estado);

            const encontrou = await clicarAteAparecer(
                () => document.querySelector('a[wicketpath="nodes_1_btnNode"]'),
                () =>
                    document.querySelector(seletorCorpo) ||
                    localizarAbaHistoricoPorTexto("Anexos"),
                Math.min(TEMPO_NAVEGACAO_MS, tempoRestanteAuxiliarSeguro())
            );

            if (!encontrou) {
                throw new Error(
                    'O Histórico Clínico não apresentou a aba "Anexos".'
                );
            }

            corpo =
                document.querySelector(
                    seletorCorpo
                );

            if (corpo) {
                return corpo;
            }

            abaAnexos =
                localizarAbaHistoricoPorTexto(
                    "Anexos"
                );
        }

        if (!abaAnexos) {
            throw new Error(
                'A aba "Anexos" não foi encontrada.'
            );
        }

        if (estado.modo !== "lista") {
            estado.etapa = "tele_saude";
        }
        salvarEstadoAuxiliar(estado);

        corpo = await clicarAteAparecer(
            () => localizarAbaHistoricoPorTexto("Anexos"),
            () => document.querySelector(seletorCorpo),
            Math.min(TEMPO_NAVEGACAO_MS, tempoRestanteAuxiliarSeguro())
        );

        if (!corpo) {
            throw new Error(
                'A tabela da aba "Anexos" não terminou de carregar.'
            );
        }

        return corpo;
    }

    function localizarAbaHistoricoPorTexto(
        textoDesejado
    ) {
        const desejado =
            normalizarParaComparacao(
                textoDesejado
            );

        return [
            ...document.querySelectorAll(
                'a[wicketpath*="wizard_tabs-container_tabs_"][wicketpath$="_link"]'
            )
        ].find(link => {
            const titulo =
                link.querySelector(
                    '[wicketpath$="_title"]'
                )?.textContent ||
                link.textContent ||
                "";

            return (
                normalizarParaComparacao(
                    titulo
                ) === desejado
            );
        }) || null;
    }

    function extrairCandidatosReceitaMedica(
        corpoTabela
    ) {
        const candidatos = [];

        for (
            const linha of corpoTabela.querySelectorAll(
                ":scope > tr"
            )
        ) {
            const tipo =
                obterTextoCelula(linha, 1);
            const origem =
                obterTextoCelula(linha, 2);
            const dataHora =
                obterTextoCelula(linha, 3) ||
                obterTextoCelula(linha, 5);
            const descricao =
                obterTextoCelula(linha, 4);

            if (
                normalizarParaComparacao(tipo) !==
                    "RECEITA MEDICA" ||
                normalizarParaComparacao(origem) !==
                    "MEDICAL PRIME"
            ) {
                continue;
            }

            if (
                !dataDentroDoPeriodoImportavel(
                    dataHora
                )
            ) {
                continue;
            }

            const codigoValidador =
                extrairCodigoValidador(
                    `${descricao} ${
                        linha.textContent || ""
                    }`
                ) ||
                extrairCodigoDoAnexoPaciente(
                    descricao
                );

            if (!codigoValidador) {
                continue;
            }

            candidatos.push({
                dataHora,
                descricao,
                origem,
                codigoValidador,
                tipoReceitaPrevisto:
                    inferirTipoReceitaDoTituloAnexo(
                        descricao
                    ),
                wicketpath:
                    linha.getAttribute(
                        "wicketpath"
                    ) || ""
            });
        }

        candidatos.sort((a, b) => {
            const dataA =
                converterDataReceita(
                    a.dataHora
                )?.getTime() || 0;
            const dataB =
                converterDataReceita(
                    b.dataHora
                )?.getTime() || 0;

            return dataB - dataA;
        });

        return candidatos;
    }

    async function capturarPDFDoAnexoPaciente(
        candidato
    ) {
        let linha =
            localizarLinhaAnexoPaciente(
                candidato
            );

        if (!linha) {
            throw new Error(
                "A linha da receita Tele Saúde não foi localizada."
            );
        }

        /*
         * O painel de arquivos é recarregado a cada anexo selecionado. A
         * assinatura de antes serve para saber que o conteúdo trocou de
         * fato — sem isso, botões remanescentes do anexo ANTERIOR poderiam
         * ser clicados e o PDF baixado seria o da receita errada.
         */
        const assinaturaAnterior =
            obterAssinaturaPainelArquivosAnexo();

        const aguardarArquivos = (limiteMs = TEMPO_SELECAO_ANEXO_MS) =>
            esperarCondicao(
                () => {
                    linha =
                        localizarLinhaAnexoPaciente(
                            candidato
                        );

                    const encontrados =
                        localizarBotoesDoAnexo(
                            candidato
                        );

                    if (!encontrados.length) {
                        return null;
                    }

                    /*
                     * Exigir a classe "active" isoladamente não era
                     * confiável: o painel abria e a espera estourava assim
                     * mesmo. A troca da assinatura é o sinal real de que os
                     * arquivos exibidos pertencem a ESTE anexo; a classe
                     * fica só como confirmação alternativa.
                     */
                    if (
                        obterAssinaturaPainelArquivosAnexo() ===
                        assinaturaAnterior
                    ) {
                        return linha?.classList.contains("active")
                            ? encontrados
                            : null;
                    }

                    return encontrados;
                },
                Math.min(
                    limiteMs,
                    tempoRestanteAuxiliarSeguro()
                )
            );

        clicarElementoCompleto(
            linha.querySelector("td") ||
            linha
        );

        let botoes = await aguardarArquivos();

        /*
         * Segunda tentativa: o Wicket descarta cliques recebidos enquanto
         * ainda processa outra requisição, e o anexo que abre normalmente à
         * mão falhava aqui por isso.
         */
        if (!botoes) {
            linha =
                localizarLinhaAnexoPaciente(candidato) || linha;

            if (linha) {
                clicarElementoCompleto(
                    linha.querySelector("td") ||
                    linha
                );

                /*
                 * Janela menor na repescagem: se o painel não respondeu em
                 * 5 s, não vai responder em outros 5. Isso limita o custo do
                 * anexo problemático e preserva o tempo do Receituário.
                 */
                botoes = await aguardarArquivos(
                    Math.round(TEMPO_SELECAO_ANEXO_MS / 2)
                );
            }
        }

        if (!botoes) {
            throw new Error(
                "O CELK não abriu os arquivos da receita Tele Saúde."
            );
        }

        /*
         * O botão Consultar devolve uma resposta AJAX com:
         * window.open('./page?...IBehaviorListener...')
         *
         * Esse endereço é o PDF autenticado real. Consultar é tentado
         * primeiro; Baixar permanece como fallback.
         */
        const ordenados =
            [...botoes].sort((a, b) => {
                const prioridade = elemento =>
                    normalizarParaComparacao(
                        elemento.title
                    ) === "CONSULTAR"
                        ? 0
                        : 1;

                return (
                    prioridade(a) -
                    prioridade(b)
                );
            });

        let ultimoErro = null;

        for (const botao of ordenados) {
            try {
                return await capturarAnexoTeleSaude(
                    botao
                );
            } catch (erro) {
                ultimoErro = erro;
            }
        }

        throw ultimoErro || new Error(
            "Não foi possível capturar o PDF da receita Tele Saúde."
        );
    }

    function localizarBotoesDoAnexo(
        candidato
    ) {
        const visiveis = seletor =>
            [...document.querySelectorAll(seletor)].filter(
                elemento =>
                    elemento.isConnected &&
                    (
                        elemento.offsetParent !== null ||
                        elemento.getClientRects().length > 0
                    )
            );

        const acoes = base =>
            `${base}[title="Consultar"], ${base}[title="Baixar"]`;

        const numeroLinha =
            String(
                candidato.wicketpath || ""
            ).match(
                /_rows_(\d+)$/
            )?.[1];

        /*
         * Primeiro tenta a linha de mesmo número, que é o caso comum.
         */
        if (numeroLinha) {
            const daMesmaLinha = visiveis(
                acoes(
                    `a[wicketpath*="containerAnexos_tblAnexos_table_body_rows_${numeroLinha}_"]`
                )
            );

            if (daMesmaLinha.length) {
                return daMesmaLinha;
            }
        }

        /*
         * O painel de arquivos lista os anexos da linha JÁ selecionada e usa
         * numeração própria: o 5º anexo da tabela costuma aparecer como
         * "rows_1" aqui. Amarrar os dois números fazia receitas legítimas
         * falharem com "não abriu os arquivos".
         *
         * Quem garante que estes botões são do anexo certo é a troca da
         * assinatura do painel, verificada em capturarPDFDoAnexoPaciente.
         */
        return visiveis(
            acoes(
                'a[wicketpath*="containerAnexos_tblAnexos_table_body_rows_"]'
            )
        );
    }

    async function capturarAnexoTeleSaude(
        botao
    ) {
        const captura =
            criarCapturadorAnexoTeleSaude();

        try {
            clicarElementoCompleto(botao);
            return await captura.promessa;
        } finally {
            await esperar(160);
            captura.restaurar();
        }
    }

    function criarCapturadorAnexoTeleSaude() {
        const XHR = window.XMLHttpRequest;
        const xhrOpenOriginal =
            XHR.prototype.open;
        const xhrSendOriginal =
            XHR.prototype.send;
        const openOriginal =
            window.open;
        const openPdfBase64Original =
            window.openPdfBase64;
        const metadados =
            new WeakMap();
        const requisicoesInternas =
            new WeakSet();

        let concluido = false;
        let baixando = false;
        let timeout = null;
        let resolver;
        let rejeitar;

        const promessa =
            new Promise(
                (resolve, reject) => {
                    resolver = resolve;
                    rejeitar = reject;
                }
            );

        const falhar = erro => {
            if (concluido) {
                return;
            }

            concluido = true;
            clearTimeout(timeout);
            rejeitar(
                erro instanceof Error
                    ? erro
                    : new Error(String(erro))
            );
        };

        const finalizar = resultado => {
            if (concluido) {
                return;
            }

            concluido = true;
            clearTimeout(timeout);
            resolver(resultado);
        };

        const baixarURL = async (
            valor,
            profundidade = 0
        ) => {
            if (
                concluido ||
                baixando ||
                profundidade > 3
            ) {
                return;
            }

            let url;

            try {
                url = new URL(
                    valor,
                    location.href
                ).href;
            } catch (erro) {
                return;
            }

            baixando = true;

            try {
                const resposta =
                    await requisitarAnexoTeleSaude(
                        url,
                        XHR,
                        xhrOpenOriginal,
                        xhrSendOriginal,
                        requisicoesInternas
                    );

                if (
                    ehArrayBufferPDF(
                        resposta.bytes
                    )
                ) {
                    finalizar({
                        tipo: "pdf",
                        bytes:
                            resposta.bytes,
                        url:
                            resposta.urlFinal ||
                            url
                    });
                    return;
                }

                const texto =
                    new TextDecoder(
                        "utf-8"
                    ).decode(
                        resposta.bytes
                    );
                const base64 =
                    extrairPdfBase64DaRespostaWicket(
                        texto
                    );

                if (base64) {
                    finalizar({
                        tipo: "pdf",
                        bytes:
                            converterBase64ParaArrayBuffer(
                                base64
                            ),
                        url:
                            resposta.urlFinal ||
                            url
                    });
                    return;
                }

                const proximaURL =
                    extrairURLWindowOpenAnexo(
                        texto
                    );

                if (proximaURL) {
                    baixando = false;
                    await baixarURL(
                        proximaURL,
                        profundidade + 1
                    );
                    return;
                }

                if (
                    pareceConteudoDeReceita(
                        texto
                    )
                ) {
                    finalizar({
                        tipo: "html",
                        texto,
                        url:
                            resposta.urlFinal ||
                            url
                    });
                    return;
                }

                throw new Error(
                    "O endereço aberto pelo Wicket não retornou um PDF."
                );
            } catch (erro) {
                baixando = false;
                falhar(erro);
            }
        };

        window.open = function (url) {
            if (
                url &&
                url !== "about:blank"
            ) {
                baixarURL(url);
            }

            return criarJanelaFalsaAnexo(
                baixarURL
            );
        };

        window.openPdfBase64 = function (
            base64
        ) {
            try {
                finalizar({
                    tipo: "pdf",
                    bytes:
                        converterBase64ParaArrayBuffer(
                            String(
                                base64 || ""
                            )
                        ),
                    url: ""
                });
            } catch (erro) {
                falhar(erro);
            }

            return null;
        };

        XHR.prototype.open = function (
            metodo,
            url
        ) {
            metadados.set(this, {
                metodo:
                    String(
                        metodo || "GET"
                    ),
                url:
                    String(url || "")
            });

            return xhrOpenOriginal.apply(
                this,
                arguments
            );
        };

        XHR.prototype.send = function () {
            if (
                requisicoesInternas.has(this)
            ) {
                return xhrSendOriginal.apply(
                    this,
                    arguments
                );
            }

            this.addEventListener(
                "load",
                () => {
                    if (concluido) {
                        return;
                    }

                    const texto =
                        obterTextoSeguroXHRAnexo(
                            this
                        );

                    if (!texto) {
                        return;
                    }

                    const base64 =
                        extrairPdfBase64DaRespostaWicket(
                            texto
                        );

                    if (base64) {
                        try {
                            finalizar({
                                tipo: "pdf",
                                bytes:
                                    converterBase64ParaArrayBuffer(
                                        base64
                                    ),
                                url:
                                    this.responseURL ||
                                    ""
                            });
                        } catch (erro) {
                            falhar(erro);
                        }
                        return;
                    }

                    const url =
                        extrairURLWindowOpenAnexo(
                            texto
                        );

                    if (url) {
                        baixarURL(url);
                        return;
                    }

                    const ajaxLocation =
                        this.getResponseHeader(
                            "Ajax-Location"
                        );

                    if (ajaxLocation) {
                        baixarURL(
                            ajaxLocation
                        );
                    }
                },
                {
                    once: true
                }
            );

            return xhrSendOriginal.apply(
                this,
                arguments
            );
        };

        const limite =
            Math.max(
                1200,
                Math.min(
                    TEMPO_CAPTURA_ANEXO_MS,
                    tempoRestanteAuxiliarSeguro() -
                        MARGEM_FINAL_PROCESSO_MS
                )
            );

        timeout = setTimeout(
            () => {
                falhar(
                    new Error(
                        "O PDF Tele Saúde não foi capturado dentro do limite."
                    )
                );
            },
            limite
        );

        return {
            promessa,
            restaurar() {
                clearTimeout(timeout);
                window.open =
                    openOriginal;

                if (
                    typeof openPdfBase64Original ===
                    "function"
                ) {
                    window.openPdfBase64 =
                        openPdfBase64Original;
                } else {
                    try {
                        delete window.openPdfBase64;
                    } catch (erro) {
                        window.openPdfBase64 =
                            undefined;
                    }
                }

                XHR.prototype.open =
                    xhrOpenOriginal;
                XHR.prototype.send =
                    xhrSendOriginal;
            }
        };
    }

    function obterTextoSeguroXHRAnexo(xhr) {
        try {
            if (
                !xhr.responseType ||
                xhr.responseType === "text"
            ) {
                return (
                    xhr.responseText || ""
                );
            }

            if (
                typeof xhr.response ===
                "string"
            ) {
                return xhr.response;
            }
        } catch (erro) {
            /* resposta não textual */
        }

        return "";
    }

    function extrairURLWindowOpenAnexo(
        texto
    ) {
        const conteudo =
            String(texto || "")
                .replace(/&amp;/g, "&")
                .replace(/&#38;/g, "&");

        const padroes = [
            /window\.open\s*\(\s*["']([^"']+)["']/i,
            /open\s*\(\s*["']([^"']*IBehaviorListener[^"']+)["']/i
        ];

        for (const padrao of padroes) {
            const correspondencia =
                conteudo.match(padrao);

            if (
                correspondencia?.[1]
            ) {
                return correspondencia[1];
            }
        }

        return "";
    }

    function requisitarAnexoTeleSaude(
        url,
        XHR,
        xhrOpenOriginal,
        xhrSendOriginal,
        requisicoesInternas
    ) {
        return new Promise(
            (resolve, reject) => {
                const xhr = new XHR();
                requisicoesInternas.add(xhr);

                xhrOpenOriginal.call(
                    xhr,
                    "GET",
                    url,
                    true
                );

                xhr.withCredentials = true;
                xhr.responseType =
                    "arraybuffer";
                xhr.timeout =
                    Math.min(
                        12000,
                        Math.max(
                            1500,
                            tempoRestanteAuxiliarSeguro() -
                                MARGEM_FINAL_PROCESSO_MS
                        )
                    );

                try {
                    xhr.setRequestHeader(
                        "Accept",
                        "application/pdf,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
                    );
                } catch (erro) {
                    /* cabeçalho opcional */
                }

                xhr.addEventListener(
                    "load",
                    () => {
                        if (
                            xhr.status < 200 ||
                            xhr.status >= 400
                        ) {
                            reject(
                                new Error(
                                    `O PDF Tele Saúde retornou HTTP ${xhr.status}.`
                                )
                            );
                            return;
                        }

                        resolve({
                            bytes:
                                xhr.response,
                            urlFinal:
                                xhr.responseURL ||
                                url,
                            contentType:
                                xhr.getResponseHeader(
                                    "Content-Type"
                                ) || ""
                        });
                    },
                    {
                        once: true
                    }
                );

                xhr.addEventListener(
                    "error",
                    () =>
                        reject(
                            new Error(
                                "Erro de rede ao abrir o PDF Tele Saúde."
                            )
                        ),
                    {
                        once: true
                    }
                );

                xhr.addEventListener(
                    "timeout",
                    () =>
                        reject(
                            new Error(
                                "Tempo excedido ao abrir o PDF Tele Saúde."
                            )
                        ),
                    {
                        once: true
                    }
                );

                xhrSendOriginal.call(
                    xhr,
                    null
                );
            }
        );
    }

    function ehArrayBufferPDF(bytes) {
        if (
            !(bytes instanceof ArrayBuffer) ||
            bytes.byteLength < 5
        ) {
            return false;
        }

        return (
            new TextDecoder(
                "ascii"
            ).decode(
                new Uint8Array(
                    bytes.slice(0, 5)
                )
            ) === "%PDF-"
        );
    }

    function criarJanelaFalsaAnexo(
        abrirURL
    ) {
        const documento = {
            conteudo: "",
            open() {},
            write() {
                this.conteudo +=
                    [...arguments].join("");
            },
            writeln() {
                this.conteudo +=
                    [...arguments].join("") +
                    "\n";
            },
            close() {
                const url =
                    extrairURLWindowOpenAnexo(
                        this.conteudo
                    );

                if (url) {
                    abrirURL(url);
                }
            },
            body: {
                appendChild() {}
            },
            documentElement: {
                appendChild() {}
            },
            createElement() {
                return {
                    style: {},
                    setAttribute() {},
                    appendChild() {},
                    click() {},
                    remove() {}
                };
            }
        };

        return {
            document: documento,
            focus() {},
            print() {},
            close() {
                documento.close();
            },
            location: {
                href: "about:blank",
                assign(url) {
                    abrirURL(url);
                },
                replace(url) {
                    abrirURL(url);
                }
            }
        };
    }

    function clicarElementoCompleto(
        elemento
    ) {
        elemento.scrollIntoView({
            block: "center",
            inline: "nearest"
        });

        for (const tipo of [
            "pointerdown",
            "mousedown",
            "pointerup",
            "mouseup",
            "click"
        ]) {
            const Evento =
                tipo.startsWith(
                    "pointer"
                ) &&
                typeof PointerEvent ===
                    "function"
                    ? PointerEvent
                    : MouseEvent;

            elemento.dispatchEvent(
                new Evento(tipo, {
                    bubbles: true,
                    cancelable: true,
                    view: window,
                    button: 0,
                    buttons:
                        tipo.endsWith(
                            "down"
                        )
                            ? 1
                            : 0
                })
            );
        }
    }

    function obterAssinaturaPainelArquivosAnexo() {
        const painel =
            document.querySelector(
                '[wicketpath*="containerAnexos_tblAnexos"]'
            );

        if (!painel) {
            return "";
        }

        return normalizarEspacos(
            `${painel.textContent || ""} ${
                [...painel.querySelectorAll("a")]
                    .map(
                        item =>
                            item.getAttribute(
                                "wicketpath"
                            ) ||
                            item.getAttribute(
                                "href"
                            ) ||
                            item.title ||
                            ""
                    )
                    .join(" ")
            }`
        );
    }

    function localizarLinhaAnexoPaciente(candidato) {
        if (candidato.wicketpath) {
            const linha = document.querySelector(
                `[wicketpath="${escapeCss(
                    candidato.wicketpath
                )}"]`
            );

            if (linha) {
                return linha;
            }
        }

        const linhas = document.querySelectorAll(
            'tbody[wicketpath="panelContainer_nodePanel_wizard_form_panel_tblAnexoPaciente_table_body"] > tr'
        );

        return [...linhas].find(linha => {
            const descricao = obterTextoCelula(linha, 4);
            const dataHora =
                obterTextoCelula(linha, 3) ||
                obterTextoCelula(linha, 5);

            return (
                normalizarParaComparacao(descricao) ===
                    normalizarParaComparacao(
                        candidato.descricao
                    ) &&
                normalizarDataHoraAnexo(dataHora) ===
                    normalizarDataHoraAnexo(
                        candidato.dataHora
                    )
            );
        }) || null;
    }

    function fecharJanelasWicketDeConsulta() {
        document
            .querySelectorAll(
                '.w_content_1 a.w_close, ' +
                '.w_content_2 a.w_close'
            )
            .forEach(botao => {
                if (
                    botao.offsetParent !== null ||
                    botao.getClientRects().length
                ) {
                    try {
                        botao.click();
                    } catch (erro) {
                        /* sem ação */
                    }
                }
            });
    }

    function normalizarDataHoraAnexo(valor) {
        const texto = normalizarEspacos(valor);
        const correspondencia = texto.match(
            /(\d{2}\/\d{2}\/\d{4})(?:\s+(\d{2}:\d{2}))?/
        );

        if (!correspondencia) {
            return texto;
        }

        return correspondencia[2]
            ? `${correspondencia[1]} - ${correspondencia[2]}`
            : correspondencia[1];
    }

    /*
     * Nenhuma receita sobrevive a filtrarReceitasValidas além do maior prazo
     * configurado em CONFIGURACAO_VALIDADE_RECEITAS (hoje 8 meses, de BASICA).
     * Abrir anexos mais antigos que isso é trabalho jogado fora: o PDF é
     * baixado e lido só para ser descartado no fim. O limite é derivado da
     * configuração — e não fixado em código — para não voltar a divergir dela
     * quando os prazos operacionais mudarem.
     */
    function calcularDataMaisAntigaImportavel(referencia) {
        let maisAntiga = null;

        for (const configuracao of Object.values(
            CONFIGURACAO_VALIDADE_RECEITAS
        )) {
            const candidata = calcularDataFinalValidade(referencia, {
                ...configuracao,
                quantidade: -configuracao.quantidade
            });

            if (!maisAntiga || candidata < maisAntiga) {
                maisAntiga = candidata;
            }
        }

        maisAntiga.setHours(0, 0, 0, 0);
        return maisAntiga;
    }

    /*
     * Lista rápida: tudo dos últimos 10 meses entra, inclusive vencidas. Na
     * prática receitas de uso contínuo são dispensadas além da validade, e
     * uma receita tipo C só com medicamentos comuns vale de 3 a 6 meses. A
     * validade continua aparecendo em cada receita, como informação.
     */

    function dataDentroDaJanelaDaLista(valor) {
        const data = converterDataReceita(valor);

        if (!data || Number.isNaN(data.getTime())) {
            return true;
        }

        const limite = new Date();
        limite.setHours(0, 0, 0, 0);
        limite.setMonth(limite.getMonth() - MESES_JANELA_LISTA);
        return data >= limite;
    }

    function dataDentroDoPeriodoImportavel(valor) {
        const correspondencia = String(valor || "").match(
            /(\d{2})\/(\d{2})\/(\d{4})/
        );

        if (!correspondencia) {
            return true;
        }

        const data = new Date(
            Number(correspondencia[3]),
            Number(correspondencia[2]) - 1,
            Number(correspondencia[1])
        );
        const hoje = new Date();
        const limite = calcularDataMaisAntigaImportavel(hoje);

        return (
            !Number.isNaN(data.getTime()) &&
            data >= limite &&
            data <= hoje
        );
    }

    function mesclarReceitasSemDuplicar(...grupos) {
        const resultado = [];
        const vistos = new Set();

        for (const receita of grupos.flat()) {
            const codigo = String(
                receita.codigoValidador || ""
            ).replace(/\D/g, "");

            const medicamentos = (
                receita.medicamentos || []
            )
                .map(item =>
                    normalizarParaComparacao(item.nome)
                )
                .sort()
                .join("|");

            const chave = codigo
                ? `CODIGO:${codigo}`
                : [
                      normalizarDataHoraAnexo(
                          receita.dataHora
                      ),
                      normalizarParaComparacao(
                          receita.profissional
                      ),
                      medicamentos
                  ].join("::");

            if (vistos.has(chave)) {
                continue;
            }

            vistos.add(chave);
            resultado.push(receita);
        }

        return resultado;
    }

    function obterTextoCelula(linha, numero) {
        const celula = linha.querySelector(
            `td[wicketpath$="_cells_${numero}"]`
        );

        return normalizarEspacos(celula?.textContent || "");
    }

    function obterUnidadeAtualDoSistema() {
        /*
         * O CELK expõe o estabelecimento completo no atributo title,
         * mesmo quando o texto visível aparece truncado com "...".
         */
        const empresaLogada = document.querySelector(
            '[wicketpath="empresaLogada"]'
        );

        const peloCabecalho = normalizarEspacos(
            empresaLogada?.getAttribute("title") ||
            empresaLogada?.textContent ||
            ""
        ).replace(/\.\.\.$/, "");

        if (peloCabecalho) {
            return peloCabecalho;
        }

        /*
         * Fallback para páginas que usam outro cabeçalho. Procura o
         * estabelecimento já selecionado na própria dispensação.
         */
        const tokenEstabelecimento = document.querySelector(
            '[wicketpath="form_identificacao_empresa_descricao"] ' +
            'li[class*="token-input-token"] p'
        );

        return normalizarEspacos(
            tokenEstabelecimento?.textContent || ""
        ).replace(/^\s*\(\d+\)\s*/, "");
    }

    function filtrarReceitasAntesDoPDF(
        receitas
    ) {
        return receitas.filter(receita => {
            const situacao =
                normalizarParaComparacao(
                    receita.situacao
                );

            if (
                situacao &&
                situacao !== "PRESCRITO"
            ) {
                return false;
            }

            const categoria =
                identificarCategoriaValidade(
                    receita.tipoReceita
                );

            /*
             * Um tipo desconhecido pode ser identificado corretamente
             * somente no PDF. Nesse caso, não descartamos antecipadamente.
             */
            if (!categoria) {
                return true;
            }

            return estaDentroDaValidade(
                receita.dataHora,
                categoria
            );
        });
    }

    function candidatoEstaValidoAntesDoPDF(
        candidato
    ) {
        const categoria =
            identificarCategoriaValidade(
                candidato.tipoReceitaPrevisto
            );

        /*
         * Se a descrição não revelar o tipo, mantém o limite máximo usado
         * pela tabela. O PDF decidirá a categoria final.
         */
        if (!categoria) {
            return dataDentroDoPeriodoImportavel(
                candidato.dataHora
            );
        }

        return estaDentroDaValidade(
            candidato.dataHora,
            categoria
        );
    }

    function inferirTipoReceitaDoTituloAnexo(
        descricao
    ) {
        const texto =
            normalizarParaComparacao(
                descricao
            );

        if (
            texto.includes("ANTIBIOTICO") ||
            texto.includes("ANTIMICROBIANO") ||
            texto.includes("BRANCA ATB")
        ) {
            return "Branca ATB";
        }

        if (
            texto.includes(
                "RECEITUARIO ESPECIAL"
            ) ||
            texto.includes(
                "CONTROLE ESPECIAL"
            )
        ) {
            return "Branca ( C )";
        }

        if (
            texto.includes("RECEITA BASICA") ||
            texto.includes(
                "PRESCRICAO INTERNA"
            )
        ) {
            return "Receita Basica";
        }

        return "";
    }

    function estaDentroDaValidade(
        dataHora,
        categoria,
        referencia = new Date()
    ) {
        const dataEmissao =
            converterDataReceita(
                dataHora
            );

        const configuracao =
            CONFIGURACAO_VALIDADE_RECEITAS[
                categoria
            ];

        if (
            !dataEmissao ||
            !configuracao
        ) {
            return false;
        }

        const inicio =
            new Date(dataEmissao);
        inicio.setHours(
            0,
            0,
            0,
            0
        );

        const dataFinal =
            calcularDataFinalValidade(
                dataEmissao,
                configuracao
            );
        dataFinal.setHours(
            23,
            59,
            59,
            999
        );

        return (
            referencia >= inicio &&
            referencia <= dataFinal
        );
    }

    function filtrarReceitasValidas(
        receitas
    ) {
        const agora = new Date();
        const resultado = [];

        for (const receita of receitas) {
            if (
                normalizarParaComparacao(
                    receita.situacao
                ) !== "PRESCRITO"
            ) {
                continue;
            }

            const dataEmissao =
                converterDataReceita(
                    receita.dataHora
                );

            if (!dataEmissao) {
                continue;
            }

            const categoria =
                identificarCategoriaValidade(
                    receita.tipoReceita
                );

            if (!categoria) {
                continue;
            }

            const configuracao =
                CONFIGURACAO_VALIDADE_RECEITAS[
                    categoria
                ];

            if (
                !estaDentroDaValidade(
                    receita.dataHora,
                    categoria,
                    agora
                )
            ) {
                continue;
            }

            const dataFinal =
                calcularDataFinalValidade(
                    dataEmissao,
                    configuracao
                );

            receita.categoriaValidade =
                categoria;
            receita.rotuloValidade =
                configuracao.rotulo;
            receita.validadeAte =
                formatarDataReceita(
                    dataFinal
                );

            resultado.push(receita);
        }

        resultado.sort((a, b) => {
            const dataA =
                converterDataReceita(
                    a.dataHora
                )?.getTime() || 0;
            const dataB =
                converterDataReceita(
                    b.dataHora
                )?.getTime() || 0;

            return dataB - dataA;
        });

        return resultado;
    }

    function identificarCategoriaValidade(
        tipoReceita
    ) {
        const tipo =
            normalizarParaComparacao(
                tipoReceita
            );

        if (
            tipo.includes("ANTIBIOTICO") ||
            tipo.includes("ANTIMICROBIANO") ||
            tipo.includes("BRANCA ATB")
        ) {
            return "ANTIBIOTICO";
        }

        if (
            tipo.includes("BRANCA ( C )") ||
            tipo.includes("BRANCA (C)") ||
            tipo === "TIPO C" ||
            tipo.includes(
                "CONTROLE ESPECIAL"
            ) ||
            tipo.includes(
                "RECEITUARIO ESPECIAL"
            )
        ) {
            return "TIPO_C";
        }

        if (
            tipo.includes("RECEITA BASICA") ||
            tipo.includes(
                "PRESCRICAO INTERNA"
            ) ||
            tipo.includes(
                "MEDICAMENTO BASICO"
            )
        ) {
            return "BASICA";
        }

        if (
            tipo.includes("BRANCA (C2)") ||
            tipo.includes("BRANCA C2") ||
            tipo.includes("AZUL (B)") ||
            tipo === "AMARELA"
        ) {
            return "OUTROS_CONTROLADOS";
        }

        return null;
    }

    function calcularDataFinalValidade(
        dataEmissao,
        configuracao
    ) {
        const data =
            new Date(dataEmissao);

        if (
            configuracao.unidade ===
            "dias"
        ) {
            data.setDate(
                data.getDate() +
                    configuracao.quantidade
            );
            return data;
        }

        if (
            configuracao.unidade ===
            "meses"
        ) {
            return adicionarMesesSemEstourar(
                data,
                configuracao.quantidade
            );
        }

        if (
            configuracao.unidade ===
            "anos"
        ) {
            return adicionarAnosSemEstourar(
                data,
                configuracao.quantidade
            );
        }

        throw new Error(
            `Unidade de validade desconhecida: ${configuracao.unidade}`
        );
    }

    function adicionarMesesSemEstourar(
        dataOriginal,
        quantidade
    ) {
        const data =
            new Date(dataOriginal);
        const dia =
            data.getDate();

        data.setDate(1);
        data.setMonth(
            data.getMonth() +
                quantidade
        );

        const ultimoDia =
            new Date(
                data.getFullYear(),
                data.getMonth() + 1,
                0
            ).getDate();

        data.setDate(
            Math.min(
                dia,
                ultimoDia
            )
        );

        return data;
    }

    function adicionarAnosSemEstourar(
        dataOriginal,
        quantidade
    ) {
        const data =
            new Date(dataOriginal);
        const mes =
            data.getMonth();
        const dia =
            data.getDate();

        data.setDate(1);
        data.setFullYear(
            data.getFullYear() +
                quantidade
        );
        data.setMonth(mes);

        const ultimoDia =
            new Date(
                data.getFullYear(),
                mes + 1,
                0
            ).getDate();

        data.setDate(
            Math.min(
                dia,
                ultimoDia
            )
        );

        return data;
    }

    function formatarDataReceita(data) {
        return [
            String(
                data.getDate()
            ).padStart(2, "0"),
            String(
                data.getMonth() + 1
            ).padStart(2, "0"),
            data.getFullYear()
        ].join("/");
    }

    function converterDataReceita(dataHora) {
        const correspondencia = String(dataHora || "").match(
            /^(\d{2})\/(\d{2})\/(\d{4})/
        );

        if (!correspondencia) {
            return null;
        }

        const data = new Date(
            Number(correspondencia[3]),
            Number(correspondencia[2]) - 1,
            Number(correspondencia[1]),
            0,
            0,
            0,
            0
        );

        return Number.isNaN(data.getTime()) ? null : data;
    }

    function normalizarParaComparacao(valor) {
        return String(valor || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();
    }


    async function alterarSelectEAguardarTabela(select, valor) {
        const tabelaAntes = document.querySelector(
            '[wicketpath="panelContainer_nodePanel_form_containerHistorico_tblHistorico_table"]'
        );
        const assinaturaAntes = normalizarEspacos(
            tabelaAntes?.textContent || ""
        );

        definirSelect(select, valor);
        await esperar(400);

        await esperarCondicao(() => {
            const tabelaAtual = document.querySelector(
                '[wicketpath="panelContainer_nodePanel_form_containerHistorico_tblHistorico_table"]'
            );
            const assinaturaAtual = normalizarEspacos(
                tabelaAtual?.textContent || ""
            );
            const carregando = document.getElementById("carregando");
            const carregandoVisivel = carregando &&
                getComputedStyle(carregando).display !== "none";

            return (
                tabelaAtual !== tabelaAntes ||
                assinaturaAtual !== assinaturaAntes ||
                !carregandoVisivel
            );
        }, Math.min(TEMPO_ETAPA_AUXILIAR_MS, tempoRestanteAuxiliarSeguro()));

        await esperar(120);
    }

    function definirSelect(select, valor) {
        /*
         * No prontuário oculto, focar o select puxaria o cursor da tela da
         * dispensação para dentro do iframe (e o Esc, a digitação...).
         */
        if (!ehGuiaAuxiliarDoProntuario()) {
            select.focus();
        }
        select.value = String(valor);
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
    }


    async function complementarReceitasComPDF(receitas) {
        const pendentes = receitas.filter(
            receita => receita._botaoImprimirWicketpath
        );

        if (!pendentes.length) {
            return;
        }

        for (let indice = 0; indice < pendentes.length; indice += 1) {
            const receita = pendentes[indice];

            /*
             * Cada PDF pode levar alguns segundos. O progresso é publicado
             * aqui para o watchdog não confundir a leitura com um travamento.
             */
            atualizarGuiaAuxiliar();

            const restante = tempoRestanteAuxiliar();

            if (restante <= MARGEM_FINAL_PROCESSO_MS + 1000) {
                receita.erroRelatorio =
                    "PDF não consultado para respeitar o limite total de 45 segundos.";

                for (let j = indice + 1; j < pendentes.length; j += 1) {
                    pendentes[j].erroRelatorio =
                        "PDF não consultado para respeitar o limite total de 45 segundos.";
                }
                break;
            }


            const inicioReceita = performance.now();

            try {
                const botao = localizarBotaoImprimirDaReceita(receita);

                if (!botao) {
                    receita.erroRelatorio =
                        "Botão de impressão não encontrado.";
                    continue;
                }

                const inicioCaptura = performance.now();
                const relatorio =
                    await capturarRelatorioDoBotaoImprimir(botao);
                registrarTempo(
                    "receituario:captura",
                    inicioCaptura,
                    `${relatorio.origem || "?"}/${relatorio.tipo || "?"}`
                );

                const inicioLeitura = performance.now();
                const dados =
                    await extrairDadosDoRelatorio(relatorio);
                registrarTempo("receituario:leitura_pdf", inicioLeitura);

                if (dados.unidade) {
                    receita.unidade = dados.unidade;
                    receita.fonteUnidade =
                        relatorio.tipo === "pdf"
                            ? "relatorio_pdf"
                            : "relatorio_html";
                } else {
                    receita.erroUnidade =
                        "A unidade de origem não foi reconhecida no relatório.";
                }

                /*
                 * O PDF é a fonte preferencial para medicamentos.
                 * Quando não reconhecido, o histórico expandido é preservado.
                 */
                if (dados.medicamentos.length) {
                    receita.medicamentos = dados.medicamentos;
                    receita.fonteMedicamentos =
                        relatorio.tipo === "pdf"
                            ? "relatorio_pdf"
                            : "relatorio_html";
                } else if (!receita.medicamentos.length) {
                    receita.erroRelatorio =
                        relatorio.tipo === "pdf"
                            ? "O PDF foi lido, mas nenhum medicamento foi reconhecido."
                            : "A página de impressão foi lida, mas nenhum medicamento foi reconhecido.";
                }
            } catch (erro) {
                receita.erroRelatorio = erro?.message || String(erro);
                console.warn(
                    `[CELK TM] Falha ao ler o PDF da receita ${receita.dataHora}:`,
                    erro
                );
            }

            registrarTempo("receituario:receita_completa", inicioReceita);
            await esperar(25);
        }
    }

    function localizarBotaoImprimirDaReceita(receita) {
        if (receita._botaoImprimirWicketpath) {
            const peloCaminho = document.querySelector(
                `[wicketpath="${escapeCss(receita._botaoImprimirWicketpath)}"]`
            );

            /*
             * A numeração das linhas muda depois de filtros e expansões: o
             * mesmo caminho pode apontar para OUTRA receita. Só vale se a
             * linha ainda tiver a mesma data e o mesmo profissional.
             */
            const linhaDoCaminho = peloCaminho?.closest("tr");

            if (
                linhaDoCaminho &&
                obterTextoCelula(linhaDoCaminho, 3) === receita.dataHora &&
                (!receita.profissional ||
                    obterTextoCelula(linhaDoCaminho, 7) === receita.profissional)
            ) {
                return peloCaminho;
            }
        }

        const linhas = document.querySelectorAll(
            'tbody[wicketpath*="containerHistorico_tblHistorico_table_body"] > tr'
        );

        for (const linha of linhas) {
            if (obterTextoCelula(linha, 3) !== receita.dataHora) {
                continue;
            }

            if (
                receita.profissional &&
                obterTextoCelula(linha, 7) !== receita.profissional
            ) {
                continue;
            }

            const botao = linha.querySelector('a[title="Imprimir"]');

            if (botao) {
                return botao;
            }
        }

        return null;
    }

    async function capturarRelatorioDoBotaoImprimir(botao) {
        const captura = criarCapturadorDeRelatorio();

        try {
            botao.click();
            const resultado = await captura.promessa;

            if (resultado.bytes) {
                return {
                    tipo: "pdf",
                    origem: "ajax_direto",
                    bytes: resultado.bytes,
                    url: resultado.url || ""
                };
            }

            if (resultado.texto) {
                return {
                    tipo: "html",
                    origem: "ajax_direto",
                    texto: resultado.texto,
                    url: resultado.url || ""
                };
            }

            if (!resultado.url) {
                throw new Error(
                    "A impressão foi acionada, mas o conteúdo do relatório não foi localizado."
                );
            }

            /*
             * Caminho caro: a resposta AJAX só trouxe um endereço, então é
             * preciso uma segunda ida ao servidor para buscar o PDF em si.
             */
            return {
                ...(await baixarRelatorio(resultado.url)),
                origem: "get_extra"
            };
        } finally {
            /*
             * A resposta XHR é lida antes de o Wicket executar o
             * bloco <evaluate>. Esta pequena espera mantém
             * openPdfBase64 interceptado e evita abrir uma guia.
             */
            await esperar(120);
            captura.restaurar();
        }
    }

    function criarCapturadorDeRelatorio() {
        let concluido = false;
        let timeout = null;
        let observer = null;
        let intervaloPopup = null;
        let popupOculto = null;

        const openOriginal = window.open;
        const openPdfBase64Original = window.openPdfBase64;
        const fetchOriginal =
            typeof window.fetch === "function"
                ? window.fetch.bind(window)
                : null;
        const criarObjectURLOriginal = URL.createObjectURL.bind(URL);
        const XHR = window.XMLHttpRequest;
        const xhrOpenOriginal = XHR.prototype.open;
        const xhrSendOriginal = XHR.prototype.send;
        const metadados = new WeakMap();

        let resolver;
        let rejeitar;

        const promessa = new Promise((resolve, reject) => {
            resolver = resolve;
            rejeitar = reject;
        });

        const removerPopupOculto = () => {
            clearInterval(intervaloPopup);
            intervaloPopup = null;

            try {
                popupOculto?.frame?.remove();
            } catch (erro) {
                console.warn(
                    "[CELK TM] Não foi possível remover o relatório oculto:",
                    erro
                );
            }

            popupOculto = null;
        };

        const finalizar = resultado => {
            if (concluido) {
                return;
            }

            concluido = true;
            clearTimeout(timeout);
            observer?.disconnect();
            removerPopupOculto();
            resolver(resultado);
        };

        const falhar = mensagem => {
            if (concluido) {
                return;
            }

            concluido = true;
            clearTimeout(timeout);
            observer?.disconnect();
            removerPopupOculto();
            rejeitar(new Error(mensagem));
        };

        const considerarURL = valor => {
            const url = normalizarURLRelatorio(valor);

            if (!url) {
                return false;
            }

            /*
             * A URL pode apontar para PDF ou para uma página HTML de
             * impressão. A verificação do tipo é feita posteriormente.
             */
            finalizar({ url });
            return true;
        };

        const considerarBlob = async blob => {
            if (!(blob instanceof Blob)) {
                return false;
            }

            const tipo = String(blob.type || "").toLowerCase();
            const bytes = await blob.arrayBuffer();
            const assinatura = new TextDecoder("ascii").decode(
                new Uint8Array(bytes.slice(0, 5))
            );

            if (tipo.includes("pdf") || assinatura === "%PDF-") {
                finalizar({ bytes });
                return true;
            }

            if (
                tipo.includes("html") ||
                tipo.includes("text") ||
                !tipo
            ) {
                const texto = new TextDecoder("utf-8").decode(bytes);

                if (pareceConteudoDeReceita(texto)) {
                    finalizar({ texto });
                    return true;
                }
            }

            return false;
        };

        const considerarRespostaTextual = texto => {
            const conteudo = String(texto || "");

            const pdfBase64 = extrairPdfBase64DaRespostaWicket(
                conteudo
            );

            if (pdfBase64) {
                try {
                    finalizar({
                        bytes: converterBase64ParaArrayBuffer(
                            pdfBase64
                        )
                    });
                    return true;
                } catch (erro) {
                    console.warn(
                        "[CELK TM] Falha ao decodificar PDF Base64:",
                        erro
                    );
                }
            }

            if (pareceConteudoDeReceita(conteudo)) {
                finalizar({ texto: conteudo });
                return true;
            }

            const candidatos = extrairURLsDeRelatorio(conteudo);

            for (const candidato of candidatos) {
                if (considerarURL(candidato)) {
                    return true;
                }
            }

            return false;
        };

        const inspecionarPopup = (forcar = false) => {
            if (concluido || !popupOculto?.frame?.isConnected) {
                return false;
            }

            const frame = popupOculto.frame;

            try {
                const janela = frame.contentWindow;
                const documento = frame.contentDocument;
                const href = janela?.location?.href || "";

                if (
                    href &&
                    href !== "about:blank" &&
                    href !== location.href
                ) {
                    const texto =
                        documento?.body?.innerText ||
                        documento?.body?.textContent ||
                        "";
                    const html =
                        documento?.documentElement?.outerHTML ||
                        "";

                    if (
                        pareceConteudoDeReceita(texto) ||
                        pareceConteudoDeReceita(html) ||
                        (forcar && normalizarEspacos(texto).length >= 80)
                    ) {
                        finalizar({
                            texto: html || texto,
                            url: href
                        });
                        return true;
                    }

                    /*
                     * Quando a página ainda não terminou de montar o
                     * relatório, aguarda a próxima inspeção. Se for um
                     * visualizador de PDF, o fetch posterior usará a URL.
                     */
                    if (
                        /(?:\.pdf(?:[?#]|$)|relatorio|report|impress)/i.test(
                            href
                        ) &&
                        documento?.readyState === "complete" &&
                        !normalizarEspacos(texto)
                    ) {
                        finalizar({ url: href });
                        return true;
                    }
                }

                const texto =
                    documento?.body?.innerText ||
                    documento?.body?.textContent ||
                    "";
                const html =
                    documento?.documentElement?.outerHTML ||
                    "";

                if (
                    pareceConteudoDeReceita(texto) ||
                    pareceConteudoDeReceita(html) ||
                    (forcar && normalizarEspacos(texto).length >= 80)
                ) {
                    finalizar({
                        texto: html || texto,
                        url: href && href !== "about:blank" ? href : ""
                    });
                    return true;
                }
            } catch (erro) {
                /*
                 * Mesmo domínio é esperado. Caso o conteúdo seja entregue
                 * por um visualizador interno, a URL ainda pode ser lida
                 * pelo evento load ou pelas interceptações de rede.
                 */
                console.debug(
                    "[CELK TM] Relatório oculto ainda não acessível:",
                    erro
                );
            }

            return false;
        };

        const criarPopupOculto = urlInicial => {
            removerPopupOculto();

            const frame = document.createElement("iframe");
            frame.name = `tm_celk_relatorio_${Date.now()}`;
            frame.setAttribute("aria-hidden", "true");

            Object.assign(frame.style, {
                position: "fixed",
                left: "-10000px",
                top: "-10000px",
                width: "1100px",
                height: "900px",
                opacity: "0",
                visibility: "hidden",
                pointerEvents: "none",
                border: "0",
                zIndex: "-1"
            });

            frame.src = "about:blank";
            document.body.appendChild(frame);

            const janela = frame.contentWindow;
            const documento = frame.contentDocument;

            const agendarInspecao = forcar => {
                setTimeout(() => inspecionarPopup(Boolean(forcar)), 0);
                setTimeout(() => inspecionarPopup(Boolean(forcar)), 150);
                setTimeout(() => inspecionarPopup(Boolean(forcar)), 500);
            };

            try {
                const writeOriginal =
                    documento?.write?.bind(documento);
                const writelnOriginal =
                    documento?.writeln?.bind(documento);
                const closeOriginal =
                    documento?.close?.bind(documento);

                if (writeOriginal) {
                    documento.write = function () {
                        const retorno = writeOriginal(...arguments);
                        agendarInspecao(false);
                        return retorno;
                    };
                }

                if (writelnOriginal) {
                    documento.writeln = function () {
                        const retorno = writelnOriginal(...arguments);
                        agendarInspecao(false);
                        return retorno;
                    };
                }

                if (closeOriginal) {
                    documento.close = function () {
                        const retorno = closeOriginal(...arguments);
                        agendarInspecao(true);
                        return retorno;
                    };
                }

                janela.print = function () {
                    inspecionarPopup(true);
                };

                const closeJanelaOriginal =
                    typeof janela.close === "function"
                        ? janela.close.bind(janela)
                        : null;

                janela.close = function () {
                    inspecionarPopup(true);

                    try {
                        closeJanelaOriginal?.();
                    } catch (erro) {
                        console.debug(erro);
                    }
                };
            } catch (erro) {
                console.warn(
                    "[CELK TM] Não foi possível preparar a janela de impressão oculta:",
                    erro
                );
            }

            frame.addEventListener("load", () => {
                agendarInspecao(false);
            });

            popupOculto = {
                frame,
                janela
            };

            intervaloPopup = setInterval(() => {
                inspecionarPopup(false);
            }, 200);

            if (urlInicial) {
                try {
                    frame.src = new URL(urlInicial, location.href).href;
                } catch (erro) {
                    console.warn(
                        "[CELK TM] URL inicial de impressão inválida:",
                        erro
                    );
                }
            }

            return janela;
        };

        /*
         * O CELK envia o PDF diretamente na resposta AJAX:
         * openPdfBase64('JVBERi0x...')
         *
         * Interceptar esta função elimina a janela de impressão
         * e permite recuperar o PDF imediatamente.
         */
        window.openPdfBase64 = function (base64) {
            try {
                finalizar({
                    bytes: converterBase64ParaArrayBuffer(
                        String(base64 || "")
                    )
                });
            } catch (erro) {
                falhar(
                    `Não foi possível decodificar o PDF Base64: ${erro.message}`
                );
            }

            return null;
        };

        window.open = function (url) {
            return criarPopupOculto(url);
        };

        URL.createObjectURL = function (objeto) {
            const url = criarObjectURLOriginal(objeto);
            considerarBlob(objeto).catch(erro => console.warn(erro));
            return url;
        };

        XHR.prototype.open = function (metodo, url) {
            metadados.set(this, {
                metodo: String(metodo || "GET").toUpperCase(),
                url: String(url || "")
            });

            return xhrOpenOriginal.apply(this, arguments);
        };

        XHR.prototype.send = function () {
            this.addEventListener(
                "loadend",
                () => {
                    if (concluido) {
                        return;
                    }

                    try {
                        const tipo = String(
                            this.getResponseHeader("Content-Type") || ""
                        ).toLowerCase();

                        if (
                            tipo.includes("application/pdf") ||
                            this.responseType === "arraybuffer" ||
                            this.responseType === "blob"
                        ) {
                            if (this.response instanceof Blob) {
                                considerarBlob(this.response).catch(erro =>
                                    console.warn(erro)
                                );
                                return;
                            }

                            if (this.response instanceof ArrayBuffer) {
                                const assinatura =
                                    new TextDecoder("ascii").decode(
                                        new Uint8Array(
                                            this.response.slice(0, 5)
                                        )
                                    );

                                if (
                                    tipo.includes("application/pdf") ||
                                    assinatura === "%PDF-"
                                ) {
                                    finalizar({ bytes: this.response });
                                    return;
                                }
                            }
                        }

                        if (
                            !this.responseType ||
                            this.responseType === "text"
                        ) {
                            considerarRespostaTextual(this.responseText);
                        }

                        const dados = metadados.get(this);
                        const respostaURL = this.responseURL || dados?.url;

                        if (
                            respostaURL &&
                            /(?:\.pdf(?:[?#]|$)|relatorio|report|impress)/i.test(
                                respostaURL
                            )
                        ) {
                            considerarURL(respostaURL);
                        }
                    } catch (erro) {
                        console.warn(
                            "[CELK TM] Não foi possível inspecionar a resposta de impressão:",
                            erro
                        );
                    }
                },
                { once: true }
            );

            return xhrSendOriginal.apply(this, arguments);
        };

        if (fetchOriginal) {
            window.fetch = function () {
                const retorno = fetchOriginal(...arguments);

                retorno
                    .then(async resposta => {
                        if (concluido) {
                            return;
                        }

                        const tipo = String(
                            resposta.headers.get("Content-Type") || ""
                        ).toLowerCase();

                        if (tipo.includes("application/pdf")) {
                            finalizar({
                                bytes: await resposta.clone().arrayBuffer(),
                                url: resposta.url
                            });
                            return;
                        }

                        considerarRespostaTextual(
                            await resposta.clone().text()
                        );
                    })
                    .catch(() => {});

                return retorno;
            };
        }

        observer = new MutationObserver(registros => {
            for (const registro of registros) {
                for (const no of registro.addedNodes) {
                    if (!(no instanceof Element)) {
                        continue;
                    }

                    const elementos = [
                        no,
                        ...(
                            no.querySelectorAll?.(
                                "iframe[src], embed[src], object[data], a[href]"
                            ) || []
                        )
                    ];

                    for (const elemento of elementos) {
                        const valor =
                            elemento.getAttribute?.("src") ||
                            elemento.getAttribute?.("data") ||
                            elemento.getAttribute?.("href");

                        if (valor) {
                            considerarURL(valor);
                        }
                    }
                }
            }
        });

        observer.observe(document.documentElement, {
            childList: true,
            subtree: true
        });

        const limiteRelatorio = Math.max(900, Math.min(
            tempoRelatorioMs,
            tempoRestanteAuxiliarSeguro() - MARGEM_FINAL_PROCESSO_MS
        ));

        timeout = setTimeout(() => {
            /*
             * Última tentativa: alguns plugins escrevem a página inteira
             * e não chamam print() nem close().
             */
            if (inspecionarPopup(true)) {
                return;
            }

            falhar(
                "O relatório não foi capturado em " +
                    (limiteRelatorio / 1000).toFixed(1).replace(".0", "") +
                    " segundos."
            );
        }, limiteRelatorio);

        const restaurar = () => {
            clearTimeout(timeout);
            observer?.disconnect();
            removerPopupOculto();
            window.open = openOriginal;

            if (typeof openPdfBase64Original === "function") {
                window.openPdfBase64 = openPdfBase64Original;
            } else {
                try {
                    delete window.openPdfBase64;
                } catch (erro) {
                    window.openPdfBase64 = undefined;
                }
            }

            URL.createObjectURL = criarObjectURLOriginal;
            XHR.prototype.open = xhrOpenOriginal;
            XHR.prototype.send = xhrSendOriginal;

            if (fetchOriginal) {
                window.fetch = fetchOriginal;
            }
        };

        return {
            promessa,
            restaurar
        };
    }

    function extrairPdfBase64DaRespostaWicket(texto) {
        const conteudo = String(texto || "");

        const correspondencia = conteudo.match(
            /openPdfBase64\s*\(\s*(['"])([A-Za-z0-9+/=\r\n]+)\1\s*\)/
        );

        if (!correspondencia?.[2]) {
            return "";
        }

        return correspondencia[2].replace(/\s+/g, "");
    }

    function converterBase64ParaArrayBuffer(base64) {
        const valor = String(base64 || "")
            .replace(/^data:application\/pdf;base64,/i, "")
            .replace(/\s+/g, "");

        if (!valor) {
            throw new Error("Conteúdo Base64 vazio.");
        }

        const binario = atob(valor);
        const bytes = new Uint8Array(binario.length);

        for (let indice = 0; indice < binario.length; indice += 1) {
            bytes[indice] = binario.charCodeAt(indice);
        }

        const assinatura = new TextDecoder("ascii").decode(
            bytes.slice(0, 5)
        );

        if (assinatura !== "%PDF-") {
            throw new Error(
                "O conteúdo Base64 recebido não possui assinatura PDF."
            );
        }

        return bytes.buffer;
    }

    function pareceConteudoDeReceita(valor) {
        const texto = normalizarEspacos(
            String(valor || "")
                .replace(/<[^>]+>/g, " ")
        );

        if (texto.length < 60) {
            return false;
        }

        const temTitulo =
            /(?:RECEITUÁRIO|RECEITUARIO|RECEITA DE CONTROLE ESPECIAL)/i.test(
                texto
            );
        const temUso =
            /(?:USO ORAL|USO INTERNO|USO EXTERNO)/i.test(texto);
        const temItem =
            /\b\d{1,2}\s*[.)]\s*.{2,100}?\b\d+(?:[.,]\d+)?\s*(?:CP|CPS|COMP|COMPRIMIDOS?|CX|CXS|CAPS?|FR|AMP|UN)\b/i.test(
                texto
            );

        return (temTitulo && temItem) || (temUso && temItem);
    }

    function extrairURLsDeRelatorio(texto) {
        const decodificado = texto
            .replace(/&amp;/g, "&")
            .replace(/&#38;/g, "&")
            .replace(/\\u0026/g, "&")
            .replace(/\\\//g, "/");
        const resultados = [];
        /*
         * Sem "src=" genérico: ele pegava o <script src> do Google Tag
         * Manager da página e o código do script aparecia como receita.
         * Só iframe/embed/object, que são onde um visualizador põe o PDF.
         */
        const expressoes = [
            /window\.open\(\s*["']([^"']+)["']/gi,
            /location(?:\.href)?\s*=\s*["']([^"']+)["']/gi,
            /<(?:iframe|embed|object)\b[^>]*?\b(?:src|data)\s*=\s*["']([^"']+)["']/gi,
            /["']([^"']+(?:\.pdf(?:\?[^"']*)?|relatorio[^"']*|report[^"']*|impress[^"']*))["']/gi
        ];

        for (const expressao of expressoes) {
            let correspondencia;

            while ((correspondencia = expressao.exec(decodificado))) {
                resultados.push(correspondencia[1]);
            }
        }

        return resultados;
    }

    function normalizarURLRelatorio(valor) {
        if (!valor) {
            return null;
        }

        const texto = String(valor)
            .trim()
            .replace(/&amp;/g, "&")
            .replace(/&#38;/g, "&");

        if (
            !texto ||
            texto === "#" ||
            texto === "about:blank" ||
            texto.startsWith("javascript:")
        ) {
            return null;
        }

        try {
            return new URL(texto, location.href).href;
        } catch (erro) {
            return null;
        }
    }

    async function baixarRelatorio(url, profundidade = 0) {
        if (profundidade > 2) {
            throw new Error(
                "O relatório gerou redirecionamentos demais."
            );
        }

        const resposta = await fetch(url, {
            credentials: "include",
            cache: "no-store"
        });

        if (!resposta.ok) {
            throw new Error(
                `O relatório retornou HTTP ${resposta.status}.`
            );
        }

        const bytes = await resposta.arrayBuffer();
        const assinatura = new TextDecoder("ascii").decode(
            new Uint8Array(bytes.slice(0, 5))
        );
        const tipo = String(
            resposta.headers.get("Content-Type") || ""
        ).toLowerCase();

        if (tipo.includes("pdf") || assinatura === "%PDF-") {
            return {
                tipo: "pdf",
                bytes,
                url: resposta.url || url
            };
        }

        const texto = decodificarTextoRelatorio(bytes, tipo);

        if (pareceConteudoDeReceita(texto)) {
            return {
                tipo: "html",
                texto,
                url: resposta.url || url
            };
        }

        const candidatos = extrairURLsDeRelatorio(texto);

        for (const candidato of candidatos) {
            const urlCandidata = normalizarURLRelatorio(candidato);

            if (!urlCandidata || urlCandidata === url) {
                continue;
            }

            /* Só endereços do próprio CELK, e nunca scripts, estilos ou imagens. */
            let destino;

            try {
                destino = new URL(urlCandidata);
            } catch (erro) {
                continue;
            }

            if (
                destino.origin !== location.origin ||
                /\.(?:js|css|png|jpe?g|gif|svg|ico|woff2?)$/i.test(destino.pathname)
            ) {
                continue;
            }

            console.info(
                "[CELK TM] Relatório: seguindo",
                destino.pathname + destino.search.slice(0, 80)
            );

            try {
                return await baixarRelatorio(
                    urlCandidata,
                    profundidade + 1
                );
            } catch (erro) {
                console.debug(
                    "[CELK TM] Candidato de relatório descartado:",
                    urlCandidata,
                    erro
                );
            }
        }

        /*
         * Página que não é receita (visualizador montado por JavaScript,
         * tela de erro...): melhor falhar e usar os itens do Receituário do
         * que mostrar código como se fosse a receita.
         */
        console.info(
            "[CELK TM] Relatório sem PDF em",
            new URL(resposta.url || url).pathname,
            `(${tipo || "sem tipo"}, ${bytes.byteLength} bytes)`
        );
        throw new Error("A impressão não devolveu o PDF da receita.");
    }

    function decodificarTextoRelatorio(bytes, tipoConteudo) {
        const correspondencia = String(tipoConteudo || "").match(
            /charset\s*=\s*["']?([^;"'\s]+)/i
        );
        const charset = correspondencia?.[1] || "utf-8";

        try {
            return new TextDecoder(charset).decode(bytes);
        } catch (erro) {
            return new TextDecoder("utf-8").decode(bytes);
        }
    }

    async function extrairDadosDoRelatorio(relatorio) {
        if (relatorio.tipo === "pdf") {
            return await extrairDadosDoPDF(relatorio.bytes);
        }

        const linhas = montarLinhasDoRelatorioTexto(relatorio.texto);
        const encontrados = interpretarMedicamentosDoPDF(linhas);

        const metadados =
            extrairMetadadosReceitaDasLinhas(linhas);

        return {
            unidade: extrairUnidadeOrigemDasLinhas(linhas),
            medicamentos: removerMedicamentosDuplicados(encontrados),
            linhas,
            ...metadados
        };
    }

    function montarLinhasDoRelatorioTexto(conteudo) {
        const bruto = String(conteudo || "");
        const linhas = [];

        if (/<[a-z][\s\S]*>/i.test(bruto)) {
            const documento = new DOMParser().parseFromString(
                bruto,
                "text/html"
            );

            documento
                .querySelectorAll("script, style, noscript")
                .forEach(elemento => elemento.remove());

            for (const linhaTabela of documento.querySelectorAll("tr")) {
                const celulas = [...linhaTabela.querySelectorAll("th, td")]
                    .map(celula => normalizarEspacos(celula.textContent))
                    .filter(Boolean);

                if (celulas.length) {
                    linhas.push(celulas.join(" "));
                }
            }

            const htmlComQuebras = (
                documento.body?.innerHTML ||
                documento.documentElement?.innerHTML ||
                bruto
            )
                .replace(/<br\s*\/?>/gi, "\n")
                .replace(
                    /<\/(?:div|p|li|h[1-6]|section|article|header|footer|tr|table)>/gi,
                    "\n"
                )
                .replace(/<\/td>/gi, " ");

            const auxiliar = document.createElement("div");
            auxiliar.innerHTML = htmlComQuebras;
            linhas.push(
                ...String(auxiliar.textContent || "")
                    .split(/\r?\n/)
                    .map(normalizarLinhaPDF)
                    .filter(Boolean)
            );

            const textoVisivel =
                documento.body?.innerText ||
                documento.body?.textContent ||
                "";

            linhas.push(
                ...String(textoVisivel)
                    .split(/\r?\n/)
                    .map(normalizarLinhaPDF)
                    .filter(Boolean)
            );
        } else {
            linhas.push(
                ...bruto
                    .split(/\r?\n/)
                    .map(normalizarLinhaPDF)
                    .filter(Boolean)
            );
        }

        /*
         * Elimina linhas repetidas geradas pela combinação das estratégias,
         * mas preserva a ordem. As duas vias iguais da receita são removidas
         * posteriormente pelo identificador completo do medicamento.
         */
        const vistos = new Set();

        return linhas.filter(linha => {
            const chave = normalizar(linha);

            if (!chave || vistos.has(chave)) {
                return false;
            }

            vistos.add(chave);
            return true;
        });
    }

    async function extrairDadosDoPDF(arrayBuffer) {
        const biblioteca = window.pdfjsLib;

        if (!biblioteca?.getDocument) {
            throw new Error("A biblioteca PDF.js não foi carregada.");
        }

        /*
         * Na extensão, o pdf.worker.min.js é carregado como content script
         * e deixa window.pdfjsWorker pronto: o PDF.js o usa na própria
         * página, sem baixar nada. O endereço do cdnjs fica só para o caso
         * de o worker local não ter sido carregado (userscript antigo).
         */
        if (biblioteca.GlobalWorkerOptions && !window.pdfjsWorker) {
            biblioteca.GlobalWorkerOptions.workerSrc =
                "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        }

        const tarefa = biblioteca.getDocument({
            data: new Uint8Array(arrayBuffer)
        });
        const pdf = await tarefa.promise;
        const totalPaginas = pdf.numPages; // lido antes do destroy()
        const encontrados = [];
        const unidadesEncontradas = [];
        const todasAsLinhas = [];

        try {
            for (let numeroPagina = 1; numeroPagina <= pdf.numPages; numeroPagina += 1) {
                const pagina = await pdf.getPage(numeroPagina);
                const viewport = pagina.getViewport({ scale: 1 });
                const conteudo = await pagina.getTextContent({
                    normalizeWhitespace: true,
                    disableCombineTextItems: false
                });
                /*
                 * item.transform traz a posi\u00E7\u00E3o em espa\u00E7o de usu\u00E1rio do PDF,
                 * que IGNORA /Rotate. J\u00E1 viewport.width considera a rota\u00E7\u00E3o.
                 * Numa p\u00E1gina com /Rotate 90 (as receitas de controle
                 * especial em duas vias v\u00EAm assim) misturar os dois fazia a
                 * divis\u00E3o em colunas cair no eixo errado: as "linhas" viravam
                 * colunas visuais e o cabe\u00E7alho inteiro era colado no nome do
                 * medicamento.
                 *
                 * applyTransform leva o ponto para o espa\u00E7o da viewport, onde
                 * X e Y correspondem ao que se v\u00EA na tela.
                 */
                const paraViewport = ponto =>
                    biblioteca.Util?.applyTransform
                        ? biblioteca.Util.applyTransform(
                            ponto,
                            viewport.transform
                        )
                        : ponto;

                const itens = conteudo.items
                    .filter(item => normalizarEspacos(item.str))
                    .map(item => {
                        const [x, yDispositivo] = paraViewport([
                            Number(item.transform?.[4] || 0),
                            Number(item.transform?.[5] || 0)
                        ]);

                        return {
                            texto: normalizarEspacos(
                                String(item.str || "")
                                    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, "")
                                    .replace(/\u00A0/g, " ")
                            ),
                            x,
                            /*
                             * Na viewport o Y cresce para baixo; o resto do
                             * c\u00F3digo assume a conven\u00E7\u00E3o do PDF (cresce para
                             * cima), ent\u00E3o o sinal \u00E9 invertido aqui.
                             */
                            y: -yDispositivo,
                            largura: Number(item.width || 0)
                        };
                    });
                /*
                 * Só as receitas em duas vias lado a lado (página deitada)
                 * são divididas ao meio. Numa receita em pé, dividir cortava
                 * "CLORPROMAZINA 25 MG | ORAL" no meio e nada era reconhecido.
                 */
                const meio = viewport.width / 2;
                const duasVias = viewport.width > viewport.height;
                const colunas = duasVias
                    ? [
                          itens.filter(item => item.x < meio),
                          itens.filter(item => item.x >= meio)
                      ]
                    : [itens];

                const medicamentosPorColuna = [];

                for (const itensColuna of colunas) {
                    if (!itensColuna.length) {
                        continue;
                    }

                    const linhas = montarLinhasDoPDF(itensColuna);
                    todasAsLinhas.push(...linhas);
                    medicamentosPorColuna.push(
                        ...interpretarMedicamentosDoPDF(linhas)
                    );

                    const unidade =
                        extrairUnidadeOrigemDasLinhas(linhas);

                    if (unidade) {
                        unidadesEncontradas.push(unidade);
                    }
                }

                const linhasFluxo = montarLinhasPeloFluxoPDF(
                    conteudo.items
                );
                todasAsLinhas.push(...linhasFluxo);

                /*
                 * As duas estratégias leem a MESMA página. Somar os dois
                 * resultados duplicava cada medicamento, porque a posologia
                 * remontada difere entre elas e escapava da deduplicação.
                 * A leitura por colunas é a preferencial; o fluxo contínuo
                 * só entra quando ela não reconhece nada.
                 */
                encontrados.push(
                    ...(
                        medicamentosPorColuna.length
                            ? medicamentosPorColuna
                            : interpretarMedicamentosDoPDF(linhasFluxo)
                    )
                );

                const unidadeFluxo =
                    extrairUnidadeOrigemDasLinhas(linhasFluxo);

                if (unidadeFluxo) {
                    unidadesEncontradas.push(unidadeFluxo);
                }
            }
        } finally {
            try {
                await pdf.destroy();
            } catch (erro) {
                console.warn("[CELK TM] Falha ao liberar PDF.js:", erro);
            }
        }

        const medicamentos =
            removerMedicamentosDuplicados(encontrados);
        const unidade =
            escolherUnidadeOrigem(unidadesEncontradas) ||
            extrairUnidadeOrigemDasLinhas(todasAsLinhas);

        const linhasUnicas = [...new Set(
            todasAsLinhas.map(normalizarLinhaPDF).filter(Boolean)
        )];

        /*
         * Diagnóstico: junto do aviso vão as linhas que o PDF.js extraiu,
         * para descobrir por que o parser não reconheceu nenhum item
         * (formato de linha novo, colunas trocadas, texto em imagem...).
         * Um PDF sem nenhuma linha é imagem escaneada, sem texto para ler.
         */
        if (!medicamentos.length) {
            console.warn(
                `[CELK TM] PDF lido sem medicamentos reconhecidos ` +
                    `(${totalPaginas} página(s), ${linhasUnicas.length} linha(s) de texto). ` +
                    "Linhas lidas:\n" +
                    (linhasUnicas.length
                        ? linhasUnicas.slice(0, 150).join("\n")
                        : "(nenhuma: o PDF parece ser imagem, sem texto)")
            );
        }

        if (!unidade) {
            console.warn(
                "[CELK TM] PDF lido sem unidade de origem reconhecida."
            );
        }
        const metadados =
            extrairMetadadosReceitaDasLinhas(linhasUnicas);

        return {
            unidade,
            medicamentos,
            linhas: linhasUnicas,
            ...metadados
        };
    }

    function extrairMetadadosReceitaDasLinhas(linhas) {
        return {
            codigoValidador:
                extrairCodigoValidador(
                    (linhas || []).join(" ")
                ),
            dataHora:
                extrairDataReceitaDasLinhas(linhas),
            profissional:
                extrairProfissionalEmitenteDasLinhas(linhas),
            tipoReceita:
                inferirTipoReceitaDasLinhas(linhas)
        };
    }

    function extrairCodigoValidador(valor) {
        const texto = normalizarEspacos(valor);
        const padroes = [
            /INFORME\s+O\s+C[ÓO]DIGO\s*[:#-]?\s*(\d{10,24})/i,
            /RECEITU[AÁ]RIO\s+ESPECIAL\s*[:#-]?\s*(\d{10,24})/i,
            /\bC[ÓO]DIGO\s+VALIDADOR\s*[:#-]?\s*(\d{10,24})/i
        ];

        for (const padrao of padroes) {
            const correspondencia = texto.match(padrao);

            if (correspondencia?.[1]) {
                return correspondencia[1];
            }
        }

        return "";
    }

    /*
     * A coluna Descrição do anexo é curta e estruturada ("<rótulo> <código>").
     * extrairCodigoValidador só reconhece o rótulo "RECEITUÁRIO ESPECIAL"; com
     * isso, anexos como "RECEITUÁRIO LIVRE 159177803417216" (receitas de uso
     * contínuo, não controladas) nunca eram considerados candidatos e o
     * medicamento contínuo do paciente ficava de fora da importação. Aqui o
     * texto já está isolado na célula da tabela, então basta pegar a sequência
     * de dígitos no final — sem precisar do rótulo específico.
     */
    function extrairCodigoDoAnexoPaciente(descricao) {
        const correspondencia = normalizarEspacos(descricao).match(
            /(\d{10,24})\s*$/
        );

        return correspondencia?.[1] || "";
    }

    function extrairDataReceitaDasLinhas(linhas) {
        for (const linha of linhas || []) {
            const correspondencia = String(linha).match(
                /\bDATA\s*:\s*(\d{2}\/\d{2}\/\d{4})\b/i
            );

            if (correspondencia?.[1]) {
                return correspondencia[1];
            }
        }

        return "";
    }

    function extrairProfissionalEmitenteDasLinhas(linhas) {
        const candidatas = (linhas || [])
            .map(normalizarLinhaPDF)
            .filter(Boolean);
        const textoCompleto = candidatas.join(" ");

        const combinado = textoCompleto.match(
            /IDENTIFICA[CÇ][AÃ]O\s+DO\s+EMITENTE[\s\S]{0,260}?\bNOME\s*:\s*(.+?)(?=\s+(?:CRM|CREM|CRO|COREN|CRF|TELEFONE|ENDERE[CÇ]O)\b)/i
        );

        if (combinado?.[1]) {
            return limparNomeProfissional(combinado[1]);
        }

        const indiceEmitente = candidatas.findIndex(linha =>
            normalizarParaComparacao(linha).includes(
                "IDENTIFICACAO DO EMITENTE"
            )
        );

        const inicio = indiceEmitente >= 0
            ? indiceEmitente
            : 0;
        const fim = Math.min(
            candidatas.length,
            inicio + 14
        );

        for (let indice = inicio; indice < fim; indice += 1) {
            const correspondencia = candidatas[indice].match(
                /^NOME\s*:\s*(.+)$/i
            );

            if (correspondencia?.[1]) {
                return limparNomeProfissional(
                    correspondencia[1]
                );
            }
        }

        return "";
    }

    function limparNomeProfissional(valor) {
        return normalizarEspacos(
            String(valor || "")
                .replace(
                    /\s+(?:CRM|CREM|CRO|COREN|CRF)[A-Z-]*\s*[:.-]?\s*\d+\b.*$/i,
                    ""
                )
                .replace(
                    /\s*\(\d+\)\s*$/,
                    ""
                )
                .replace(/^[\s:;-]+|[\s:;-]+$/g, "")
        );
    }

    function inferirTipoReceitaDasLinhas(linhas) {
        const texto = normalizarParaComparacao(
            (linhas || []).join(" ")
        );

        if (
            texto.includes("ANTIMICROBIANO") ||
            texto.includes("ANTIBIOTICO")
        ) {
            return "Branca ATB";
        }

        if (
            texto.includes("CONTROLE ESPECIAL") ||
            texto.includes("RECEITUARIO ESPECIAL")
        ) {
            return "Branca ( C )";
        }

        if (texto.includes("BRANCA C2")) {
            return "Branca (C2)";
        }

        if (texto.includes("RECEITA AZUL")) {
            return "Azul (B)";
        }

        if (texto.includes("RECEITA AMARELA")) {
            return "Amarela";
        }

        if (
            texto.includes("RECEITUARIO") ||
            texto.includes("RECEITA MEDICA")
        ) {
            return "Receita Basica";
        }

        return "";
    }

    /*
     * O CELK imprime o nome da unidade seguido do endereço entre parênteses,
     * e o pdf.js quebra isso em duas linhas justamente no meio dos
     * parênteses:
     *
     *   "SANTO AGOSTINHO - CENTRO DE ESPECIALIDADES ... ( RUA LUIZ"
     *   "PIROLLA DE NOE, Nº150 - RIO MAINA )"
     *
     * Sem juntar as duas, normalizarNomeUnidade não consegue remover o
     * endereço (o parêntese nunca fecha) e ele acaba grudado no nome.
     */
    function juntarLinhasDeParentesesAbertos(linhas) {
        const resultado = [];

        for (const linha of linhas) {
            const anterior = resultado[resultado.length - 1];
            const abertos = anterior
                ? (anterior.match(/\(/g) || []).length -
                  (anterior.match(/\)/g) || []).length
                : 0;

            if (anterior && abertos > 0) {
                resultado[resultado.length - 1] = normalizarEspacos(
                    `${anterior} ${linha}`
                );
                continue;
            }

            resultado.push(linha);
        }

        return resultado;
    }

    function extrairUnidadeOrigemDasLinhas(linhas) {
        const candidatas = juntarLinhasDeParentesesAbertos(
            (linhas || []).map(normalizarLinhaPDF).filter(Boolean)
        );

        /*
         * Estrutura comum do cabeçalho:
         * Prefeitura Municipal de Criciúma
         * <UNIDADE DE ORIGEM>
         * SUS - Sistema Único de Saúde
         */
        for (let indice = 0; indice < candidatas.length; indice += 1) {
            const atual = normalizarParaComparacao(candidatas[indice]);

            if (!atual.includes("PREFEITURA MUNICIPAL DE CRICIUMA")) {
                continue;
            }

            for (
                let deslocamento = 1;
                deslocamento <= 5 &&
                indice + deslocamento < candidatas.length;
                deslocamento += 1
            ) {
                const candidata = candidatas[indice + deslocamento];
                const normalizada =
                    normalizarParaComparacao(candidata);

                if (
                    normalizada.startsWith("SUS ") ||
                    normalizada.includes("SISTEMA UNICO DE SAUDE") ||
                    normalizada.startsWith(
                        "SECRETARIA MUNICIPAL DE SAUDE"
                    )
                ) {
                    break;
                }

                if (ehNomeDeUnidadeSaude(candidata)) {
                    return normalizarNomeUnidade(candidata);
                }
            }
        }

        for (const candidata of candidatas.slice(0, 50)) {
            if (ehNomeDeUnidadeSaude(candidata)) {
                return normalizarNomeUnidade(candidata);
            }
        }

        return "";
    }

    function ehNomeDeUnidadeSaude(valor) {
        const limpo = normalizarNomeUnidade(valor);
        const texto = normalizarParaComparacao(limpo);

        if (
            !texto ||
            texto.length < 5 ||
            texto.length > 100
        ) {
            return false;
        }

        if (
            texto.includes("PREFEITURA MUNICIPAL") ||
            texto.includes("SECRETARIA MUNICIPAL") ||
            texto.includes("SISTEMA UNICO DE SAUDE") ||
            texto === "SUS" ||
            texto.startsWith("DIRETOR TECNICO") ||
            texto === "RESPONSAVEL" ||
            texto.startsWith("CRM") ||
            texto.startsWith("EMITIDO POR") ||
            texto.startsWith("PACIENTE") ||
            texto.startsWith("DADOS DO PACIENTE")
        ) {
            return false;
        }

        /*
         * Linhas de endereço contêm palavras como "CENTRO" e casariam com a
         * regra de conteúdo abaixo. Elas são descartadas antes.
         */
        if (
            /^(?:ENDERE[CÇ]O|RUA|AV\.?|AVENIDA|TRAVESSA|ROD\.?|RODOVIA|CEP)\b/.test(
                texto
            )
        ) {
            return false;
        }

        if (
            /^(?:FARMACIA|UNIDADE|UNID\.?|UBS\b|ESF\b|UPA\b|CAPS\b|CENTRO|POLICLINICA|HOSPITAL|CLINICA|AMBULATORIO|POSTO|SERVICO)/.test(
                texto
            )
        ) {
            return true;
        }

        /*
         * O nome da unidade nem sempre começa pela palavra-chave — ex.:
         * "SANTO AGOSTINHO - CENTRO DE ESPECIALIDADES EM SAUDE (CES)".
         * Aqui a expressão é procurada em qualquer posição, mas só em
         * formas compostas, que não aparecem por acaso num endereço.
         */
        return /\b(?:CENTRO DE (?:ESPECIALIDADES|SAUDE|REFERENCIA|ATEN[CÇ][AÃ]O)|UNIDADE (?:BASICA|DE SAUDE)|POSTO DE SAUDE|POLICLINICA|PRONTO (?:ATENDIMENTO|SOCORRO)|ESTRATEGIA (?:DE )?SAUDE DA FAMILIA|HOSPITAL|AMBULATORIO)\b/.test(
            texto
        );
    }

    function normalizarNomeUnidade(valor) {
        let texto = String(valor || "")
            .replace(/\u00A0/g, " ")
            .replace(/\u200B|\u200C|\u200D|\uFEFF/g, " ");

        /*
         * Endereços e complementos podem aparecer depois do nome:
         * UNIDADE ... (RUA ..., Nº SN - BAIRRO)
         *
         * Todo conteúdo entre parênteses é descartado.
         */
        let anterior;

        do {
            anterior = texto;
            texto = texto.replace(/\s*\([^()]*\)\s*/g, " ");
        } while (texto !== anterior);

        /*
         * Algumas reconstruções do PDF.js incluem o rótulo na própria
         * linha, às vezes repetido:
         * Unidade: Unidade: UNIDADE BASICA...
         */
        texto = texto.replace(
            /^\s*(?:(?:UNIDADE(?:\s+DE\s+ORIGEM)?|ESTABELECIMENTO)\s*:\s*)+/i,
            ""
        );

        /*
         * Nas receitas de controle especial a caixa "Diretor Técnico /
         * Responsável" fica na mesma faixa horizontal do nome da unidade, e
         * a remontagem por posição acaba grudando as duas coisas.
         */
        texto = texto.replace(
            /\s+(?:DIRETOR\s+T[EÉ]CNICO\s*)?RESPONS[AÁ]VEL\s*$/i,
            ""
        );

        texto = normalizarEspacos(
            texto
                .replace(/^[\s:;,.|_-]+/, "")
                .replace(/[\s:;,.|_-]+$/, "")
        );

        /*
         * Proteção contra duplicação exata da linha, comum em relatórios
         * com duas vias lado a lado.
         */
        const palavras = texto.split(/\s+/);

        if (
            palavras.length >= 4 &&
            palavras.length % 2 === 0
        ) {
            const metade = palavras.length / 2;
            const primeira = palavras.slice(0, metade).join(" ");
            const segunda = palavras.slice(metade).join(" ");

            if (
                normalizarParaComparacao(primeira) ===
                normalizarParaComparacao(segunda)
            ) {
                texto = primeira;
            }
        }

        return texto;
    }

    function escolherUnidadeOrigem(unidades) {
        const contagem = new Map();

        for (const unidade of unidades || []) {
            const limpa = normalizarNomeUnidade(unidade);

            if (!limpa) {
                continue;
            }

            const chave = normalizarParaComparacao(limpa);
            const atual = contagem.get(chave) || {
                valor: limpa,
                quantidade: 0
            };

            atual.quantidade += 1;
            contagem.set(chave, atual);
        }

        return [...contagem.values()]
            .sort((a, b) => b.quantidade - a.quantidade)[0]
            ?.valor || "";
    }

    function montarLinhasPeloFluxoPDF(itensOriginais) {
        const linhas = [];
        let atual = "";

        const finalizar = () => {
            const linha = normalizarLinhaPDF(atual);

            if (linha) {
                linhas.push(linha);
            }

            atual = "";
        };

        for (const item of itensOriginais || []) {
            const texto = normalizarEspacos(
                String(item?.str || "")
                    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, "")
                    .replace(/\u00A0/g, " ")
            );

            if (!texto) {
                if (item?.hasEOL) {
                    finalizar();
                }
                continue;
            }

            if (atual) {
                atual += " ";
            }

            atual += texto;

            if (item?.hasEOL) {
                finalizar();
            }
        }

        finalizar();

        /*
         * Também testa os próprios fragmentos. Em alguns PDFs, uma linha
         * completa já vem em um único item, mas hasEOL não é confiável.
         */
        for (const item of itensOriginais || []) {
            const texto = normalizarLinhaPDF(item?.str || "");

            if (texto) {
                linhas.push(texto);
            }
        }

        return [...new Set(linhas)];
    }

    function montarLinhasDoPDF(itens) {
        const ordenados = [...itens].sort((a, b) => {
            if (Math.abs(a.y - b.y) > 4) {
                return b.y - a.y;
            }

            return a.x - b.x;
        });
        const grupos = [];

        for (const item of ordenados) {
            let grupo = grupos.find(
                candidato => Math.abs(candidato.y - item.y) <= 4
            );

            if (!grupo) {
                grupo = {
                    y: item.y,
                    itens: []
                };
                grupos.push(grupo);
            }

            grupo.itens.push(item);
        }

        return grupos
            .sort((a, b) => b.y - a.y)
            .map(grupo => {
                const partes = grupo.itens.sort((a, b) => a.x - b.x);
                let linha = "";
                let fimAnterior = null;

                for (const parte of partes) {
                    const precisaEspaco =
                        linha &&
                        fimAnterior !== null &&
                        parte.x - fimAnterior > 1.4 &&
                        !/[\s\-–—/]$/.test(linha) &&
                        !/^[,.;:)]/.test(parte.texto);

                    if (precisaEspaco) {
                        linha += " ";
                    }

                    linha += parte.texto;
                    fimAnterior = parte.x + parte.largura;
                }

                return normalizarEspacos(linha);
            })
            .filter(Boolean);
    }

    /*
     * FORMATO NATIVO DO CELK ("Receituário")
     *
     * Cada item ocupa um bloco de três linhas:
     *
     *   METOCLOPRAMIDA 10 MG                     ORAL
     *   Quantidade Prescrita:   30 COMPRIMIDO(S)
     *   Posologia: 1 COMPRIMIDO(S) ao dia por 30 dia(s).
     *
     * O reconhecedor genérico não dá conta disso porque exige quantidade e
     * unidade no FIM da linha: aqui o fim da linha é a via de administração,
     * e a quantidade mora na linha seguinte, atrás de um rótulo. Pior, ele
     * casava com a própria linha do rótulo e criava um medicamento fantasma
     * chamado "Quantidade Prescrita:".
     *
     * A ordem em que o pdf.js devolve as três linhas varia, então o rótulo e
     * a quantidade são aceitos tanto juntos quanto separados.
     */
    function interpretarMedicamentosFormatoCelk(linhas) {
        const medicamentos = [];
        let atual = null;

        const finalizarAtual = () => {
            if (!atual) {
                return;
            }

            atual.posologia = normalizarEspacos(atual.posologia);
            atual.quantidade = normalizarEspacos(atual.quantidade);
            medicamentos.push(atual);
            atual = null;
        };

        for (const original of linhas) {
            const linha = removerColunaDireitaCelk(
                normalizarLinhaPDF(original)
            );

            if (!linha) {
                continue;
            }

            const posologia = linha.match(
                /^POSOLOGIA\s*:?\s*(.*)$/i
            );

            if (posologia) {
                if (atual) {
                    atual.posologia = normalizarEspacos(
                        `${atual.posologia} ${posologia[1]}`
                    );
                }
                continue;
            }

            /*
             * "Quantidade Prescrita: 30 COMPRIMIDO(S)" no receituário comum
             * e "Quantidade: 60 COMPRIMIDO(S)" na receita de controle
             * especial — o CELK usa os dois rótulos. O valor também pode vir
             * sozinho na linha seguinte, quando o pdf.js separa o número.
             */
            const rotuloQuantidade = linha.match(
                /^QUANTIDADE(?:\s+PRESCRITA)?\s*:?\s*(.*)$/i
            );

            if (rotuloQuantidade) {
                if (atual && rotuloQuantidade[1]) {
                    atual.quantidade = rotuloQuantidade[1];
                }
                continue;
            }

            /*
             * Número seguido de embalagem numa linha isolada: é a
             * quantidade que se desgarrou do rótulo.
             */
            const quantidadeSolta = linha.match(
                /^(\d+(?:[.,]\d+)?)\s+([A-ZÀ-Ý][A-ZÀ-Ý()\s]*)$/i
            );

            if (atual && !atual.quantidade && quantidadeSolta) {
                atual.quantidade = linha;
                continue;
            }

            if (!VIA_ADMINISTRACAO_NO_FIM.test(linha)) {
                continue;
            }

            const nome = normalizarEspacos(
                linha.replace(VIA_ADMINISTRACAO_NO_FIM, "")
            );

            if (
                !nome ||
                nome.length < 2 ||
                /^(?:NOME|CNS|CPF|IDADE|ENDERE[CÇ]O|DATA|POSOLOGIA|QUANTIDADE|USO)\b/i.test(
                    nome
                )
            ) {
                continue;
            }

            finalizarAtual();
            atual = {
                nome: limparNomeMedicamentoPDF(nome),
                posologia: "",
                quantidade: "",
                situacao: "Não informada no relatório",
                fonte: "pdf_celk"
            };
        }

        finalizarAtual();

        /*
         * O formato do CELK sempre traz o rótulo de quantidade. Sem nenhum,
         * não é este formato: uma frase terminada em "oral" ("soro de
         * reidratação oral") virava medicamento numa receita livre.
         */
        return medicamentos.some(item => item.quantidade)
            ? medicamentos
            : [];
    }

    /*
     * Na receita em pé o CELK põe à direita "Uso Contínuo", "Protocolo:" e
     * "Órgão Aprovador:", que caem na mesma linha do medicamento ou da
     * posologia ("ENALAPRIL 10MG ORAL Uso Contínuo").
     */
    function removerColunaDireitaCelk(linha) {
        let resultado = linha;
        let anterior;

        do {
            anterior = resultado;
            resultado = normalizarEspacos(
                resultado
                    .replace(/(?:^|\s+)(?:PROTOCOLO|[ÓO]RG[ÃA]O\s+APROVADOR)\s*:.*$/i, "")
                    .replace(/\s+USO\s+CONT[ÍI]NUO\s*$/i, "")
            );
        } while (resultado !== anterior);

        return resultado;
    }

    function interpretarMedicamentosDoPDF(linhas) {
        /*
         * O formato nativo do CELK é testado primeiro e, quando reconhecido,
         * decide sozinho. O caminho genérico abaixo continua intocado para os
         * PDFs do Medical Prime, que já funcionavam.
         */
        const doFormatoCelk =
            interpretarMedicamentosFormatoCelk(linhas);

        if (doFormatoCelk.length) {
            return doFormatoCelk;
        }

        const medicamentos = [];
        let atual = null;

        const finalizarAtual = () => {
            if (!atual) {
                return;
            }

            atual.posologia = normalizarEspacos(atual.posologia);
            medicamentos.push(atual);
            atual = null;
        };

        for (const original of linhas) {
            const linha = normalizarLinhaPDF(original);

            if (!linha || ehLinhaIgnoradaDoPDF(linha)) {
                continue;
            }

            const cabecalho = reconhecerLinhaMedicamentoPDF(linha);

            if (cabecalho) {
                finalizarAtual();
                atual = {
                    nome: limparNomeMedicamentoPDF(cabecalho.nome),
                    posologia: "",
                    quantidade: `${cabecalho.quantidade} ${cabecalho.unidade}`,
                    quantidadeNumero: cabecalho.quantidade,
                    unidadeRelatorio: cabecalho.unidade,
                    situacao: "Não informada no relatório",
                    fonte: "pdf"
                };
                continue;
            }

            if (!atual) {
                continue;
            }

            if (ehRodapeDoPDF(linha)) {
                finalizarAtual();
                continue;
            }

            atual.posologia = normalizarEspacos(
                `${atual.posologia} ${linha}`
            );
        }

        finalizarAtual();
        return medicamentos;
    }

    function reconhecerLinhaMedicamentoPDF(linha) {
        /*
         * O PDF.js pode:
         * - manter o separador: MEDICAMENTO _____ 01 caixa
         * - remover parte dos espaços: MEDICAMENTO_____01caixa
         * - separar a numeração: 1. MEDICAMENTO --- 15CP
         *
         * Por isso, o parser procura quantidade + unidade no FINAL da
         * linha. O conteúdo anterior é tratado como o nome do medicamento.
         */
        const original = normalizarEspacos(
            String(linha || "")
                .replace(/\u200B|\u200C|\u200D|\uFEFF/g, "")
                .replace(/\u00A0/g, " ")
        );

        const normalizada = original
            .replace(/[–—−]/g, "-")
            .replace(/_/g, "-");

        /*
         * O CELK pluraliza escrevendo "COMPRIMIDO(S)", "CÁPSULA(S)". As
         * alternativas abaixo terminam em "S?", que cobre "COMPRIMIDOS" mas
         * NÃO "COMPRIMIDO(S)" — e como a expressão exige fim de linha logo
         * depois, o "(S)" fazia o reconhecimento falhar por completo. Era o
         * caso de todas as receitas do Medical Prime.
         */
        const sufixoPluralCelk = "(?:\\(S\\))?";

        const unidadeCompleta =
            "(?:COMPRIMIDOS?|COMPS?|CPS?|CAIXAS?|CXS?|" +
            "C[AÁ]PSULAS?|CAPS?|FRASCOS?|FRS?|" +
            "AMPOLAS?|AMPS?|UNIDADES?|UNIDS?|UNS?|" +
            "SACH(?:E|Ê)S?|ENVELOPES?|BISNAGAS?|" +
            "TUBOS?|VIDROS?|DOSES?|ML|L|G)" +
            sufixoPluralCelk;

        /*
         * Unidades fortes são embalagens/quantidades. Elas podem ser
         * reconhecidas mesmo quando o PDF.js remove completamente o
         * separador. MG/ML/G não entram neste fallback para evitar
         * interpretar a dosagem do nome como quantidade prescrita.
         */
        const unidadeForte =
            "(?:COMPRIMIDOS?|COMPS?|CPS?|CAIXAS?|CXS?|" +
            "C[AÁ]PSULAS?|CAPS?|FRASCOS?|FRS?|" +
            "AMPOLAS?|AMPS?|UNIDADES?|UNIDS?|UNS?|" +
            "SACH(?:E|Ê)S?|ENVELOPES?|BISNAGAS?|" +
            "TUBOS?|VIDROS?|DOSES?)" +
            sufixoPluralCelk;

        const expressoes = [
            /*
             * Formato com separador visual.
             */
            new RegExp(
                "^\\s*(?:\\d{1,3}\\s*[.)-]\\s*)?" +
                    "(.+?\\S)\\s*[-.]{2,}\\s*" +
                    "(\\d+(?:[.,]\\d+)?)\\s*(" +
                    unidadeCompleta +
                    ")\\s*$",
                "i"
            ),

            /*
             * Formato numerado sem separador.
             */
            new RegExp(
                "^\\s*\\d{1,3}\\s*[.)-]\\s*" +
                    "(.+?\\S)\\s+" +
                    "(\\d+(?:[.,]\\d+)?)\\s*(" +
                    unidadeCompleta +
                    ")\\s*$",
                "i"
            ),

            /*
             * Fallback principal: aceita separador, ausência de espaços
             * e texto fragmentado/recombinado pelo PDF.js.
             *
             * Exemplos:
             * Microbix01caixa
             * Dipirona 500mg 01 caixa
             * Soro fisiológico-------------01frasco
             */
            new RegExp(
                "^\\s*(?:\\d{1,3}\\s*[.)-]\\s*)?" +
                    "(.+?\\D)" +
                    "[\\s._-]*" +
                    "(\\d+(?:[.,]\\d+)?)" +
                    "[\\s._-]*(" +
                    unidadeForte +
                    ")\\s*$",
                "i"
            )
        ];

        for (const expressao of expressoes) {
            const correspondencia = normalizada.match(expressao);

            if (!correspondencia) {
                continue;
            }

            const nome = limparNomeMedicamentoPDF(
                correspondencia[1]
                    .replace(/[-.]{2,}\s*$/g, "")
            );

            if (
                !nome ||
                nome.length < 2 ||
                /^(?:TOMAR|USAR|APLICAR|INGERIR|PASSAR|DILUIR|ASPIRAR|INSTILAR|ADMINISTRAR|REPETIR|BEBER)\b/i.test(
                    nome
                ) ||
                /^(?:PACIENTE|IDADE|CNS|CPF|ENDEREÇO|NOME DA MÃE|CRM|DATA)\b/i.test(
                    nome
                ) ||
                /*
                 * Rótulos de campo do CELK. Sem isto, "Quantidade Prescrita:
                 * 10 UNIDADE" era lido como um medicamento chamado
                 * "Quantidade Prescrita:" — pior que não reconhecer nada.
                 */
                /^(?:QUANTIDADE\s+PRESCRITA|POSOLOGIA|QUANTIDADE)\b/i.test(
                    nome
                )
            ) {
                continue;
            }

            return {
                nome,
                quantidade: correspondencia[2].replace(",", "."),
                unidade: normalizarUnidadeRelatorioPDF(
                    correspondencia[3]
                )
            };
        }

        return null;
    }

    function normalizarUnidadeRelatorioPDF(unidade) {
        return normalizarEspacos(String(unidade || "")).toUpperCase();
    }

    function normalizarLinhaPDF(valor) {
        return normalizarEspacos(
            String(valor || "")
                .replace(/\u00ad/g, "")
                .replace(/[|]+/g, " ")
        );
    }

    function limparNomeMedicamentoPDF(nome) {
        return normalizarEspacos(
            String(nome || "")
                .replace(/^[-_.\s]+|[-_.\s]+$/g, "")
                .replace(/([A-Za-zÀ-ÿ])(?=\d)/g, "$1 ")
                .replace(/(\d)(?=[A-Za-zÀ-ÿ])/g, "$1 ")
                .replace(/\b(mg|mcg|g|ml)\b/gi, unidade =>
                    unidade.toUpperCase()
                )
        );
    }

    function ehLinhaIgnoradaDoPDF(linha) {
        if (
            /^(?:DADOS DO PACIENTE|RECEITUÁRIO|RECEITA DE CONTROLE ESPECIAL)$/i.test(
                linha
            )
        ) {
            return true;
        }

        /*
         * Exemplos encontrados: Uso oral:, Uso nasal:, USO INTERNO.
         * Esses títulos apenas dividem as vias de administração.
         */
        return /^USO(?:\s+[A-ZÀ-ÝÇ]+){1,4}\s*:?\s*$/i.test(linha);
    }

    function ehRodapeDoPDF(linha) {
        if (
            /^(?:IDENTIFICAÇÃO|NOME:|CPF|END\.?|CIDADE:|TELEFONE:|ASSINATURA|CRICIUMA|RUA\s|VALIDADE:|CRM:|DATA:)/i.test(
                linha
            )
        ) {
            return true;
        }

        /*
         * Nos relatórios do CELK, o nome do profissional aparece depois
         * da última posologia e antes do CRM. Como as linhas vazias não
         * fazem parte do texto extraído, esse padrão encerra o último item.
         */
        return (
            /^[A-ZÀ-Ý]{2,}(?:\s+[A-ZÀ-Ý]{2,}){2,}$/.test(linha) &&
            !/^(?:TOMAR|USAR|APLICAR|INGERIR|PASSAR|USO)\b/i.test(linha)
        );
    }

    /*
     * A posologia NÃO entra na chave: receitas impressas em duas vias, ou
     * páginas relidas por estratégias diferentes, produzem o mesmo item com
     * a posologia remontada de formas ligeiramente distintas. Quando dois
     * itens colidem, vence o que trouxe a posologia mais completa.
     *
     * Consequência aceita: um medicamento repetido de propósito na mesma
     * receita, com quantidade idêntica, aparece uma vez só na revisão.
     */
    function removerMedicamentosDuplicados(medicamentos) {
        const porChave = new Map();

        for (const medicamento of medicamentos) {
            const chave = [
                normalizar(medicamento.nome),
                normalizar(medicamento.quantidade)
            ].join("|");

            const anterior = porChave.get(chave);

            if (!anterior) {
                porChave.set(chave, medicamento);
                continue;
            }

            if (
                String(medicamento.posologia || "").length >
                String(anterior.posologia || "").length
            ) {
                porChave.set(chave, medicamento);
            }
        }

        return [...porChave.values()];
    }

    function removerMetadadosInternosDasReceitas(receitas) {
        for (const receita of receitas) {
            delete receita._linhaWicketpath;
            delete receita._botaoImprimirWicketpath;
            delete receita._linhaAnexoWicketpath;
        }
    }

    function escapeCss(valor) {
        if (window.CSS?.escape) {
            return window.CSS.escape(String(valor));
        }

        return String(valor).replace(/["\\]/g, "\\$&");
    }

    function publicarResultadoAuxiliar(resultadoParcial) {
        const id =
            resultadoParcial.id ||
            window.name.slice(PREFIXO_JANELA_AUXILIAR.length);
        const solicitacao = lerJSON(
            localStorage.getItem(`tm_celk_receitas_solicitacao_${id}`)
        );
        const resultado = {
            id,
            paciente: resultadoParcial.paciente || solicitacao?.paciente || null,
            nonce: `${Date.now()}_${Math.random()}`,
            ...resultadoParcial
        };
        const texto = JSON.stringify(resultado);

        localStorage.setItem(CHAVE_RESULTADO, texto);

        try {
            const canal = new BroadcastChannel(CANAL_RESULTADO);
            canal.postMessage(resultado);
            canal.close();
        } catch (erro) {
            console.warn("[CELK TM] BroadcastChannel indisponível:", erro);
        }
    }

    /*
     * Avisa a aba principal de que o contexto auxiliar continua trabalhando.
     * Sem isso o watchdog não consegue distinguir um fluxo lento de um
     * iframe travado. As publicações são limitadas a uma por segundo porque
     * as etapas de expansão disparam a verificação dezenas de vezes.
     */
    function atualizarGuiaAuxiliar() {
        if (!ehGuiaAuxiliarDoProntuario()) {
            return;
        }

        const agora = Date.now();

        if (agora - ultimoProgressoPublicado < INTERVALO_PROGRESSO_MS) {
            return;
        }

        ultimoProgressoPublicado = agora;

        publicarResultadoAuxiliar({
            tipo: "progresso",
            sucesso: null,
            atualizadoEm: agora
        });
    }

    function mostrarErroNaGuia() {
        /* O erro já é publicado pelo bloco de captura principal. */
    }

    function salvarEstadoAuxiliar(estado) {
        sessionStorage.setItem(CHAVE_ESTADO_AUXILIAR, JSON.stringify(estado));
    }

    function fecharGuiaDepois(ms) {
        setTimeout(() => {
            try {
                const iframe = window.frameElement;

                if (iframe) {
                    iframe.remove();
                    return;
                }

                window.close();
            } catch (erro) {
                console.warn(
                    "[CELK TM] Não foi possível encerrar o contexto auxiliar:",
                    erro
                );
            }
        }, ms);
    }

    /* ------------------------------------------------------------------ */
    /* FUNÇÕES COMUNS                                                     */
    /* ------------------------------------------------------------------ */

    /*
     * Clique de navegação do prontuário. Logo que a página abre, o CELK
     * (Wicket) pode ainda não ter ligado os botões: o clique é ignorado em
     * silêncio. Por isso espera a página terminar de carregar e, se nada
     * acontecer, clica de novo. Se o clique recarregar a página, este
     * contexto acaba e o fluxo continua na página nova.
     */
    async function clicarAteAparecer(obterBotao, condicao, limiteMs) {
        const fim = Date.now() + Math.max(0, limiteMs);

        await esperarCondicao(
            () => document.readyState === "complete",
            Math.min(4000, Math.max(0, fim - Date.now()))
        );

        const jaPronto = condicao();

        if (jaPronto) {
            return jaPronto;
        }

        let tentativas = 0;

        while (Date.now() < fim) {
            const botao = obterBotao();

            if (botao) {
                tentativas += 1;
                clicarElementoCompleto(botao);
            }

            const achou = await esperarCondicao(
                condicao,
                Math.min(tentativas < 3 ? 2500 : 4000, Math.max(0, fim - Date.now()))
            );

            if (achou) {
                if (tentativas > 1) {
                    registrarTempo("navegacao:cliques", performance.now(), `${tentativas}`);
                }
                return achou;
            }
        }

        return null;
    }

    function quandoDOMPronto(callback) {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", callback, {
                once: true
            });
            return;
        }

        callback();
    }

    function esperar(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function tempoRestanteAuxiliar() {
        if (!prazoFinalAuxiliar) {
            return TEMPO_TOTAL_PROCESSO_MS;
        }

        return prazoFinalAuxiliar - Date.now();
    }

    function tempoRestanteAuxiliarSeguro() {
        return Math.max(250, tempoRestanteAuxiliar() - MARGEM_FINAL_PROCESSO_MS);
    }

    function garantirTempoAuxiliar(etapa) {
        if (tempoRestanteAuxiliar() <= MARGEM_FINAL_PROCESSO_MS) {
            throw new Error(
                `Limite total de 45 segundos atingido antes de ${etapa}.`
            );
        }

        atualizarGuiaAuxiliar();
    }

    function esperarElemento(seletor, timeout) {
        return esperarCondicao(() => document.querySelector(seletor), timeout);
    }

    function esperarCondicao(verificar, timeout) {
        return new Promise(resolve => {
            const inicio = Date.now();

            const testar = () => {
                let resultado = null;

                try {
                    resultado = verificar();
                } catch (erro) {
                    console.warn("[CELK TM] Erro na condição:", erro);
                }

                if (resultado) {
                    resolve(resultado);
                    return;
                }

                if (Date.now() - inicio >= timeout) {
                    resolve(null);
                    return;
                }

                /*
                 * Uma importação faz dezenas dessas esperas em sequência (uma
                 * por expansão de receita, uma por anexo selecionado, etc.).
                 * Sondar a cada 200 ms desperdiçava ~100 ms em média por
                 * espera depois que a condição já era verdadeira. O custo de
                 * sondar mais rápido é uma consulta ao DOM a mais.
                 */
                setTimeout(testar, INTERVALO_SONDAGEM_CONDICAO_MS);
            };

            testar();
        });
    }

    function lerJSON(texto) {
        if (!texto) {
            return null;
        }

        try {
            return JSON.parse(texto);
        } catch (erro) {
            return null;
        }
    }

    function normalizar(valor) {
        return String(valor || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .toUpperCase();
    }

    function normalizarEspacos(valor) {
        return String(valor || "").replace(/\s+/g, " ").trim();
    }

    function escapeHtml(valor) {
        return String(valor || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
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
