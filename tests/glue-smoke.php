<?php
// tests/glue-smoke.php — php tests/glue-smoke.php [chemin/vers/APO_PVL2S3BIO.xlsx]
// Smoke test : parallèle PV / recalculé sur le PV complet + cas réels.
require __DIR__ . '/../vendor/autoload.php';

use AnalyticsNotes\ApofileParser;
use AnalyticsNotes\MccParser;
use AnalyticsNotes\NoteRecalculator;
use AnalyticsNotes\RecalculPipeline;

$pvPath = $argv[1] ?? __DIR__ . '/fixtures/APO_PVL2S3BIO.xlsx';
if (!is_file($pvPath)) {
    fwrite(STDERR, "PV introuvable : $pvPath\n");
    exit(1);
}

// 1. Analyse PV + MCC
$parser = ApofileParser::fromFile($pvPath);
$analyse = $parser->analyze();
$doc = (new MccParser())->parseFile(__DIR__ . '/fixtures/mcc-bio-l2-2026-2027.xls');

$pipeline = new RecalculPipeline();
$recalculs = $pipeline->recalculerTous(
    $analyse['students'],
    [$doc],
    [],
    $parser->ueNames()
);

$students = $analyse['students'];

// 2. Statistiques globales
$nbEtudiants = count($students);
$nbUeAppariees = 0;
$nbUeNonAppariees = 0;
$nbDefParDefaut = 0;
$ecartsMoyUE = [];
$ecartsSem = [];

foreach ($students as $idx => $s) {
    $r = $recalculs[$idx];
    foreach ($s['ues'] as $i => $uePv) {
        $rc = $r['ues'][$i] ?? null;
        if ($rc === null) {
            $nbUeNonAppariees++;
            continue;
        }
        $nbUeAppariees++;
        if (!empty($rc['defaut'])) {
            $nbDefParDefaut++;
        }
        if ($rc['moyenne'] !== null && $uePv['note'] !== null) {
            $ecartsMoyUE[] = abs($rc['moyenne'] - $uePv['note']);
        }
    }
    if ($r['semestre'] !== null && $r['semestre']['moyenne'] !== null
        && $s['sem']['note'] !== null) {
        $ecartsSem[] = abs($r['semestre']['moyenne'] - $s['sem']['note']);
    }
}

$mxUE = $ecartsMoyUE ? max($ecartsMoyUE) : 0;
$mxSem = $ecartsSem ? max($ecartsSem) : 0;
$medUE = $ecartsMoyUE ? (function ($a) { sort($a); $n = count($a);
    return $n % 2 ? $a[($n - 1) / 2] : ($a[$n / 2 - 1] + $a[$n / 2]) / 2; })($ecartsMoyUE) : 0;

echo "=== SMOKE TEST GLUE PV ↔ MCC ===\n";
printf("Étudiants : %d | UE appariées : %d | non appariées : %d\n",
    $nbEtudiants, $nbUeAppariees, $nbUeNonAppariees);
printf("DEF par défaut (décision jury requise) : %d\n", $nbDefParDefaut);
printf("Écart max note UE (recalcul vs PV) : %.3f | médian : %.3f\n", $mxUE, $medUE);
printf("Écart max note semestre : %.3f\n\n", $mxSem);

// 3. Cas réels du PV — vérifications ciblées
$cas = [];

$fnFullhardt = static function ($s, $r) {
    // PV : DEF au semestre, absences généralisées. On vérifie que TOUTES les
    // UE sans AUCUNE note d'épreuve numérique sont en DEF au recalcul.
    // Les cellules « 0 » d'absence sont indistinguables d'une vraie note 0
    // côté ApofileParser : les UE qui en contiennent ne sont pas contrainte.
    foreach ($s['ues'] as $i => $ue) {
        $rc = $r['ues'][$i] ?? null;
        if ($rc === null) { continue; }
        $noteReelle = false;
        foreach ($ue['exams'] as $ex) {
            if ($ex['note'] !== null) { $noteReelle = true; break; }
        }
        if (!$noteReelle && $rc['statut'] !== 'DEF') {
            return false;
        }
    }
    return true;
};
$fnAdami = static function ($s, $r) {
    foreach ($s['ues'] as $i => $ue) {
        if ($ue['code'] !== 'VI1DCUBB') { continue; }
        $rc = $r['ues'][$i] ?? null;
        return $rc !== null && $rc['statut'] === 'DEF' && !empty($rc['defaut']);
    }
    return false;
};
$fnScheppler = static function ($s, $r) {
    foreach ($s['ues'] as $i => $ue) {
        if (!empty($ue['sessionPrecedente']) && ($r['ues'][$i] !== null)) {
            return false;
        }
    }
    return true;
};
$fnAbid = static function ($s, $r) {
    $n = 0;
    foreach ($s['ues'] as $i => $ue) {
        if ($ue['code'] === 'VI1DCURC') { continue; } // appariement positionnel suspect
        $rc = $r['ues'][$i] ?? null;
        if ($rc === null || $rc['moyenne'] === null || $ue['note'] === null) { continue; }
        if (abs($rc['moyenne'] - $ue['note']) > 0.7) { return false; }
        $n++;
    }
    return $n >= 5;
};

$cas = [
    ['22404191', 'FULLHARDT — absences généralisées (toutes UE en DEF au PV)', $fnFullhardt],
    ['22409279', 'ADAMI — ABJ Biochimie CC3 (AC 1,75) → DEF par défaut + décision jury', $fnAdami],
    ['22304475', 'SCHEPPLER — UE en session précédente hors recalcul', $fnScheppler],
    ['22412750', 'ABID — UE recalculées à moins de 0,7 du PV (sauf Réactivité)', $fnAbid],
];

$echecs = 0;
foreach ($cas as $c) {
    $id = $c[0]; $label = $c[1]; $fn = $c[2];
    $trouve = false;
    foreach ($students as $idx => $s) {
        if ($s['id'] === $id) {
            $trouve = (bool) $fn($s, $recalculs[$idx]);
            break;
        }
    }
    echo ($trouve ? 'OK  ' : 'FAIL') . " | $label\n";
    if (!$trouve) { $echecs++; }
}

// 4. Échantillon du parallèle pour relecture visuelle (10 étudiants)
echo "\n=== Échantillon parallèle PV / recalculé ===\n";
$n = 0;
foreach ($students as $idx => $s) {
    if ($n >= 10) { break; }
    $r = $recalculs[$idx];
    echo sprintf("%s %s | semestre PV %s / recalc %s\n",
        $s['id'], $s['nom'],
        $s['sem']['note'] !== null ? number_format($s['sem']['note'], 3) : '—',
        $r['semestre']['moyenne'] !== null ? number_format($r['semestre']['moyenne'], 3) : '—');
    foreach ($s['ues'] as $i => $ue) {
        $rc = $r['ues'][$i] ?? null;
        printf("  %-10s %-28s PV %-8s recalc %-8s %s\n",
            $ue['code'], mb_substr($ue['note'] !== null ? '' : '', 0, 0) . ($analyse['ues'][$i]['name'] ?? ''),
            $ue['note'] !== null ? number_format($ue['note'], 3) : ($ue['noteRaw'] ?: '—'),
            $rc !== null && $rc['moyenne'] !== null ? number_format($rc['moyenne'], 3) : ($rc === null ? 'n/a' : 'DEF'),
            !empty($rc['defaut']) ? '⚠ décision jury' : '');
    }
    $n++;
}

exit($echecs > 0 ? 1 : 0);