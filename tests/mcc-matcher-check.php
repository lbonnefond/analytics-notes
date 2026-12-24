<?php
// tests/mcc-matcher-check.php — php tests/mcc-matcher-check.php
require __DIR__ . '/../vendor/autoload.php';

use AnalyticsNotes\MccMatcher;
use AnalyticsNotes\MccParser;

$doc = (new MccParser())->parseFile(__DIR__ . '/fixtures/mcc-bio-l2-2026-2027.xls');
$m = new MccMatcher();

$failures = [];
$check = function (string $label, bool $ok) use (&$failures) {
    echo ($ok ? 'OK  ' : 'FAIL') . " | $label\n";
    if (!$ok) { $failures[] = $label; }
};

// --- UE ---
$r = $m->matchUe('VIA2CMID', 'Initiation au développement', $doc->ues);
$check('UE code exact → auto', $r['statut'] === 'auto' && $r['mcc']->code === 'VIA2CMID');

$r = $m->matchUe('ELP XXVIA2CMID', 'Initiation au développement végétal', $doc->ues);
$check('UE code+libellé divergents même matchKey → suggéré',
    $r['statut'] === 'suggere' && $r['mcc']->code === 'VIA2CMID');

// Statistiques : UE sans code au MCC
$r = $m->matchUe('', 'Statistiques', $doc->ues);
$check('UE sans code, libellé exact → auto', $r['statut'] === 'auto');

// --- Épreuves : périmètre VIA2CMID (3 épreuves réelles du MCC) ---
$ue = null;
foreach ($doc->ues as $u) { if ($u->code === 'VIA2CMID') { $ue = $u; break; } }
$res = $m->matchEpreuves([
    'Compréhension de la première partie du cours',
    "Compréhension de l'ensemble du cours et des TD",
    'Analyse de documents en TD',
], $ue->examens);
$nAuto = count(array_filter($res, fn($x) => $x['statut'] === 'auto'));
$check('VIA2CMID : 3 épreuves PV → 3 auto', $nAuto === 3);

// Épreuve absente du MCC → échec
$res = $m->matchEpreuves(['Épreuve fantaisie XYZ'], $ue->examens);
$check('Libellé sans correspondance → échec', $res[0]['statut'] === 'echec');

// --- Doublons par occurrence : VIA2DMAA ---
$ue = null;
foreach ($doc->ues as $u) { if ($u->code === 'VIA2DMAA') { $ue = $u; break; } }
$res = $m->matchEpreuves([
    'questions avec réponses ouvertes et courtes',
    'questions avec réponses ouvertes et courtes',
    'questions de synthèse',
], $ue->examens);
$nAuto = count(array_filter($res, fn($x) => $x['statut'] === 'auto'));
$check('VIA2DMAA : 2 libellés identiques → 3 auto (occurrences)', $nAuto === 3);

// --- UE à options : regroupement Matières enfants ---
$lng = null;
foreach ($doc->ues as $u) { if ($u->code === 'VI1DCX10') { $lng = $u; break; } }
$check('VI1DCX10 options : 6 épreuves effectives (Anglais + Allemand)',
    count($m->examensEffectifs($lng, $doc->ues)) === 6);

exit($failures ? 1 : 0);