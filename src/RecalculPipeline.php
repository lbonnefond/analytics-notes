<?php
declare(strict_types=1);

namespace AnalyticsNotes;

/**
 * Pipeline PV (sortie ApofileParser::analyze) → MCC → NoteRecalculator.
 *
 * Consomme $analyse['students'] tel quel : chaque student['ues'][i] porte
 * code / resultat / note / anSession / sessionPrecedente / exams[{code,name,raw,note}].
 * Les UE sans note numérique (matières sans note, option non choisie) et les
 * UE en session précédente (An/Session ou note soulignée, acquis reportés)
 * sont laissées hors recalcul : elles ne sont pas en litige.
 *
 * Matching UE (cascade) :
 *   1. code exact PV ↔ MCC ;
 *   2. préfixe des codes d'épreuves PV (ex. VIA2CMBBE1 → VIA2CMBB) ;
 *   3. similarité de libellé (seuils 0.92 auto / 0.75 suggestion).
 * Matching épreuves (dans le périmètre de l'UE appariée) :
 *   1. similarité de libellé (matchEpreuves) ;
 *   2. positionnel (ordre PV = ordre MCC) → TOUJOURS 'suggere' : le jury valide.
 */
class RecalculPipeline
{
    private MccMatcher $matcher;
    private NoteRecalculator $recalc;

    public function __construct(?MccMatcher $matcher = null, ?NoteRecalculator $recalc = null)
    {
        $this->matcher = $matcher ?? new MccMatcher();
        $this->recalc = $recalc ?? new NoteRecalculator();
    }

    /**
     * @param array<int, array<string, mixed>> $students sortie d'ApofileParser
     * @param MccDocument[]                    $mccDocs  un ou plusieurs MCC
     *                                                   (filtrés par semestre ici)
     * @param array<string, string>            $decisionsJury ['CODEUE' => 'def'|'dispense'|'substitution']
     * @return array<int, array<string, mixed>> même longueur/ordre que $students
     *                                               (chaque entrée : null ou résultat)
     */
    public function recalculerTous(array $students, array $mccDocs, array $decisionsJury = [], array $ueNames = []): array
    {
        $sorties = [];
        foreach ($students as $s) {
            $sorties[] = $this->recalculerEtudiant($s, $mccDocs, $decisionsJury, $ueNames);
        }
        return $sorties;
    }

    /**
     * @param array<string, mixed> $student un élément de $analyse['students']
     */
    public function recalculerEtudiant(array $student, array $mccDocs, array $decisionsJury = [], array $ueNames = [], string $semestrePv = ''): ?array
    {
        $resultat = [
            'ues' => [],            // parallèle à $student['ues'] (null = pas de recalcul)
            'semestre' => null,     // ['moyenne' => ?float, 'statut' => ?string, 'defaut' => bool]
            'avertissements' => [],
        ];

        // UE du semestre du PV uniquement : un PV ne porte qu'un semestre,
        // le MCC en contient deux (S3 + S4). Si le semestre du document est
        // connu et différent du semestre du PV, on écarte le document.
        $mccUes = [];
        foreach ($mccDocs as $doc) {
            if (
                $semestrePv !== '' && $doc->semestre !== ''
                && strcasecmp($doc->semestre, $semestrePv) !== 0
            ) {
                continue;
            }
            foreach ($doc->ues as $u) {
                // UE/EC du semestre du document, ou Matière qui porte des
                // épreuves (choix d'option : le PV pointe la matière réelle).
                if (
                    $u->semestre !== '' && $semestrePv !== ''
                    && strcasecmp($u->semestre, $semestrePv) !== 0
                ) {
                    continue;
                }
                if ($u->nature !== 'Matière' || $u->examens !== []) {
                    $mccUes[] = $u;
                }
            }
        }

        // Pré-appariement UE (une fois par étudiant : les libellés sont fixes)
        $appairages = []; // index UE → ['mcc' => ?MccUe, 'statut' => string, 'diag' => string[]]
        foreach ($student['ues'] as $i => $uePv) {
            $appairages[$i] = $this->appairerUe($uePv, $i, $ueNames, $mccUes);
        }

        $somC = 0.0;
        $somN = 0.0;
        $toutesRecalc = true;
        $ueManquantes = 0;
        $semestreDef = false;

        foreach ($student['ues'] as $i => $uePv) {
            $exams = $uePv['exams'] ?? [];

            // UE sans épreuves exploitables : pas de recalcul (matière sans
            // note, option non choisie, UE entièrement vide…).
            $notesExistantes = 0;
            foreach ($exams as $ex) {
                $raw = trim((string) ($ex['raw'] ?? ''));
                if ($raw !== '') {
                    $notesExistantes++;
                }
            }
            if ($notesExistantes === 0) {
                // UE entièrement vide : option non choisie, etc. — hors
                // recalcul, mais n'empêche pas le calcul du semestre.
                $resultat['ues'][$i] = null;
                continue;
            }

            // UE acquise en session précédente (An/Session ou souligné) :
            // note déjà figée, hors recalcul (l'anomalie '1 note' déjà
            // couverte par detectAnomalies ne s'applique pas ici).
            if (!empty($uePv['sessionPrecedente'])) {
                // Note acquise en session précédente : figée, hors recalcul,
                // mais intégrée au semestre avec sa note PV (elle y compte).
                $resultat['ues'][$i] = null;
                $appPrev = $appairages[$i];
                if (
                    $appPrev['mcc'] !== null && $uePv['note'] !== null
                    && ($appPrev['mcc']->ects ?? 0) > 0
                ) {
                    $somC += $appPrev['mcc']->ects;
                    $somN += $uePv['note'] * $appPrev['mcc']->ects;
                } else {
                    $ueManquantes++;
                }
                continue;
            }

            $app = $appairages[$i];
            if ($app['mcc'] === null) {
                $resultat['ues'][$i] = null;
                $toutesRecalc = false;
                $resultat['avertissements'][] = sprintf(
                    'UE « %s » non appariée au MCC — notes PV conservées (%s)',
                    $uePv['code'],
                    implode(' ; ', $app['diagnostics'])
                );
                continue;
            }
            $mccUe = $app['mcc'];

            // Contrat NoteRecalculator
            $examensPv = [];
            $appariements = [];
            foreach ($exams as $j => $ex) {
                $examensPv[] = [
                    'libelle' => (string) ($ex['name'] ?? ''),
                    'note' => $ex['note'],
                    'statut' => $this->statutCellule($ex['raw'] ?? ''),
                ];
                $appariements[$j] = $this->appairerEpreuve($ex, $j, $mccUe, $mccDocs);
            }

            $codeUe = (string) ($uePv['code'] ?? $mccUe->code);
            $r = $this->recalc->recUe(
                [
                    'code' => $codeUe,
                    'libelle' => (string) ($ueNames[$i] ?? ''),
                    'ects' => $mccUe->ects,
                    'examens' => $examensPv,
                ],
                $mccUe,
                $appariements,
                $decisionsJury
            );

            // Annoter les appariements positionnels pour l'UI (validation jury)
            foreach ($r['examens'] as $k => $ep) {
                $ap = $appariements[$k] ?? null;
                $r['examens'][$k]['appariement_statut'] = $ap['statut'] ?? 'echec';
            }

            // Signal suspect : épreuve appariée par similarité/position uniquement
            // ET écart important avec la note d'UE du PV → mauvais appariement
            // probable (ex. « Présence et participation en TD » SC 0,5 attribué
            // à une note CC1 qui est un écrit AC 1,25).
            $nSuggeres = 0;
            foreach ($r['examens'] as $ep) {
                if (($ep['appariement_statut'] ?? '') === MccMatcher::STATUT_SUGGERE) {
                    $nSuggeres++;
                }
            }
            if (
                $nSuggeres > 0 && $r['moyenne'] !== null && $uePv['note'] !== null
                && abs($r['moyenne'] - $uePv['note']) > 0.5
            ) {
                $resultat['avertissements'][] = sprintf(
                    'UE « %s » : écart %.3f avec la note PV (%.3f vs %.3f) — '
                    . 'appariement d\'épreuves à vérifier (%d suggestions)',
                    $codeUe,
                    abs($r['moyenne'] - $uePv['note']),
                    $r['moyenne'],
                    $uePv['note'],
                    $nSuggeres
                );
            }

            $resultat['ues'][$i] = $r;
            $resultat['avertissements'] = array_merge(
                $resultat['avertissements'],
                $r['avertissements']
            );

            if ($r['recalculable'] && $r['statut'] !== null) {
                // UE en DEF (ou pending) : le semestre sera DEF, sans moyenne.
                if ($r['statut'] === 'DEF') {
                    // UE défaillante → semestre DEF sans moyenne (l'absence à
                    // toutes les évaluations équivaut à une défaillance à l'UE,
                    // ni l'UE ni le semestre ne sont validés). Les UE
                    // suivantes sont quand même annotées, juste exclues de la
                    // moyenne de semestre.
                    $resultat['semestre'] = [
                        'statut' => 'DEF',
                        'moyenne' => null,
                        'defaut' => (bool) $r['defaut']
                    ];
                    $semestreDef = true;
                    continue;
                }
                if ($r['moyenne'] !== null && ($mccUe->ects ?? 0) > 0) {
                    $somC += $mccUe->ects;
                    $somN += $r['moyenne'] * $mccUe->ects;
                }
            } else {
                $toutesRecalc = false;
            }
        }

        if ($resultat['semestre'] === null && $somC > 0.0 && $ueManquantes === 0) {
            $moy = $somN / $somC;
            $resultat['semestre'] = [
                'statut' => $moy >= 10 ? 'ACQ' : 'report',
                'moyenne' => $moy,
                'defaut' => false,
            ];
        } elseif ($resultat['semestre'] === null) {
            $resultat['avertissements'][] = sprintf(
                'Semestre non recalculé : %d UE sans recalcul fiable',
                $ueManquantes
            );
        }

        return $resultat;
    }

    /**
     * Appairage UE — cascade :
     *  1. préfixe des codes d'épreuves EPR du PV (VIA2CMBBE1 → VIA2CMBB) :
     *     les codes d'épreuves du PV commencent par le code de la Matière MCC
     *     source, qui est souvent le code de l'UE MCC ;
     *  2. cascade complète du MccMatcher (code exact, libellé, matchKey).
     *
     * @param array<string, mixed> $uePv
     * @param MccUe[]              $mccUes
     * @return array{mcc: ?MccUe, statut: string, diagnostics: string[]}
     */
    private function appairerUe(array $uePv, int $i, array $ueNames, array $mccUes): array
    {
        $prefixes = [];
        foreach ($uePv['exams'] ?? [] as $ex) {
            $code = (string) ($ex['code'] ?? '');
            if (preg_match('/^([A-Z0-9]{8})/i', $code, $m)) {
                $prefixes[] = strtoupper($m[1]);
            }
        }
        foreach (array_unique($prefixes) as $pref) {
            foreach ($mccUes as $u) {
                if ($u->code !== '' && strcasecmp($u->code, $pref) === 0) {
                    return [
                        'mcc' => $u,
                        'statut' => MccMatcher::STATUT_AUTO,
                        'diagnostics' => ['Apparié par préfixe de code épreuve (' . $pref . ')']
                    ];
                }
            }
        }
        $r = $this->matcher->matchUe(
            (string) ($uePv['code'] ?? ''),
            (string) ($ueNames[$i] ?? ''),
            $mccUes
        );
        if ($r['mcc'] !== null) {
            return $r;
        }

        // Niveau 3 : similarité de libellé (noms PV tronqués à ~25 caractères :
        // « Réactivité en chimie orga » vs « Réactivité en chimie organique »).
        $nomPv = $this->matcher->normaliser((string) ($ueNames[$i] ?? ''));
        $best = null;
        $bestScore = 0.0;
        foreach ($mccUes as $u) {
            if ($u->examens === []) {
                continue; // pas de contenu à appairer
            }
            $s = $this->similariteLibelles(
                $nomPv,
                $this->matcher->normaliser($u->libelle)
            );
            if ($s > $bestScore) {
                $bestScore = $s;
                $best = $u;
            }
        }
        if ($best !== null && $bestScore >= 0.75) {
            return [
                'mcc' => $best,
                'statut' => MccMatcher::STATUT_SUGGERE,
                'diagnostics' => [
                    sprintf(
                        'Apparié par similarité de libellé (%.2f) — à valider par le jury',
                        $bestScore
                    )
                ],
            ];
        }
        return $r;
    }

    private function similariteLibelles(string $a, string $b): float
    {
        if ($a === '' || $b === '') {
            return 0.0;
        }
        if ($a === $b) {
            return 1.0;
        }
        if (str_starts_with($b, $a) || str_starts_with($a, $b)) {
            return min(strlen($a), strlen($b)) / max(strlen($a), strlen($b));
        }
        similar_text($a, $b, $pct);
        return $pct / 100.0;
    }

    // ---------- Appairage épreuves ----------

    /**
     * @param array<string, mixed> $ex  épreuve PV {code, name, raw, note}
     */
    private function appairerEpreuve(array $ex, int $index, MccUe $mccUe, array $mccDocs): array
    {
        $echec = MccMatcher::STATUT_ECHEC;

        // 1) Similarité de libellé, restreinte au périmètre de l'UE
        //    (y compris Matières enfants pour les UE à options).
        $examensMcc = $this->examensEffectifs($mccUe, $mccDocs);
        if ($examensMcc !== []) {
            $res = $this->matcher->matchEpreuves(
                [(string) ($ex['name'] ?? '')],
                $examensMcc
            );
            if ($res[0]['statut'] !== $echec) {
                return ['mcc' => $res[0]['mcc'], 'statut' => $res[0]['statut']];
            }
        }

        // 2) Positionnel (ordre PV = ordre MCC) : activé, mais toujours
        //    'suggere' — le jury valide dans l'interface.
        foreach ($examensMcc as $j => $ep) {
            if ($j === $index) {
                return ['mcc' => $ep, 'statut' => MccMatcher::STATUT_SUGGERE];
            }
        }

        return ['mcc' => null, 'statut' => $echec];
    }

    /**
     * Épreuves effectives d'une UE : les siennes + celles des Matières
     * enfants (UE à options). Pour les UE dont le code MCC est aussi le
     * préfixe de codes d'épreuves (VIA2CMBB ← VIA2CMBBE1), on inclut aussi
     * les épreuves des Matières MCC dont le code commence par le code UE.
     *
     * @param MccDocument[] $mccDocs
     */
    private function examensEffectifs(MccUe $ue, array $mccDocs): array
    {
        $examens = $ue->examens;
        $tous = [];
        foreach ($mccDocs as $doc) {
            foreach ($doc->ues as $u) {
                $tous[] = $u;
            }
        }
        foreach ($this->matcher->examensEffectifs($ue, $tous) as $e) {
            // évite les doublons si déjà présentes dans $ue->examens
            $deja = false;
            foreach ($examens as $ex) {
                if ($ex === $e) {
                    $deja = true;
                    break;
                }
            }
            if (!$deja) {
                $examens[] = $e;
            }
        }
        return $examens;
    }

    // ---------- Helpers ----------


    private function statutCellule(mixed $raw): string
    {
        $s = strtoupper(trim((string) $raw));
        return match (true) {
            $s === 'ABI' => NoteRecalculator::ST_ABI,
            $s === 'ABJ' => NoteRecalculator::ST_ABJ,
            $s === 'DIS' || $s === 'DEF' || $s === 'ACQ' || $s === 'NACQ'
            => NoteRecalculator::ST_VIDE, // note unique résiduale → DEF
            default => $s !== '' && is_numeric($s)
                ? NoteRecalculator::ST_NOTE
                : NoteRecalculator::ST_VIDE,
        };
    }
}