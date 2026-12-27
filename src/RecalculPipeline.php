<?php
declare(strict_types=1);

namespace AnalyticsNotes;

/**
 * Pipeline PV (sortie ApofileParser::analyze) → MCC/référentiel → NoteRecalculator.
 *
 * Sources de référentiel, par ordre de priorité :
 *   1. $referentiel  — fichier d'appariement exporté (format v2) d'une
 *                      session antérieure : PRIME sur le MCC (règle validée
 *                      2026-12-25 : on ne recolle pas des corrections jury).
 *   2. $mccDocs      — MCC(s) uploadé(s), comportement historique.
 *   Si $referentiel est non vide, $mccDocs est ignoré (option (a) validée :
 *   une UE présente dans le MCC mais absente du référentiel est ignorée).
 *
 * Le référentiel est converti en MccDocument/MccUe/MccEpreuve en mémoire :
 * NoteRecalculator et MccMatcher sont inchangés. Le statut d'appariement
 * 'valide' (fourni par le référentiel) est traité comme certain par
 * NoteRecalculator (seul 'echec' déclenche le non-match).
 */
class RecalculPipeline
{
    /** Statut d'appariement fourni par le référentiel (validé antérieurement). */
    public const STATUT_VALIDJE = 'valide';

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
     * @param array<int, string>               $ueNames  libellés UE par index
     * @param array<string, mixed>             $referentiel fichier d'appariement v2 (peut être [])
     * @return array<int, array<string, mixed>> même longueur/ordre que $students
     *                                               (chaque entrée : null ou résultat)
     */
    public function recalculerTous(
        array $students,
        array $mccDocs,
        array $decisionsJury = [],
        array $ueNames = [],
        array $referentiel = []
    ): array {
        $sorties = [];
        foreach ($students as $s) {
            $sorties[] = $this->recalculerEtudiant($s, $mccDocs, $decisionsJury, $ueNames, '', $referentiel);
        }
        return $sorties;
    }

    /**
     * @param array<string, mixed> $student un élément de $analyse['students']
     */
    public function recalculerEtudiant(
        array $student,
        array $mccDocs,
        array $decisionsJury = [],
        array $ueNames = [],
        string $semestrePv = '',
        array $referentiel = []
    ): ?array {
        $resultat = [
            'ues' => [],            // parallèle à $student['ues'] (null = pas de recalcul)
            'semestre' => null,     // ['moyenne' => ?float, 'statut' => ?string, 'defaut' => bool]
            'avertissements' => [],
            'source' => '',         // traçabilité : 'referentiel' | 'mcc' | ''
        ];
        // ---------- Résolution de la source de référentiel ----------
        // Le filtrage par parcours se fait EN AMONT (ApofileParser::analyze :
        // le JSON d'un autre parcours n'est jamais transmis, ni les MCC d'un
        // autre parcours). Ici, le référentiel reçu est forcément celui du
        // parcours courant : s'il est présent, il prime sur le MCC.
        $sourceReferentiel = false;
        if ($referentiel !== [] && isset($referentiel['ues']) && is_array($referentiel['ues'])) {
            // Règle validée 2026-12-25 : le référentiel exporté PRIME sur le MCC.
            $mccDocs = $this->construireMccDocsDuReferentiel($referentiel, $resultat['avertissements']);
            $sourceReferentiel = true;
            $resultat['source'] = 'referentiel';
        } else {
            $resultat['source'] = 'mcc';
        }

        // UE du semestre du PV uniquement : un PV ne porte qu'un semestre,
        // le MCC en contient deux (S3 + S4).
        $mccUes = [];
        foreach ($mccDocs as $doc) {
            if (
                $semestrePv !== '' && $doc->semestre !== ''
                && strcasecmp($doc->semestre, $semestrePv) !== 0
            ) {
                continue;
            }
            foreach ($doc->ues as $u) {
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

        // Appariements épreuves du référentiel, indexés par code UE.
        $appariementsReferentiel = $this->indexerAppariementsReferentiel($referentiel);

        // Pré-appariement UE (une fois par étudiant : les libellés sont fixes).
        $appairages = [];
        foreach ($student['ues'] as $i => $uePv) {
            $appairages[$i] = $this->appairerUe($uePv, $i, $ueNames, $mccUes, $sourceReferentiel);
        }

        $somC = 0.0;
        $somN = 0.0;
        $toutesRecalc = true;
        $ueManquantes = 0;
        $semestreDef = false;

        foreach ($student['ues'] as $i => $uePv) {
            $exams = $uePv['exams'] ?? [];

            $notesExistantes = 0;
            foreach ($exams as $ex) {
                $raw = trim((string) ($ex['raw'] ?? ''));
                if ($raw !== '') {
                    $notesExistantes++;
                }
            }
            if ($notesExistantes === 0) {
                $resultat['ues'][$i] = null;
                continue;
            }

            if (!empty($uePv['sessionPrecedente'])) {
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
                // CORRECTION : l'UE non appariée reste visible dans le JSON
                // (statut 'non_appariee') au lieu d'être nullée — le front
                // peut ainsi l'afficher en badge rouge.
                $resultat['ues'][$i] = [
                    'recalculable' => false,
                    'defaut' => false,
                    'juryDecision' => null,
                    'moyenne' => null,
                    'moyennePv' => $uePv['note'],
                    'statut' => null,
                    'avertissements' => [],
                    'examens' => [],
                    'appariement' => [
                        'statut' => 'non_appariee',
                        'code' => (string) ($uePv['code'] ?? ''),
                        'libelle' => (string) ($ueNames[$i] ?? ''),
                        'diagnostics' => $app['diagnostics'],
                    ],
                ];
                $toutesRecalc = false;
                $ueManquantes++;
                $resultat['avertissements'][] = sprintf(
                    'UE « %s » non appariée %s — notes PV conservées (%s)',
                    $uePv['code'],
                    $sourceReferentiel ? 'au référentiel d\'appariement' : 'au MCC',
                    implode(' ; ', $app['diagnostics'])
                );
                continue;
            }
            $mccUe = $app['mcc'];

            // Mode d'appariement UE (code vs intitulé) : tracé explicitement
            // sur le résultat de l'UE — consommé par la tuile d'appariement
            // (app.js, badge « appariée par code / par intitulé »).
            $codePvUe = strtoupper(trim((string) ($uePv['code'] ?? '')));
            $codeMccUe = strtoupper(trim((string) ($mccUe->code ?? '')));
            $modeAppariementUe = ($codePvUe !== '' && $codePvUe === $codeMccUe) ? 'code' : 'intitule';

            // Contrat NoteRecalculator
            $examensPv = [];
            $appariements = [];
            $appJuryUe = $appariementsReferentiel[$mccUe->code] ?? [];
            foreach ($exams as $j => $ex) {
                $examensPv[] = [
                    'libelle' => (string) ($ex['name'] ?? ''),
                    'note' => $ex['note'],
                    'statut' => $this->statutCellule($ex['raw'] ?? ''),
                ];
                $appariements[$j] = $this->appairerEpreuve(
                    $ex,
                    $j,
                    $mccUe,
                    $mccDocs,
                    $appJuryUe
                );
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

            foreach ($r['examens'] as $k => $ep) {
                $ap = $appariements[$k] ?? null;
                $r['examens'][$k]['appariement_statut'] = $ap['statut'] ?? 'echec';
            }

            // Signal suspect : épreuve appariée par similarité/position uniquement
            // ET écart important avec la note d'UE du PV → mauvais appariement
            // probable.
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

            // Trace du mode d'appariement UE (code vs intitulé).
            $r['mode_appariement'] = $modeAppariementUe;
            $resultat['ues'][$i] = $r;
            $resultat['avertissements'] = array_merge(
                $resultat['avertissements'],
                $r['avertissements']
            );

            if ($r['recalculable'] && $r['statut'] !== null) {
                if ($r['statut'] === 'DEF') {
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

    // ---------- Référentiel d'appariement (format v2) ----------

    /**
     * Convertit le référentiel JSON v2 en MccDocument unique en mémoire.
     *
     * Format v2 :
     * {
     *   "version": 2,
     *   "cohorte": {"parcours": "...", "semestre": "S3", "annee": "..."},
     *   "genereLe": "...",
     *   "ues": {
     *     "CODEUE": {
     *       "libelle": "...",
     *       "ects": 6,
     *       "epreuves": [
     *         {"ref": "CC1", "libelle": "...", "type": "AC", "coef": 0.75,
     *          "origine": "mcc"|"manuel"}
     *       ],
     *       "appariements": {
     *         "libelléEpreuvePv": {"epreuve": "CC1", "statut": "valide",
     *                              "noteJury": "..."}
     *       }
     *     }
     *   }
     * }
     *
     * @param array<string, mixed> $referentiel
     * @param string[]             $avertissements (référence)
     * @return MccDocument[]
     */
    private function construireMccDocsDuReferentiel(array $referentiel, array &$avertissements): array
    {
        $version = $referentiel['version'] ?? 1;
        if ((int) $version > 2) {
            $avertissements[] = sprintf(
                'Référentiel d\'appariement en version %s (attendu ≤ 2) — traitement best-effort',
                $version
            );
        }

        $cohorte = is_array($referentiel['cohorte'] ?? null) ? $referentiel['cohorte'] : [];
        $semestreDoc = strtoupper(trim((string) ($cohorte['semestre'] ?? '')));

        $doc = new MccDocument();
        $doc->semestre = $semestreDoc;

        foreach ((array) ($referentiel['ues'] ?? []) as $codeUe => $ueData) {
            if (!is_array($ueData)) {
                continue;
            }
            $ue = new MccUe();
            $ue->code = (string) $codeUe;
            $ue->libelle = (string) ($ueData['libelle'] ?? '');
            $ue->ects = isset($ueData['ects']) && is_numeric($ueData['ects'])
                ? (float) $ueData['ects']
                : null;
            $ue->semestre = $semestreDoc;
            $ue->nature = 'UE';

            foreach ((array) ($ueData['epreuves'] ?? []) as $epData) {
                if (!is_array($epData)) {
                    continue;
                }
                $ep = new MccEpreuve();
                $ep->libelle = (string) ($epData['libelle'] ?? '');
                $type = strtoupper(trim((string) ($epData['type'] ?? '')));
                $ep->type = in_array($type, ['AC', 'SC'], true) ? $type : '';
                $ep->coef = isset($epData['coef']) && is_numeric($epData['coef'])
                    ? (float) $epData['coef']
                    : null;
                $ue->examens[] = $ep;
            }

            $doc->ues[] = $ue;
        }

        // Garde-fou Σcoefs = ECTS (même règle que MccParser::checkCoherences).
        foreach ($doc->ues as $u) {
            if ($u->ects === null || $u->examens === []) {
                continue;
            }
            $sum = array_sum(array_map(
                static fn(MccEpreuve $e) => $e->coef ?? 0.0,
                $u->examens
            ));
            if (abs($sum - $u->ects) > 1e-9) {
                $avertissements[] = sprintf(
                    'Référentiel : %s (%s) : Σ coefficients épreuves = %s ≠ ECTS %s',
                    $u->code !== '' ? $u->code : $u->libelle,
                    $u->semestre,
                    rtrim(rtrim(number_format($sum, 2), '0'), '.'),
                    rtrim(rtrim(number_format($u->ects, 2), '0'), '.')
                );
            }
        }

        return [$doc];
    }

    /**
     * Indexe les appariements épreuves du référentiel par code UE.
     * Clé = libellé PV normalisé via MccMatcher::normaliser (aligné sur le
     * reste du système : accents/ponctuation ignorés).
     * Retour : ['CODEUE' => ['libelléPvNormalisé' => MccEpreuve, ...]]
     *
     * @param array<string, mixed> $referentiel
     * @return array<string, array<string, MccEpreuve>>
     */
    private function indexerAppariementsReferentiel(array $referentiel): array
    {
        $index = [];
        foreach ((array) ($referentiel['ues'] ?? []) as $codeUe => $ueData) {
            if (!is_array($ueData)) {
                continue;
            }
            // Index local ref → MccEpreuve (reconstruit depuis epreuves).
            $parRef = [];
            foreach ((array) ($ueData['epreuves'] ?? []) as $epData) {
                if (!is_array($epData)) {
                    continue;
                }
                $ep = new MccEpreuve();
                $ep->libelle = (string) ($epData['libelle'] ?? '');
                $type = strtoupper(trim((string) ($epData['type'] ?? '')));
                $ep->type = in_array($type, ['AC', 'SC'], true) ? $type : '';
                $ep->coef = isset($epData['coef']) && is_numeric($epData['coef'])
                    ? (float) $epData['coef']
                    : null;
                $ref = trim((string) ($epData['ref'] ?? $ep->libelle));
                if ($ref !== '') {
                    $parRef[$ref] = $ep;
                }
            }

            $entries = [];
            foreach ((array) ($ueData['appariements'] ?? []) as $libellePv => $appData) {
                if (!is_array($appData)) {
                    continue;
                }
                $ref = trim((string) ($appData['epreuve'] ?? ''));
                if ($ref === '' || !isset($parRef[$ref])) {
                    continue;
                }
                $cle = $this->matcher->normaliser((string) $libellePv);
                if ($cle === '') {
                    continue;
                }
                $entries[$cle] = $parRef[$ref];
            }
            if ($entries !== []) {
                $index[(string) $codeUe] = $entries;
            }
        }
        return $index;
    }

    // ---------- Appairage UE ----------

    /**
     * Appairage UE — cascade :
     *  1. préfixe des codes d'épreuves EPR du PV ;
     *  2. en mode référentiel : appairage DIRECT par code UE (le référentiel
     *     est indexé par code : VI1DCUBB ↔ VI1DCUBB) — la cascade MccMatcher
     *     et la similarité de libellé sont INTERDITES (le référentiel prime) ;
     *  3. en mode MCC : cascade complète du MccMatcher puis similarité ;
     *  4. sinon : échec explicite.
     *
     * @param array<string, mixed> $uePv
     * @param MccUe[]              $mccUes
     * @param bool                 $sourceReferentiel
     * @return array{mcc: ?MccUe, statut: string, diagnostics: string[]}
     */
    private function appairerUe(array $uePv, int $i, array $ueNames, array $mccUes, bool $sourceReferentiel): array
    {
        $suffixeSource = $sourceReferentiel
            ? 'au référentiel d\'appariement'
            : 'au MCC';

        // 1) Préfixe des codes d'épreuves EPR du PV.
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
                        'diagnostics' => ['Apparié par préfixe de code épreuve (' . $pref . ') ' . $suffixeSource]
                    ];
                }
            }
        }

        if ($sourceReferentiel) {
            // 2) Mode référentiel : le référentiel PRIME (règle validée
            //    2026-12-25). Seuls le préfixe (étape 1) et le code direct
            //    ci-dessous sont acceptés — jamais la cascade MccMatcher ni
            //    la similarité de libellé, qui pourraient « sauver » une UE
            //    d'un parcours non couvert par une UE d'un autre parcours.

            // 2b) Appairage DIRECT par code UE. Important : le préfixe des
            //     épreuves EPR (VIA2CMBB…) n'est PAS le code de l'UE
            //     (VI1DCUBB) — l'étape 1 ne peut donc pas matcher dans ce
            //     cas, et le code direct est le seul chemin possible.
            $codePv = (string) ($uePv['code'] ?? '');
            if ($codePv !== '') {
                foreach ($mccUes as $u) {
                    if ($u->code !== '' && strcasecmp($u->code, $codePv) === 0) {
                        return [
                            'mcc' => $u,
                            'statut' => MccMatcher::STATUT_AUTO,
                            'diagnostics' => ['UE appariée par code direct (' . $codePv . ') ' . $suffixeSource]
                        ];
                    }
                }
            }

            // 3) UE absente du référentiel → échec explicite (non appariée).
            return [
                'mcc' => null,
                'statut' => MccMatcher::STATUT_ECHEC,
                'diagnostics' => ['UE absente du référentiel d\'appariement (ignorée, non ajoutée automatiquement)']
            ];
        }

        // 4) Mode MCC : cascade complète du MccMatcher.
        $r = $this->matcher->matchUe(
            (string) ($uePv['code'] ?? ''),
            (string) ($ueNames[$i] ?? ''),
            $mccUes
        );
        if ($r['mcc'] !== null) {
            // Trace du mode d'appariement UE : le code a-t-il réellement
            // servi, ou le match est-il venu du libellé (codes UE changés
            // d'une année à l'autre) ? Consommé par la tuile d'appariement
            // (app.js, badge « appariée par code / par intitulé »).
            $diags = $r['diagnostics'] ?? [];
            $codePv = strtoupper(trim((string) ($uePv['code'] ?? '')));
            $codeMcc = strtoupper(trim((string) ($r['mcc']->code ?? '')));
            if ($codePv !== '' && $codePv === $codeMcc) {
                $diags[] = 'Mode d\'appariement UE : par code (' . $codePv . ').';
            } else {
                $diags[] = 'Mode d\'appariement UE : par intitulé (PV « '
                    . ($codePv !== '' ? $codePv : '?') . ' » ≠ MCC « '
                    . ($codeMcc !== '' ? $codeMcc : '?') . ' ») — à vérifier.';
            }
            $r['diagnostics'] = $diags;
            return $r;
        }

        // 5) Similarité de libellé (noms PV tronqués à ~25 caractères).
        $nomPv = $this->matcher->normaliser((string) ($ueNames[$i] ?? ''));
        $best = null;
        $bestScore = 0.0;
        foreach ($mccUes as $u) {
            if ($u->examens === []) {
                continue;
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
            $diags = $r['diagnostics'] ?? [];
            $diags[] = 'Mode d\'appariement UE : par intitulé (similarité '
                . number_format($bestScore, 2, ',', '') . ', PV « '
                . (string) ($uePv['code'] ?? '?') . ' » ≠ MCC « '
                . (string) ($best->code ?? '?') . ' ») — à vérifier.';
            return [
                'mcc' => $best,
                'statut' => MccMatcher::STATUT_SUGGERE,
                'diagnostics' => array_merge($diags, [
                    sprintf(
                        'Apparié par similarité de libellé (%.2f) — à valider par le jury %s',
                        $bestScore,
                        $suffixeSource
                    )
                ]),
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
     * @param array<string, mixed> $ex épreuve PV {code, name, raw, note}
     * @param array<string, MccEpreuve> $appJuryUe appariements du référentiel
     *        pour l'UE (clé = libellé PV normalisé, valeur = MccEpreuve)
     */
    private function appairerEpreuve(array $ex, int $index, MccUe $mccUe, array $mccDocs, array $appJuryUe = []): array
    {
        $echec = MccMatcher::STATUT_ECHEC;

        // 0) Appariement fourni par le référentiel (validé antérieurement) :
        //    il prime sur la similarité et le positionnel. NoteRecalculator
        //    ne rejette que le statut 'echec' : 'valide' est traité comme
        //    certain (coef et type du référentiel appliqués).
        if ($appJuryUe !== []) {
            $cle = $this->matcher->normaliser((string) ($ex['name'] ?? ''));
            if ($cle !== '' && isset($appJuryUe[$cle])) {
                return ['mcc' => $appJuryUe[$cle], 'statut' => self::STATUT_VALIDJE];
            }
        }

        $examensMcc = $this->examensEffectifs($mccUe, $mccDocs);

        // 1) Similarité de libellé, restreinte au périmètre de l'UE.
        if ($examensMcc !== []) {
            $res = $this->matcher->matchEpreuves(
                [(string) ($ex['name'] ?? '')],
                $examensMcc
            );
            if ($res[0]['statut'] !== $echec) {
                return ['mcc' => $res[0]['mcc'], 'statut' => $res[0]['statut']];
            }
        }

        // 2) Positionnel (ordre PV = ordre référentiel) : toujours 'suggere'.
        foreach ($examensMcc as $j => $ep) {
            if ($j === $index) {
                return ['mcc' => $ep, 'statut' => MccMatcher::STATUT_SUGGERE];
            }
        }

        return ['mcc' => null, 'statut' => $echec];
    }

    /**
     * Épreuves effectives d'une UE : les siennes + celles des Matières
     * enfants (UE à options).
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
            => NoteRecalculator::ST_VIDE,
            default => $s !== '' && is_numeric($s)
                ? NoteRecalculator::ST_NOTE
                : NoteRecalculator::ST_VIDE,
        };
    }
}