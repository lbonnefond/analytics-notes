<?php
declare(strict_types=1);

namespace AnalyticsNotes;

/**
 * Recalcul des notes UE et semestre à partir du MCC (types AC/SC + coefficients).
 *
 * Règles (règlement ECI + arbitrages confirmés) :
 * - SC (sans convocation) : ABI → 0/20 compté ; ABJ → épreuve retirée du calcul,
 *   coefficients restants renormalisés.
 * - AC (avec convocation) : ABI → défaillance ; ABJ (= absences initiale +
 *   substitution, colonnes confondues dans le PV) → DEF PAR DÉFAUT (l'absence à
 *   l'épreuve de substitution est traitée comme injustifiée : défaillance),
 *   avec décision jury possible : 'def' | 'dispense' | 'substitution'.
 * - Épreuve du MCC absente du PV : exclue + renormalisation + avertissement.
 * - Note unique résiduale → UE DEF sans moyenne (EVI ne permet pas de valider
 *   une UE par une note unique).
 * - Aucune note éliminatoire ; compensation entre épreuves d'une même UE.
 * - UE en DEF → semestre DEF, sans moyenne.
 */
class NoteRecalculator
{
    public const ST_NOTE = 'note';
    public const ST_ABI = 'ABI';
    public const ST_ABJ = 'ABJ';
    public const ST_VIDE = 'vide';

    // Décisions jury pour un cas AC + ABJ (DEF par défaut)
    public const JD_PENDING = 'pending';       // tant que le jury n'a pas tranché
    public const JD_DEF = 'def';               // confirmé défaillant
    public const JD_DISPENSE = 'dispense';     // épreuve exclue, en attente
    public const JD_SUBSTITUTION = 'substitution'; // 2e substitution post-jury

    /**
     * @param array{code:string, libelle:string, ects:float|null,
     *              examens:array<int, array{libelle:string, note:?float,
     *                                       statut:string}>} $uePv
     *              Une épreuve PV : libelle (celui du PV, déjà matché ou non),
     *              note (float 0-20 ou null), statut.
     * @param MccUe $mccUe UE MCC appariée (peut être null → pas de recalcul)
     * @param array<int, array{mcc:?MccEpreuve, statut:string}> $appariements
     *              Même ordre que $uePv['examens'] : pour chaque épreuve PV,
     *              le MccEpreuve apparié (ou null) + statut du matcher.
     * @param array<string,string> $decisionsJury
     *              Overrides du jury : ["codeUE" => 'def'|'dispense'|'substitution']
     */
    public function recUe(array $uePv, ?MccUe $mccUe, array $appariements, array $decisionsJury = []): array
    {
        $sortie = [
            'recalculable' => false,
            'defaut' => false,          // DEF par défaut AC+ABJ
            'juryDecision' => null,     // JD_PENDING si tranchée attendue
            'moyenne' => null,          // note UE recalculée (null si DEF)
            'moyennePv' => $this->moyennePv($uePv),
            'examens' => [],
            'avertissements' => [],
            'statut' => null,           // 'ACQ' | 'DEF' | null
        ];

        // UE non appariée au MCC : pas de recalcul, mode "notes PV uniquement".
        if ($mccUe === null) {
            $sortie['avertissements'][] = 'UE non appariée au MCC — notes PV conservées';
            return $sortie;
        }
        $sortie['recalculable'] = true;

        // Index MCC par libellé normalisé → (type, coef), avec occurrences.
        $mcc = $this->indexerMcc($mccUe);

        $notes = [];       // ['coef' => float, 'note' => float]
        $enDEF = false;
        $nNotes = 0;

        foreach ($uePv['examens'] as $i => $epPv) {
            $res = [
                'libelle' => $epPv['libelle'],
                'note_pv' => $epPv['note'],
                'statut_pv' => $epPv['statut'],
                'note_recalc' => null,
                'traitement' => null
            ];

            $app = $appariements[$i] ?? null;

            // --- Épreuve PV sans correspondance MCC ---
            if ($app === null || $app['mcc'] === null || $app['statut'] === MccMatcher::STATUT_ECHEC) {
                $res['traitement'] = 'non_matchee';
                $sortie['avertissements'][] = sprintf(
                    'Épreuve PV « %s » sans correspondance MCC — saisie manuelle requise',
                    $epPv['libelle']
                );
                $sortie['examens'][] = $res;
                continue;
            }

            $mccEp = $app['mcc'];
            $res['type'] = $mccEp->type;
            $res['coef_mcc'] = $mccEp->coef;

            // --- Note présente : cas nominal ---
            if ($epPv['statut'] === self::ST_NOTE && $epPv['note'] !== null) {
                $notes[] = ['coef' => $mccEp->coef ?? 1.0, 'note' => $epPv['note']];
                $res['note_recalc'] = $epPv['note'];
                $res['traitement'] = 'note';
                $nNotes++;
                $sortie['examens'][] = $res;
                continue;
            }

            // --- Absences et cases vides ---
            if ($mccEp->type === 'SC') {
                if ($epPv['statut'] === self::ST_ABI) {
                    // ABI sur épreuve sans convocation : 0/20 compté.
                    $notes[] = ['coef' => $mccEp->coef ?? 1.0, 'note' => 0.0];
                    $res['note_recalc'] = 0.0;
                    $res['traitement'] = 'abi_sc_zero';
                    $nNotes++;
                } elseif ($epPv['statut'] === self::ST_ABJ) {
                    // ABJ sur épreuve sans convocation : retirée du calcul.
                    $res['traitement'] = 'abj_sc_exclue';
                } else { // ST_VIDE
                    // Épreuve manquante : exclue + renormalisation + signalement.
                    $res['traitement'] = 'manquante_exclue';
                    $sortie['avertissements'][] = sprintf(
                        'Épreuve « %s » renseignée ni note ni absence — exclue du calcul',
                        $epPv['libelle']
                    );
                }
            } else { // AC
                if ($epPv['statut'] === self::ST_ABI) {
                    // ABI sur épreuve avec convocation : défaillance.
                    $enDEF = true;
                    $res['traitement'] = 'abi_ac_def';
                } elseif ($epPv['statut'] === self::ST_ABJ) {
                    // ABJ sur AC = absences initiale + substitution → DEF par défaut.
                    $enDEF = true;
                    $jd = $decisionsJury[$uePv['code'] ?? $mccUe->code] ?? self::JD_PENDING;
                    $sortie['juryDecision'] = $jd;
                    if ($jd === self::JD_DEF) {
                        $res['traitement'] = 'abj_ac_def_confirme';
                    } elseif ($jd === self::JD_DISPENSE || $jd === self::JD_SUBSTITUTION) {
                        // Bascule jury : épreuve exclue en attente de note.
                        $enDEF = false;
                        $res['traitement'] = 'abj_ac_' . $jd . '_exclue';
                    } else {
                        $res['traitement'] = 'abj_ac_def_par_defaut';
                        $sortie['avertissements'][] = sprintf(
                            'AC+ABJ « %s » : DEF par défaut (règlement), décision jury requise',
                            $epPv['libelle']
                        );
                    }
                } else { // ST_VIDE
                    $res['traitement'] = 'manquante_exclue';
                    $sortie['avertissements'][] = sprintf(
                        'Épreuve « %s » renseignée ni note ni absence — exclue du calcul',
                        $epPv['libelle']
                    );
                }
            }
            $sortie['examens'][] = $res;
        }

        // Toutes les épreuves renseignées sont des absences (ABI/ABJ/DIS) sans aucune
        // note réelle → absence à toutes les évaluations = défaillance UE (et semestre).
        $nAbseences = 0;
        foreach ($uePv['examens'] as $ep) {
            if (in_array($ep['statut'], [self::ST_ABI, self::ST_ABJ], true)) {
                $nAbseences++;
            }
        }
        if ($nAbseences > 0 && $nNotes === 0 && $notes === []) {
            $sortie['statut'] = 'DEF';
            $sortie['avertissements'][] = 'Toutes les épreuves sont en absence — défaillance UE et semestre';
            $sortie['moyenne'] = null;
            return $sortie;
        }

        // --- Toutes cases vides : cas légitime (UE acquise session précédente) ---
        if ($nNotes === 0 && $notes === []) {
            $sortie['avertissements'][] = 'Aucune épreuve renseignée — PV conservé sans recalcul';
            $sortie['recalculable'] = false;
            return $sortie;
        }

        // --- DEF quelconque → UE défaillante, sans moyenne ---
        if ($enDEF || $sortie['juryDecision'] === self::JD_PENDING) {
            $sortie['statut'] = 'DEF';
            $sortie['defaut'] = $sortie['juryDecision'] === self::JD_PENDING;
            $sortie['moyenne'] = null;
            return $sortie;
        }

        // --- Note unique résiduale → DEF ---
        if (count($notes) === 1) {
            $sortie['statut'] = 'DEF';
            $sortie['avertissements'][] = 'Note unique résiduale après retraits — UE non validable (règlement ECI)';
            $sortie['moyenne'] = null;
            return $sortie;
        }

        // --- Moyenne pondérée (Σ note×coef / Σ coef) ---
        $somC = 0.0;
        $somN = 0.0;
        foreach ($notes as $n) {
            $somC += $n['coef'];
            $somN += $n['note'] * $n['coef'];
        }
        $sortie['moyenne'] = $somC > 0 ? $somN / $somC : null;
        $sortie['statut'] = $sortie['moyenne'] >= 10 ? 'ACQ' : 'report';
        return $sortie;
    }

    /**
     * Semestre : compensation par ECTS des UE notées ; toute UE DEF → semestre DEF.
     *
     * @param array<int, array{statut:string|null, moyenne:?float, ects:float}> $ues
     * @return array{statut:?string, moyenne:?float}
     */
    public function recSemestre(array $ues): array
    {
        $somC = 0.0;
        $somN = 0.0;
        foreach ($ues as $u) {
            if ($u['statut'] === 'DEF') {
                return ['statut' => 'DEF', 'moyenne' => null];
            }
            if ($u['statut'] !== null && $u['moyenne'] !== null && ($u['ects'] ?? 0) > 0) {
                $somC += $u['ects'];
                $somN += $u['moyenne'] * $u['ects'];
            }
        }
        if ($somC === 0.0) {
            return ['statut' => null, 'moyenne' => null];
        }
        $moy = $somN / $somC;
        // Semestre validé si toutes les UE contributions sont ACQ (moyenne pondérée >= 10)
        return ['statut' => $moy >= 10 ? 'ACQ' : 'report', 'moyenne' => $moy];
    }

    private function moyennePv(array $uePv): ?float
    {
        $vals = array_filter(
            $uePv['examens'],
            static fn($e) => $e['statut'] === self::ST_NOTE && $e['note'] !== null
        );
        return $vals ? array_sum(array_column($vals, 'note')) / count($vals) : null;
    }

    /** Index MCC : libellé normalisé → liste de MccEpreuve (consommé par occurrence). */
    private function indexerMcc(MccUe $ue): array
    {
        $m = new MccMatcher();
        $idx = [];
        foreach ($ue->examens as $ep) {
            $idx[$m->normaliser($ep->libelle)][] = $ep;
        }
        return $idx;
    }
}