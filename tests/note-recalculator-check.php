<?php
// tests/note-recalculator-check.php — php tests/note-recalculator-check.php
require __DIR__ . '/../vendor/autoload.php';
require_once __DIR__ . '/../src/MccParser.php'; // MccUe, MccEpreuve, MccDocument sont déclarés dans ce fichier

use AnalyticsNotes\MccEpreuve;
use AnalyticsNotes\MccMatcher;
use AnalyticsNotes\MccUe;
use AnalyticsNotes\NoteRecalculator;

$rc = new NoteRecalculator();
$failures = [];
$check = function (string $label, bool $ok) use (&$failures) {
    echo ($ok ? 'OK  ' : 'FAIL') . " | $label\n";
    if (!$ok) { $failures[] = $label; }
};

/** Construit une MccEpreuve. */
function mkEp(string $lib, string $type, float $coef): MccEpreuve
{
    $e = new MccEpreuve();
    $e->libelle = $lib;
    $e->type = $type;
    $e->coef = $coef;
    return $e;
}

// UE de test : 3 épreuves (SC 1, AC 1, SC 1), Σcoef = 3 = ECTS
$mccUe = new MccUe();
$mccUe->code = 'TESTUE';
$mccUe->libelle = 'UE Test';
$mccUe->ects = 3.0;
$mccUe->examens = [
    mkEp('Eval 1', 'SC', 1.0),
    mkEp('Eval 2', 'AC', 1.0),
    mkEp('Eval 3', 'SC', 1.0),
];

/** Construit une UE côté PV dans le contrat du NoteRecalculator. */
function mkUePv(array $notes, array $statuts): array
{
    return [
        'code' => 'TESTUE',
        'libelle' => 'UE Test',
        'ects' => 3.0,
        'examens' => array_map(
            fn($l, $n, $s) => ['libelle' => $l, 'note' => $n, 'statut' => $s],
            ['Eval 1', 'Eval 2', 'Eval 3'],
            $notes,
            $statuts
        ),
    ];
}

/** Appariements tout-auto sur les épreuves MCC données. */
function autoAll(MccEpreuve ...$eps): array
{
    return array_map(
        fn($e) => ['mcc' => $e, 'statut' => MccMatcher::STATUT_AUTO],
        $eps
    );
}

// 1. Nominal : 12, 10, 14 → moyenne 12, ACQ
$r = $rc->recUe(
    mkUePv([12, 10, 14], ['note', 'note', 'note']),
    $mccUe,
    autoAll(...$mccUe->examens)
);
$check('Nominal : moyenne 12, ACQ',
    abs($r['moyenne'] - 12) < 1e-9 && $r['statut'] === 'ACQ');

// 2. ABI sur SC (Eval 1) → 0/20 compté : (0×1 + 10×1 + 14×1)/3 = 8
$r = $rc->recUe(
    mkUePv([null, 10, 14], ['ABI', 'note', 'note']),
    $mccUe,
    autoAll(...$mccUe->examens)
);
$check('ABI/SC → 0/20 compté, moyenne 8', abs($r['moyenne'] - 8) < 1e-9);

// 3. ABJ sur SC (Eval 1) → épreuve exclue : (10 + 14)/2 = 12
$r = $rc->recUe(
    mkUePv([null, 10, 14], ['ABJ', 'note', 'note']),
    $mccUe,
    autoAll(...$mccUe->examens)
);
$check('ABJ/SC → exclue, moyenne 12', abs($r['moyenne'] - 12) < 1e-9);

// 4. ABJ sur AC (Eval 2) → DEF par défaut, décision jury en attente
$r = $rc->recUe(
    mkUePv([12, null, 14], ['note', 'ABJ', 'note']),
    $mccUe,
    autoAll(...$mccUe->examens)
);
$check('ABJ/AC → DEF par défaut, pending',
    $r['statut'] === 'DEF'
    && $r['juryDecision'] === NoteRecalculator::JD_PENDING
    && $r['defaut'] === true
    && $r['moyenne'] === null);

// 5. Bascule jury 'substitution' → Eval 2 exclue en attente : (12 + 14)/2 = 13
$r = $rc->recUe(
    mkUePv([12, null, 14], ['note', 'ABJ', 'note']),
    $mccUe,
    autoAll(...$mccUe->examens),
    ['TESTUE' => NoteRecalculator::JD_SUBSTITUTION]
);
$check("Jury 'substitution' → moyenne 13, ACQ",
    abs($r['moyenne'] - 13) < 1e-9 && $r['statut'] === 'ACQ');

// 6. ABI sur AC → DEF
$r = $rc->recUe(
    mkUePv([12, null, 14], ['note', 'ABI', 'note']),
    $mccUe,
    autoAll(...$mccUe->examens)
);
$check('ABI/AC → DEF', $r['statut'] === 'DEF' && $r['moyenne'] === null);

// 7. Note unique résiduale (ABJ SC + case vide, 1 note) → DEF sans moyenne
$r = $rc->recUe(
    mkUePv([null, 10, null], ['ABJ', 'note', 'vide']),
    $mccUe,
    autoAll(...$mccUe->examens)
);
$check('Note unique → DEF sans moyenne',
    $r['statut'] === 'DEF' && $r['moyenne'] === null);

// 8. Épreuve non matchée au MCC → avertissement saisie manuelle
$app = [
    ['mcc' => $mccUe->examens[0], 'statut' => MccMatcher::STATUT_AUTO],
    ['mcc' => null, 'statut' => MccMatcher::STATUT_ECHEC],
    ['mcc' => $mccUe->examens[2], 'statut' => MccMatcher::STATUT_AUTO],
];
$r = $rc->recUe(mkUePv([12, 10, 14], ['note', 'note', 'note']), $mccUe, $app);
$check('Non matchée → avertissement saisie manuelle',
    str_contains(implode(' ', $r['avertissements']), 'saisie manuelle'));

// 9. Semestre : une UE en DEF → semestre DEF sans moyenne
$s = $rc->recSemestre([
    ['statut' => 'ACQ', 'moyenne' => 12, 'ects' => 3],
    ['statut' => 'DEF', 'moyenne' => null, 'ects' => 3],
]);
$check('Semestre avec UE DEF → DEF sans moyenne',
    $s['statut'] === 'DEF' && $s['moyenne'] === null);

// 10. Semestre : compensation par ECTS (12×3 + 8×3)/6 = 10 → ACQ
$s = $rc->recSemestre([
    ['statut' => 'ACQ', 'moyenne' => 12, 'ects' => 3],
    ['statut' => 'ACQ', 'moyenne' => 8, 'ects' => 3],
]);
$check('Semestre compensation → 10, ACQ',
    abs($s['moyenne'] - 10) < 1e-9 && $s['statut'] === 'ACQ');

exit($failures ? 1 : 0);