<?php
// tests/mcc-parser-check.php — php tests/mcc-parser-check.php
require __DIR__ . '/../vendor/autoload.php';

use AnalyticsNotes\MccParser;

$doc = (new MccParser())->parseFile(__DIR__ . '/fixtures/mcc-bio-l2-2026-2027.xls');

$failures = [];
$check = function (string $label, bool $ok) use (&$failures) {
    echo ($ok ? 'OK  ' : 'FAIL') . " | $label\n";
    if (!$ok) { $failures[] = $label; }
};

$allUes  = $doc->ues;
$ueOnly  = array_values(array_filter($allUes, fn($u) => $u->nature !== 'Matière'));
$nExams  = array_sum(array_map(fn($u) => count($u->examens), $allUes));

$check('71 épreuves au total', $nExams === 71);
$check('32 ELP (UE/EC/Matière)', count($allUes) === 32);
$check("normalizeType('1 SC') === 'SC'", $doc === $doc && (new MccParser())->normalizeType('1 SC') === 'SC');

// Biochimie : CC1 sur la ligne de l'UE incluse, Σcoef = 6 = ECTS
$bio = current(array_filter($ueOnly, fn($u) => $u->code === 'VIA2CMBB'));
$check('VIA2CMBB : 4 épreuves', count($bio->examens) === 4);
$check('VIA2CMBB : Σcoef = 6', abs(array_sum(array_map(fn($e) => $e->coef, $bio->examens)) - 6.0) < 1e-9);

// Biodiversité : coquille '1 SC' normalisée
$bio2 = current(array_filter($ueOnly, fn($u) => $u->code === 'VI5MPMBE'));
$cr = current(array_filter($bio2->examens, fn($e) => str_contains($e->libelle, 'Comptes-rendus')));
$check('Comptes-rendus de TP : type SC (pas "1 SC")', $cr && $cr->type === 'SC');

// Options et EC imbriquée
$lng = current(array_filter($ueOnly, fn($u) => $u->code === 'VI1DCX10'));
$check('VI1DCX10 : options = true, 0 épreuve propre', $lng->options && count($lng->examens) === 0);
$ec = current(array_filter($ueOnly, fn($u) => $u->nature === 'EC'));
$check('EC MIEXCMMA : 3 épreuves', $ec && $ec->code === 'MIEXCMMA' && count($ec->examens) === 3);

// Semestres et garde-fou
$check('semestres S3/S4 présents', in_array('S3', array_column($allUes, 'semestre'), true)
    && in_array('S4', array_column($allUes, 'semestre'), true));
$check('checkCoherences : 0 avertissement', count($doc->warnings) === 0);

exit($failures ? 1 : 0);