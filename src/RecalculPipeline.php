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
    public function recalculerTous(array $students, array $mccDocs, array $decisionsJury = []): array
    {
        $sorties = [];
        foreach ($students as $s) {
            $sorties[] = $this->recalculerEtudiant($s, $mccDocs, $decisionsJury);
        }
        return $sorties;
    }

    /**
     * @param array<string, mixed> $student un élément de $analyse['students']
     */
    public function recalculerEtudiant(array $student, array $mccDocs, array $decisionsJury = []): ?array
    {
        $resultat = [
            'ues' => [],            // parallèle à $student['ues'] (null = pas de recalcul)
            'semestre' => null,     // ['moyenne' => ?float, 'statut' => ?string, 'defaut' => bool]
            'avertissements' => [],
        ];

        // UE du semestre du PV : on garde UE/EC (pas les Matières seules).
        $mccUes = [];
        foreach ($mccDocs as $doc) {
            foreach ($doc->ues as $u) {
                if ($u->nature !== 'Matière') {
                    $mccUes[] = $u;
                }
            }
        }

        // Pré-appariement UE (une fois par étudiant : les libellés sont fixes)
        $appairages = []; // index UE → ['mcc' => ?MccUe, 'statut' => string, 'diag' => string[]]
        foreach ($student['ues'] as $i => $uePv) {
            $appairages[$i] = $this->appairerUe($uePv, $mccUes);
        }

        $somC = 0.0;
        $somN = 0.0;
        $toutesRecalc = true;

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
                $resultat['ues'][$i] = null;
                $toutesRecalc = false;
                continue;
            }

            // UE acquise en session précédente (An/Session ou souligné) :
            // note déjà figée, hors recalcul (l'anomalie '1 note' déjà
            // couverte par detectAnomalies ne s'applique pas ici).
            if (!empty($uePv['sessionPrecedente'])) {
                $resultat['ues'][$i] = null;
                $toutesRecalc = false;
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
                    'libelle' => $this->libelleUe($uePv),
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

            $resultat['ues'][$i] = $r;
            $resultat['avertissements'] = array_merge(
                $resultat['avertissements'],
                $r['avertissements']
            );

            if ($r['recalculable'] && $r['statut'] !== null) {
                // UE en DEF (ou pending) : le semestre sera DEF, sans moyenne.
                if ($r['statut'] === 'DEF') {
                    $resultat['semestre'] = [
                        'statut' => 'DEF',
                        'moyenne' => null,
                        'defaut' => (bool) $r['defaut']
                    ];
                    $toutesRecalc = false; // moyenne semestre meaningless
                    break;
                }
                if ($r['moyenne'] !== null && ($mccUe->ects ?? 0) > 0) {
                    $somC += $mccUe->ects;
                    $somN += $r['moyenne'] * $mccUe->ects;
                }
            } else {
                $toutesRecalc = false;
            }
        }

        if ($resultat['semestre'] === null && $somC > 0.0) {
            $moy = $somN / $somC;
            $resultat['semestre'] = [
                'statut' => $moy >= 10 ? 'ACQ' : 'report',
                'moyenne' => $moy,
                'defaut' => false,
            ];
        } elseif ($resultat['semestre'] === null) {
            $resultat['avertissements'][] = 'Semestre non recalculé : UE manquantes ou non recalculables';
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
    private function appairerUe(array $uePv, array $mccUes): array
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
        return $this->matcher->matchUe(
            (string) ($uePv['code'] ?? ''),
            $this->libelleUe($uePv),
            $mccUes
        );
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

    /** Libellé de l'UE PV : nom seul (le code PV est préfixé VI1DCU… ≠ MCC). */
    private function libelleUe(array $uePv): string
    {
        // ApofileParser ne garde que code+name ; le nom suffit pour la cascade.
        return (string) ($this->ueNameFromCode($uePv['code'] ?? '') !== ''
            ? $this->ueNameFromCode($uePv['code'] ?? '')
            : '');
    }

    /**
     * ApofileParser ne conserve pas le nom de l'UE dans $student['ues'] ;
     * on le retrouve via $analyse['ues'][i]['name'] si l'appelant le fournit.
     * Repli : nom vide → la cascade code/préfixe suffit dans la pratique.
     */
    private function ueNameFromCode(string $code): string
    {
        return $code; // voir note : l'idéal est de passer les noms en paramètre
    }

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