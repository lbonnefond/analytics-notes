<?php
declare(strict_types=1);

namespace AnalyticsNotes;

/**
 * Appariement PV ↔ MCC.
 * UE : code normalisé, puis libellé, puis clé matchKey (4 derniers car du code
 * + 1er mot du nom — aligné sur GlobalAggregator).
 * Épreuves : restreintes au périmètre de l'UE appariée (anti-ambiguïté des
 * intitulés génériques « CC1 connaissances »), avec gestion des libellés
 * dupliqués dans le MCC par occurrence (ex. VIA2DMAA).
 */
class MccMatcher
{
    public const STATUT_AUTO = 'auto';
    public const STATUT_SUGGERE = 'suggere';
    public const STATUT_ECHEC = 'echec';

    private const SEUIL_AUTO = 0.92;
    private const SEUIL_SUGGERE = 0.75;

    // ---------- UE ----------

    /**
     * @param MccUe[] $mccUes UE/EC d'un MCC (les Matières seules sont ignorées)
     * @return array{mcc: ?MccUe, statut: string, diagnostics: string[]}
     */
    public function matchUe(string $pvCode, string $pvLibelle, array $mccUes): array
    {
        // 1) Code normalisé exact
        $codePv = $this->nettoyerCode($pvCode);
        if ($codePv !== '') {
            foreach ($mccUes as $ue) {
                if ($this->nettoyerCode($ue->code) === $codePv) {
                    return ['mcc' => $ue, 'statut' => self::STATUT_AUTO, 'diagnostics' => []];
                }
            }
        }
        $candidats = array_values(array_filter(
            $mccUes,
            static fn(MccUe $u) => $u->nature !== 'Matière'
        ));

        // 2) Libellé normalisé exact (filet pour UE sans code, ex. Statistiques)
        $libPv = $this->normaliser($pvLibelle);
        if ($libPv !== '') {
            foreach ($candidats as $ue) {
                if ($this->normaliser($ue->libelle) === $libPv) {
                    return ['mcc' => $ue, 'statut' => self::STATUT_AUTO, 'diagnostics' => []];
                }
            }
        }

        // 3) Clé matchKey : 4 derniers caractères du code + 1er mot du nom.
        //    À réutiliser depuis GlobalAggregator::matchKey() si la méthode est
        //    accessible publiquement — éviter la duplication éternelle.
        $clePv = $this->matchKey($pvCode, $pvLibelle);
        $trouves = [];
        if ($clePv !== '') {
            foreach ($candidats as $ue) {
                if ($this->matchKey($ue->code, $ue->libelle) === $clePv) {
                    $trouves[] = $ue;
                }
            }
        }
        if (count($trouves) === 1) {
            return ['mcc' => $trouves[0], 'statut' => self::STATUT_SUGGERE,
                    'diagnostics' => ['Apparié par clé matchKey, code divergent PV/MCC']];
        }
        if (count($trouves) > 1) {
            return ['mcc' => null, 'statut' => self::STATUT_ECHEC,
                    'diagnostics' => ['Clé matchKey ambiguë (' . count($trouves) . ' UE candidates)']];
        }

        return ['mcc' => null, 'statut' => self::STATUT_ECHEC,
                'diagnostics' => ['Aucune UE MCC appariée (code et libellé divergents)']];
    }

    // ---------- Épreuves ----------

    /**
     * Épreuves effectives d'une UE : les siennes + celles des Matières enfants
     * (UE à options « Choisir 1 élément » : les épreuves sont portées par les
     * Matières dont le libellé commence par celui de l'UE).
     *
     * @param MccUe[] $tousEls
     * @return MccEpreuve[]
     */
    public function examensEffectifs(MccUe $ue, array $tousEls): array
    {
        $examens = $ue->examens;
        $prefixe = $this->normaliser($ue->libelle);
        if ($prefixe !== '') {
            foreach ($tousEls as $autre) {
                if ($autre->nature === 'Matière'
                    && str_starts_with($this->normaliser($autre->libelle), $prefixe)) {
                    foreach ($autre->examens as $ep) {
                        $examens[] = $ep;
                    }
                }
            }
        }
        return $examens;
    }

    /**
     * Apparie les libellés d'épreuves du PV aux épreuves d'une UE MCC.
     *
     * @param string[]     $libellesPv  libellés du PV, dans l'ordre des colonnes
     * @param MccEpreuve[] $examensMcc  épreuves du périmètre (examensEffectifs)
     * @return array{mcc: ?MccEpreuve, statut: string, score: float}[] même ordre
     */
    public function matchEpreuves(array $libellesPv, array $examensMcc): array
    {
        // Pool avec index d'occurrence par libellé normalisé (doublons MCC)
        $pool = [];
        $occMcc = [];
        foreach ($examensMcc as $ep) {
            $cle = $this->normaliser($ep->libelle);
            $i = $occMcc[$cle] = $occMcc[$cle] ?? 0;
            $occMcc[$cle]++;
            $pool[] = ['ep' => $ep, 'cle' => $cle, 'occ' => $i, 'pris' => false];
        }

        $sorties = [];
        $occPv = [];
        foreach ($libellesPv as $lib) {
            $cle = $this->normaliser($lib);
            $occ = $occPv[$cle] = $occPv[$cle] ?? 0;
            $occPv[$cle]++;

            // 1) Égalité exacte, k-ième occurrence ↔ k-ième occurrence
            foreach ($pool as &$cand) {
                if (!$cand['pris'] && $cand['cle'] === $cle && $cand['occ'] === $occ) {
                    $cand['pris'] = true;
                    $sorties[] = ['mcc' => $cand['ep'], 'statut' => self::STATUT_AUTO, 'score' => 1.0];
                    continue 2;
                }
            }
            unset($cand);

            // 2) Similarité : meilleure candidate libre (inclusion de préfixe
            //    ou similar_text), seuils auto / suggestion
            $meilleur = null; $meilleurScore = 0.0;
            foreach ($pool as $i => $cand) {
                if ($cand['pris']) {
                    continue;
                }
                $score = $this->similarite($cle, $cand['cle']);
                if ($score > $meilleurScore) {
                    $meilleurScore = $score; $meilleur = $i;
                }
            }
            if ($meilleur !== null && $meilleurScore >= self::SEUIL_SUGGERE) {
                $statut = $meilleurScore >= self::SEUIL_AUTO
                    ? self::STATUT_AUTO : self::STATUT_SUGGERE;
                $pool[$meilleur]['pris'] = true;
                $sorties[] = ['mcc' => $pool[$meilleur]['ep'], 'statut' => $statut,
                              'score' => round($meilleurScore, 3)];
                continue;
            }

            $sorties[] = ['mcc' => null, 'statut' => self::STATUT_ECHEC, 'score' => 0.0];
        }
        return $sorties;
    }

    // ---------- Helpers ----------

    public function normaliser(string $s): string
    {
        $s = mb_strtolower($s, 'UTF-8');
        $s = strtr($s, [
            'à'=>'a','â'=>'a','ä'=>'a','é'=>'e','è'=>'e','ê'=>'e','ë'=>'e',
            'î'=>'i','ï'=>'i','ô'=>'o','ö'=>'o','û'=>'u','ù'=>'u','ü'=>'u',
            'ç'=>'c','œ'=>'oe','æ'=>'ae','ÿ'=>'y',
        ]);
        $s = preg_replace('/[^a-z0-9]+/u', ' ', $s);
        return trim((string)preg_replace('/\s+/u', ' ', $s));
    }

    private function nettoyerCode(string $code): string
    {
        // Le PV porte des libellés type « ELP VI1DCUDD » : extraire le code
        $code = preg_replace('/.*\b([A-Z0-9]{6,})\b.*$/u', '$1', trim($code));
        return strtoupper(trim((string)$code));
    }

    private function matchKey(string $code, string $libelle): string
    {
        $code = $this->nettoyerCode($code);
        if ($code === '') {
            return '';
        }
        $suffixe = substr($code, -4);
        $mots = preg_split('/\s+/', $this->normaliser($libelle));
        return $suffixe . '|' . ($mots[0] ?? '');
    }

    private function similarite(string $a, string $b): float
    {
        if ($a === '' || $b === '') {
            return 0.0;
        }
        // Inclusion (intitulé tronqué côté PV) : ratio des longueurs
        if (str_contains($a, $b) || str_contains($b, $a)) {
            return min(strlen($a), strlen($b)) / max(strlen($a), strlen($b));
        }
        similar_text($a, $b, $pct);
        return $pct / 100.0;
    }
}